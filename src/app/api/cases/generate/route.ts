import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  generateOrLoadCase,
  getCaseGenDeadlineMs,
} from '@/lib/cases/case-engine';
import {
  recordCaseGenOutcome,
  resolveCaseGenModeKey,
} from '@/lib/cases/casegen-tally';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  mergeLedger,
  resolveEffectiveSeed,
  type CaseLedger,
} from '@/lib/cache/case-ledger';
import {
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { withRoomLock } from '@/lib/security/room-lock';
import type {
  CaseGenDiagnostic,
  CaseGenTelemetry,
  CaseServerMeta,
} from '@/types/cases';
import { clampSuspectCount } from '@/lib/difficulty';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import { toFriendlyArabicAiError } from '@/lib/security/error-messages';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import {
  checkApiRateLimit,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import {
  getRoomUsedCaseTemplates,
  isSessionSecretConfigError,
  recordRoomUsedCaseTemplate,
  sealCaseForServer,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';
import type { CaseCategory, EgyptianSetting } from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const VALID_CATEGORIES = new Set<CaseCategory>([
  'fictional',
  'real_old',
  'inspired_by_real',
]);

const VALID_SETTINGS = new Set<EgyptianSetting>([
  'random',
  'ahwa',
  'farah',
  'yacht_marina',
  'ezba_saeid',
  'wust_elbalad',
]);

const VALID_MODES = new Set(['online', 'single_phone', 'duel', '3', '5', '6', '7']);

export async function POST(req: NextRequest) {
  const routeStartedAt = Date.now();
  const clientKey = getClientIpKey(req);

  try {
    const parsedBody = await parseJsonBodySafe<{
      roomCode?: string;
      roomToken?: string;
      seed?: string;
      category?: string;
      egyptianSetting?: string;
      suspectCount?: number;
      preferredHistoricalCaseId?: string;
      excludeCaseIds?: string[];
      forceFallback?: boolean;
      bypassCache?: boolean;
      mode?: string;
    }>(req);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }
    const body = parsedBody.data;

    const requestId = crypto.randomUUID();
    const roomCode = normalizeRoomCode(body.roomCode ?? '');
    if (!isValidRoomCode(roomCode)) {
      return NextResponse.json(
        {
          ok: false,
          code: 'structural',
          error: 'كود الغرفة مطلوب ومكون من 6 حروف.',
          requestId,
        },
        { status: 400 },
      );
    }

    const token = req.headers.get('x-ebi-room-token') ?? body.roomToken;
    const session = verifyRoomSessionToken(token, roomCode);
    if (!session || !session.isHost) {
      return NextResponse.json(
        {
          ok: false,
          code: 'config',
          error: 'جلسة الغرفة غير صالحة أو انتهت. المضيف بس يقدر يبدأ القضية.',
          requestId,
        },
        { status: 403 },
      );
    }

    const seed =
      typeof body.seed === 'string' && body.seed.trim()
        ? body.seed.trim().toUpperCase().slice(0, 24)
        : 'EBI-DEFAULT';

    const category: CaseCategory = VALID_CATEGORIES.has(
      body.category as CaseCategory,
    )
      ? (body.category as CaseCategory)
      : 'fictional';

    const isOfflineOrArchive = Boolean(body.forceFallback) || category === 'real_old';
    let quotaExceededFallbackReason: string | undefined;
    if (!isOfflineOrArchive) {
      const rateLimit = checkApiRateLimit('cases_generate', clientKey, {
        maxRequests: 15,
        windowMs: 10 * 60 * 1000,
      });
      if (!rateLimit.allowed) {
        quotaExceededFallbackReason =
          'تم تجاوز حد طلبات توليد القضايا بالذكاء الاصطناعي حالياً — تم التحويل تلقائياً لقضية احتياطية مكتوبة يدوياً.';
      }
    }

    const egyptianSetting: EgyptianSetting = VALID_SETTINGS.has(
      body.egyptianSetting as EgyptianSetting,
    )
      ? (body.egyptianSetting as EgyptianSetting)
      : 'random';

    const suspectCount = clampSuspectCount(Number(body.suspectCount ?? 5));

    const clientExcluded = Array.isArray(body.excludeCaseIds)
      ? body.excludeCaseIds
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .slice(-120)
      : [];
    const serverUsed = getRoomUsedCaseTemplates(roomCode);
    const storedEntry = await getStoredRoom(roomCode, routeStartedAt);
    const roomLedger: CaseLedger | null = storedEntry?.room.caseLedger ?? null;
    const { effectiveSeed, rotated } = resolveEffectiveSeed(seed, roomLedger);

    const excludedSet = new Set<string>([
      ...clientExcluded,
      ...serverUsed,
      ...(roomLedger?.caseIds ?? []),
    ]);
    const combinedExcluded = Array.from(excludedSet).slice(-120);

    const diagnostics: CaseGenDiagnostic[] = [];
    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };
    const engineStartedAt = Date.now();
    const queueMs = engineStartedAt - routeStartedAt;
    const requestDeadlineAt = routeStartedAt + getCaseGenDeadlineMs(suspectCount);
    const fullCase = await generateOrLoadCase({
      seed: effectiveSeed,
      category,
      egyptianSetting,
      suspectCount,
      preferredHistoricalCaseId: body.preferredHistoricalCaseId,
      excludeCaseIds: combinedExcluded,
      forceFallback: Boolean(body.forceFallback) || Boolean(quotaExceededFallbackReason),
      fallbackReasonOverride: quotaExceededFallbackReason,
      bypassCache: Boolean(body.bypassCache),
      diagnostics,
      clientKey,
      telemetry,
      deadlineAt: requestDeadlineAt,
    });
    if (diagnostics.length > 0) {
      console.info('[EBI CaseGen][diag]', JSON.stringify(diagnostics));
    }

    const fallbackMatch = fullCase.id.match(/^(FB-[A-Z]+-\d+)/);
    const usedTemplateId =
      fullCase.historicalMeta?.sourceCaseId ?? fallbackMatch?.[1] ?? null;
    recordRoomUsedCaseTemplate(roomCode, usedTemplateId);

    if (storedEntry) {
      await withRoomLock(roomCode, async () => {
        const now = Date.now();
        const latest = await getStoredRoom(roomCode, now);
        if (!latest) return;
        const nextLedger = mergeLedger(latest.room.caseLedger, {
          caseId: fullCase.id,
          seed: effectiveSeed,
        });
        await setStoredRoom(
          roomCode,
          {
            ...latest,
            room: {
              ...latest.room,
              caseLedger: nextLedger,
              updatedAt: Math.max(latest.room.updatedAt, now),
            },
            lastTouched: now,
          },
          now,
        );
      });
    }

    // Store complete case on server only & seal ciphertext for stateless serverless hops
    const caseSeal = sealCaseForServer(fullCase, roomCode);
    const publicCase = sanitizeCaseForClient(fullCase);

    const roomMode =
      typeof body.mode === 'string' && VALID_MODES.has(body.mode)
        ? body.mode
        : undefined;
    const modeKey = resolveCaseGenModeKey({ mode: roomMode, suspectCount });

    const serverMeta: CaseServerMeta = {
      servedFrom: telemetry.servedFrom ?? 'fallback',
      ...(telemetry.cachedCaseKind ? { cachedCaseKind: telemetry.cachedCaseKind } : {}),
      ...(telemetry.quotaHard ? { quotaHard: true } : {}),
      requestId,
      serverTimings: {
        queueMs,
        cacheMs: telemetry.cacheMs,
        generationMs: telemetry.generationMs,
        verificationMs: telemetry.verificationMs,
        totalMs: Date.now() - routeStartedAt,
      },
      deadlineMs: telemetry.deadlineMs,
      ...(telemetry.infraRetries !== undefined
        ? { infraRetries: telemetry.infraRetries }
        : {}),
      ...(telemetry.attemptKinds ? { attemptKinds: telemetry.attemptKinds } : {}),
      effectiveSeed,
      rotated,
    };
    const lastKind =
      telemetry.attemptKinds && telemetry.attemptKinds.length > 0
        ? telemetry.attemptKinds[telemetry.attemptKinds.length - 1]!.kind
        : undefined;
    const failureTag =
      serverMeta.servedFrom === 'fallback'
        ? lastKind && lastKind !== 'ok'
          ? lastKind
          : fullCase.generationMeta.failureReason ?? 'fallback'
        : undefined;
    recordCaseGenOutcome({
      modeKey,
      servedFrom: serverMeta.servedFrom,
      cachedCaseKind: serverMeta.cachedCaseKind,
      quotaHard: serverMeta.quotaHard,
      totalMs: serverMeta.serverTimings.totalMs,
      attempts: fullCase.generationMeta.attempts,
      failure: failureTag,
      outputChars: diagnostics[diagnostics.length - 1]?.outputChars,
    });
    console.info(
      `[EBI CaseGen][tally] key=${modeKey} servedFrom=${serverMeta.servedFrom} totalMs=${serverMeta.serverTimings.totalMs} attempts=${fullCase.generationMeta.attempts} failure=${failureTag ?? 'none'}`,
    );
    console.info(
      '[EBI CaseGen][request]',
      JSON.stringify({
        mode: modeKey,
        suspectCount,
        servedFrom: serverMeta.servedFrom,
        attempts: fullCase.generationMeta.attempts,
        attemptKinds: serverMeta.attemptKinds ?? [],
        totalMs: serverMeta.serverTimings.totalMs,
        requestId,
      }),
    );
    console.info('[EBI CaseGen][served]', JSON.stringify(serverMeta));

    return NextResponse.json({
      ok: true,
      caseData: publicCase,
      caseSeal,
      serverMeta,
    });
  } catch (err) {
    const requestId = crypto.randomUUID();
    if (isSessionSecretConfigError(err)) {
      const baseRes = createMissingSessionSecretResponse();
      const baseJson = (await baseRes.json().catch(() => ({}))) as {
        error?: string;
      };
      return NextResponse.json(
        {
          ok: false,
          code: 'config',
          error: baseJson.error ?? 'الخدمة غير متوفرة مؤقتاً.',
          requestId,
        },
        { status: 503 },
      );
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isDeadlineOrProvider =
      /timed out|timeout|429|503|502|504|fetch|network|quota|GEMINI|GROQ/i.test(
        rawMsg,
      );
    const code = /timed out|timeout/i.test(rawMsg)
      ? 'deadline'
      : isDeadlineOrProvider
        ? 'provider'
        : 'provider';
    console.error('[EBI cases/generate] error:', { requestId, code, err });
    return NextResponse.json(
      {
        ok: false,
        code,
        error: toFriendlyArabicAiError(err),
        requestId,
      },
      { status: isDeadlineOrProvider ? 503 : 500 },
    );
  }
}
