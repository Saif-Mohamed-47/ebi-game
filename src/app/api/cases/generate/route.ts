import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  generateOrLoadCase,
  recheckServedCase,
} from '@/lib/cases/case-engine';
import { scheduleServedCaseVerification } from '@/lib/cases/case-async-verify';
import { toPublicGenerationMeta } from '@/lib/cases/case-public';
import {
  checkAndConsumeRoomAiBudget,
  planCaseGenBudget,
  resolveDeterministicSampling,
} from '@/lib/cases/case-budget';
import { takeFromWarmPool } from '@/lib/cache/case-cache';
import {
  getRecentServedExclusions,
  recordServedCase,
} from '@/lib/cache/recent-served';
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
  CaseProvenance,
  CaseServerMeta,
  VerificationSource,
} from '@/types/cases';
import { clampSuspectCount } from '@/lib/difficulty';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import { toFriendlyArabicAiError } from '@/lib/security/error-messages';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import { USER_MESSAGES, type UserMessageKey } from '@/lib/errors/user-messages';
import { StoreWriteError } from '@/lib/security/room-store';
import {
  checkApiRateLimit,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import {
  getRoomUsedCaseTemplates,
  isSessionSecretConfigError,
  recordRoomUsedCaseTemplate,
  sealCaseForServer,
  unsealCaseForServer,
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
      prefetch?: boolean;
      recheckServedCase?: boolean;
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

    if (body.recheckServedCase === true) {
      const storedForRecheck = await getStoredRoom(roomCode, routeStartedAt);
      const active = storedForRecheck?.room.activeCase;
      if (!active) {
        return NextResponse.json(
          {
            ok: false,
            code: 'recheck_not_applicable',
            reason: 'no_case',
            error: 'لا توجد قضية نشطة للمراجعة.',
            requestId,
          },
          { status: 409 },
        );
      }
      if (active.generationMeta.mode !== 'ai') {
        return NextResponse.json(
          {
            ok: false,
            code: 'recheck_not_applicable',
            reason: 'not_ai',
            error: 'المراجعة متاحة للقضايا المولدة بالذكاء فقط.',
            requestId,
          },
          { status: 409 },
        );
      }
      const rl = checkApiRateLimit('case_recheck', roomCode, {
        maxRequests: 3,
        windowMs: 10 * 60 * 1000,
      });
      if (!rl.allowed) {
        return NextResponse.json(
          {
            ok: false,
            code: 'rate_limited',
            retryAfterSeconds: rl.retryAfterSeconds,
            error: 'تم تجاوز حد طلبات المراجعة لهذه الغرفة.',
            requestId,
          },
          { status: 429 },
        );
      }
      if (active.generationMeta.verifiedByAi === true) {
        return NextResponse.json(
          {
            ok: false,
            code: 'recheck_not_applicable',
            reason: 'already_verified',
            error: 'القضية متحققة بالفعل.',
            requestId,
          },
          { status: 409 },
        );
      }
      const unsealed = unsealCaseForServer({
        caseSeal: storedForRecheck.room.caseSeal,
        roomCode,
        caseId: active.id,
      });
      if (!unsealed) {
        return NextResponse.json(
          {
            ok: false,
            code: 'recheck_not_applicable',
            reason: 'no_case',
            error: 'تعذر فتح ختم القضية للمراجعة.',
            requestId,
          },
          { status: 409 },
        );
      }
      const recheck = await recheckServedCase({ caseData: unsealed });
      if (recheck.status === 'rechecked') {
        await withRoomLock(roomCode, async () => {
          const latest = await getStoredRoom(roomCode, Date.now());
          if (!latest || latest.room.activeCase?.id !== active.id) return;
          const curMeta = latest.room.activeCase.generationMeta;
          const updatedMeta = toPublicGenerationMeta({
            ...recheck.caseData.generationMeta,
            caseGen: {
              ...(curMeta.caseGen ?? {
                servedFrom: 'generated',
                verificationSource: 'cache_recheck',
                verifiedByAi: true,
                verifierRan: true,
                verifyMs: recheck.verifyMs,
                crossRoomExcluded: 0,
                crossRoomGuard: 'ok',
                samplingDue: true,
                caseSeq: 1,
                requestId,
              }),
              verificationSource: 'cache_recheck',
              recheckTrigger: 'host',
              verifyMs: recheck.verifyMs,
              verifiedByAi: true,
              verifierRan: true,
            },
          });
          const now = Date.now();
          await setStoredRoom(
            roomCode,
            {
              ...latest,
              room: {
                ...latest.room,
                activeCase: {
                  ...latest.room.activeCase,
                  generationMeta: updatedMeta,
                },
                updatedAt: Math.max(latest.room.updatedAt, now),
              },
              lastTouched: now,
            },
            now,
          );
        });
      }
      const recheckMessageKey: UserMessageKey =
        recheck.reasonCode === 'rate_limited'
          ? 'rate_limited'
          : recheck.reasonCode === 'rejected'
            ? 'verifier_rejected'
            : recheck.reasonCode === 'provider_unavailable'
              ? 'provider_unavailable'
              : 'verifier_unavailable';
      return NextResponse.json({
        ok: true,
        requestId,
        recheck: {
          caseId: active.id,
          status: recheck.status,
          verificationSource: recheck.verificationSource,
          verifiedByAi: recheck.verifiedByAi,
          verifyMs: recheck.verifyMs,
          ...(recheck.reasonCode
            ? {
                reasonCode: recheck.reasonCode,
                message: USER_MESSAGES[recheckMessageKey],
              }
            : {}),
        },
      });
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

    const isPrefetch = body.prefetch === true;
    const isOfflineOrArchive = Boolean(body.forceFallback) || category === 'real_old';
    let quotaExceededFallbackReason: string | undefined;
    let quotaReasonCode: 'ip_window_exhausted' | 'room_budget_exhausted' | undefined;
    if (!isOfflineOrArchive) {
      const rateLimit = checkApiRateLimit('cases_generate_ip', clientKey, {
        maxRequests: 60,
        windowMs: 60 * 60 * 1000,
      });
      if (!rateLimit.allowed) {
        quotaReasonCode = 'ip_window_exhausted';
        quotaExceededFallbackReason = USER_MESSAGES.ip_window_exhausted;
      }
    }

    const egyptianSetting: EgyptianSetting = VALID_SETTINGS.has(
      body.egyptianSetting as EgyptianSetting,
    )
      ? (body.egyptianSetting as EgyptianSetting)
      : 'random';

    const suspectCount = clampSuspectCount(Number(body.suspectCount ?? 5));
    const budget = planCaseGenBudget(suspectCount);
    const recentStartedAt = Date.now();
    const recentPromise = getRecentServedExclusions({
      roomCode,
      now: routeStartedAt,
    });

    const clientExcluded = Array.isArray(body.excludeCaseIds)
      ? body.excludeCaseIds
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .slice(-120)
      : [];
    const serverUsed = getRoomUsedCaseTemplates(roomCode);
    const storedEntry = await getStoredRoom(roomCode, routeStartedAt);
    const roomLedger: CaseLedger | null = storedEntry?.room.caseLedger ?? null;
    const recent = await recentPromise;
    const recentServeMs = Date.now() - recentStartedAt;
    const { effectiveSeed, rotated } = resolveEffectiveSeed(seed, {
      caseIds: roomLedger?.caseIds ?? [],
      seeds: [...(roomLedger?.seeds ?? []), ...recent.seeds],
    });

    const { caseSeq, samplingDue, structuralRun } = resolveDeterministicSampling({
      servedBefore: roomLedger?.caseIds.length ?? 0,
      consecutiveStructural: storedEntry?.room.consecutiveStructuralCount ?? 0,
      hasStoredRoom: Boolean(storedEntry),
    });

    if (!isOfflineOrArchive && storedEntry) {
      const roomCheck = checkAndConsumeRoomAiBudget(
        storedEntry.room.caseGenWindow,
        routeStartedAt,
      );
      if (!roomCheck.allowed) {
        quotaReasonCode = 'room_budget_exhausted';
        quotaExceededFallbackReason = USER_MESSAGES.room_budget_exhausted;
      }
    }

    const excludedSet = new Set<string>([
      ...clientExcluded,
      ...serverUsed,
      ...(roomLedger?.caseIds ?? []),
      ...recent.ids,
    ]);
    const combinedExcluded = Array.from(excludedSet).slice(-120);

    const diagnostics: CaseGenDiagnostic[] = [];
    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: budget.deadlineMs,
      ...(quotaReasonCode ? { fallbackReason: quotaReasonCode } : {}),
    };
    const engineStartedAt = Date.now();
    const queueMs = engineStartedAt - routeStartedAt;
    const requestDeadlineAt = routeStartedAt + budget.deadlineMs;

    let fullCase =
      quotaReasonCode
        ? takeFromWarmPool({
            category,
            suspectCount,
            excludeCaseIds: combinedExcluded,
          })
        : null;
    if (fullCase) {
      telemetry.servedFrom = 'warm_pool';
      telemetry.provenance = 'ai';
    } else {
      fullCase = await generateOrLoadCase({
        seed: effectiveSeed,
        category,
        egyptianSetting,
        suspectCount,
        preferredHistoricalCaseId: body.preferredHistoricalCaseId,
        excludeCaseIds: combinedExcluded,
        forceFallback: Boolean(body.forceFallback) || Boolean(quotaReasonCode),
        fallbackReasonOverride: quotaExceededFallbackReason,
        bypassCache: Boolean(body.bypassCache),
        diagnostics,
        clientKey,
        telemetry,
        deadlineAt: requestDeadlineAt,
        samplingDue,
        skipClientQuota: true,
        deferVerification: !isPrefetch && Boolean(storedEntry),
      });
    }
    if (diagnostics.length > 0) {
      console.info('[EBI CaseGen][diag]', JSON.stringify(diagnostics));
    }

    const fallbackMatch = fullCase.id.match(/^(FB-[A-Z]+-\d+)/);
    const usedTemplateId =
      fullCase.historicalMeta?.sourceCaseId ?? fallbackMatch?.[1] ?? null;
    if (!isPrefetch) {
      recordRoomUsedCaseTemplate(roomCode, usedTemplateId);
      recordServedCase({
        caseId: fullCase.id,
        seed: fullCase.seed,
        roomCode,
        at: Date.now(),
      });
    }

    const postStartedAt = Date.now();
    if (!isOfflineOrArchive && postStartedAt > requestDeadlineAt) {
      return NextResponse.json(
        {
          ok: false,
          code: 'deadline',
          retryable: true,
          error: 'انتهى وقت توليد القضية المسموح — جرّب تاني.',
          requestId,
        },
        { status: 503 },
      );
    }

    // Store complete case on server only & seal ciphertext for stateless serverless hops
    const caseSeal = sealCaseForServer(fullCase, roomCode);
    const publicCase = sanitizeCaseForClient(fullCase);

    const roomMode =
      typeof body.mode === 'string' && VALID_MODES.has(body.mode)
        ? body.mode
        : undefined;
    const modeKey = resolveCaseGenModeKey({ mode: roomMode, suspectCount });

    const servedFrom = telemetry.servedFrom ?? 'fallback';
    const fallbackReason =
      servedFrom === 'fallback'
        ? telemetry.fallbackReason ?? quotaReasonCode ?? 'provider_error'
        : telemetry.fallbackReason;
    const verification =
      telemetry.verification ??
      (fullCase.generationMeta.verifiedByAi ? 'ai' : 'structural_only');
    const provenance: CaseProvenance =
      telemetry.provenance ??
      (fullCase.generationMeta.mode === 'historical_direct'
        ? 'historical'
        : fullCase.generationMeta.mode === 'offline_fallback'
          ? 'fallback'
          : 'ai');
    const verificationSource: VerificationSource =
      telemetry.verificationSource ??
      (fullCase.generationMeta.verifiedByAi
        ? 'generated'
        : samplingDue
          ? telemetry.attemptKinds?.some(
              (k) => k.kind === 'skipped_no_verifier_time',
            )
              ? 'verifier_skipped_deadline'
              : 'verifier_unavailable'
          : 'not_due');
    const recheckTrigger: 'auto' | undefined =
      verificationSource === 'cache_recheck' ? 'auto' : undefined;

    publicCase.generationMeta.caseGen = {
      servedFrom,
      verificationSource,
      provenance,
      ...(quotaReasonCode ? { capacityReason: quotaReasonCode } : {}),
      ...(recheckTrigger ? { recheckTrigger } : {}),
      verifiedByAi: Boolean(fullCase.generationMeta.verifiedByAi),
      verifierRan: Boolean(telemetry.verifierRan),
      verifyMs: telemetry.verificationMs,
      crossRoomExcluded: recent.ids.length,
      crossRoomGuard: recent.guard,
      samplingDue,
      caseSeq,
      requestId,
    };

    let lockWaitMs = 0;
    if (!isPrefetch && storedEntry) {
      const lockStartedAt = Date.now();
      await withRoomLock(roomCode, async () => {
        lockWaitMs = Date.now() - lockStartedAt;
        const now = Date.now();
        if (!isOfflineOrArchive && now > requestDeadlineAt) {
          return;
        }
        const latest = await getStoredRoom(roomCode, now);
        if (!latest) return;
        const nextLedger = mergeLedger(latest.room.caseLedger, {
          caseId: fullCase.id,
          seed: effectiveSeed,
        });
        const usedAiNow =
          !isOfflineOrArchive &&
          !quotaReasonCode &&
          (telemetry.servedFrom === 'generated' ||
            telemetry.servedFrom === 'unverified_ai');
        const nextWindow = usedAiNow
          ? checkAndConsumeRoomAiBudget(latest.room.caseGenWindow, now).nextWindow
          : latest.room.caseGenWindow;
        const nextConsecutiveStructural = telemetry.verifierRan
          ? 0
          : (latest.room.consecutiveStructuralCount ?? 0) + 1;
        if (nextConsecutiveStructural >= 10) {
          console.warn('[EBI CaseGen][verifier] sampling starved');
        }
        const canAttachCase = (latest.room.caseGenCaseSeq ?? 0) <= caseSeq;
        await setStoredRoom(
          roomCode,
          {
            ...latest,
            room: {
              ...latest.room,
              caseLedger: nextLedger,
              ...(nextWindow ? { caseGenWindow: nextWindow } : {}),
              consecutiveStructuralCount: nextConsecutiveStructural,
              ...(canAttachCase
                ? {
                    activeCase: publicCase,
                    caseSeal,
                    caseGenAttachedAt: now,
                    caseGenCaseSeq: caseSeq,
                  }
                : {}),
              updatedAt: Math.max(latest.room.updatedAt, now),
            },
            lastTouched: now,
          },
          now,
        );
      });
      if (!isOfflineOrArchive && Date.now() > requestDeadlineAt) {
        return NextResponse.json(
          {
            ok: false,
            code: 'deadline',
            retryable: true,
            error: 'انتهى وقت توليد القضية المسموح — جرّب تاني.',
            requestId,
          },
          { status: 503 },
        );
      }
    }

    const postMs = Math.max(0, Date.now() - postStartedAt - lockWaitMs);

    const serverMeta: CaseServerMeta = {
      servedFrom,
      ...(telemetry.cachedCaseKind ? { cachedCaseKind: telemetry.cachedCaseKind } : {}),
      ...(telemetry.quotaHard ? { quotaHard: true } : {}),
      requestId,
      serverTimings: {
        queueMs,
        cacheMs: telemetry.cacheMs,
        generationMs: telemetry.generationMs,
        verificationMs: telemetry.verificationMs,
        lockWaitMs,
        postMs,
        totalMs: Date.now() - routeStartedAt,
      },
      deadlineMs: budget.deadlineMs,
      targetMs: budget.targetMs,
      budgetMs: budget.deadlineMs,
      verifierRan: telemetry.verifierRan ?? false,
      verification,
      verificationSource,
      provenance,
      ...(quotaReasonCode ? { capacityReason: quotaReasonCode } : {}),
      ...(recheckTrigger ? { recheckTrigger } : {}),
      samplingDue,
      caseSeq,
      consecutiveStructural: structuralRun,
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(telemetry.infraRetries !== undefined
        ? { infraRetries: telemetry.infraRetries }
        : {}),
      ...(telemetry.attemptKinds ? { attemptKinds: telemetry.attemptKinds } : {}),
      effectiveSeed,
      rotated,
      recentServeMs,
      crossRoomExcluded: recent.ids.length,
      crossRoomGuard: recent.guard,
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

    if (verificationSource === 'pending' && !isPrefetch && storedEntry) {
      scheduleServedCaseVerification({
        roomCode,
        caseId: fullCase.id,
        requestId,
      });
    }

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
    if (
      err instanceof StoreWriteError ||
      (err as { code?: string })?.code === 'store_write_failed'
    ) {
      return NextResponse.json(
        {
          ok: false,
          code: 'store_write_failed',
          error: USER_MESSAGES.store_write_failed,
          requestId,
          retryable: true,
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
