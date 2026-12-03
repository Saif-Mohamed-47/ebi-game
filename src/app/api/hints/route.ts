import { NextRequest, NextResponse } from 'next/server';
import {
  buildHintPreviewOffer,
  confirmAndGenerateHint,
} from '@/lib/hints/hint-engine';
import { checkAndConsumeInterrogationQuota } from '@/lib/interrogation/interrogation-engine';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import {
  isSessionSecretConfigError,
  unsealCaseForServer,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';
import type {
  HintPreviewOffer,
  HintTier,
  InvestigationProgress,
  Player,
} from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const clientKey = getClientIpKey(req);
  const rl = checkApiRateLimit('hints', clientKey, {
    maxRequests: 35,
    windowMs: 10 * 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const parsedBody = await parseJsonBodySafe<{
      action?: 'preview' | 'confirm';
      roomCode?: string;
      roomToken?: string;
      caseId?: string;
      caseSeal?: string | null;
      tier?: number;
      players?: Player[];
      investigation?: InvestigationProgress;
      refusingSuspectIds?: string[];
      requestingPlayerId?: string;
      requestingPlayerName?: string;
      offer?: HintPreviewOffer;
      forceOffline?: boolean;
    }>(req);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }
    const body = parsedBody.data;

    const roomCode = normalizeRoomCode(body.roomCode ?? '');
    if (!isValidRoomCode(roomCode)) {
      return NextResponse.json(
        { ok: false, error: 'كود الغرفة غير صحيح.' },
        { status: 400 },
      );
    }

    const token = req.headers.get('x-ebi-room-token') ?? body.roomToken;
    const session = verifyRoomSessionToken(token, roomCode);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: 'جلسة الغرفة غير صالحة.' },
        { status: 403 },
      );
    }

    const fullCase = unsealCaseForServer({
      caseSeal: body.caseSeal,
      roomCode,
      caseId: body.caseId,
    });

    if (!fullCase) {
      return NextResponse.json(
        { ok: false, error: 'ملف القضية غير متاح حالياً أو انتهت الجلسة.' },
        { status: 403 },
      );
    }

    if (body.action === 'preview') {
      const tier: HintTier =
        body.tier === 3 ? 3 : body.tier === 2 ? 2 : 1;
      const offer = buildHintPreviewOffer({
        caseData: fullCase,
        tier,
        players: body.players ?? [],
        investigation: body.investigation ?? {
          unlockedClueRound: 1,
          lostClueIds: [],
          revealedHints: [],
          roomPointsPenalty: 0,
          blockedVoterIds: [],
          discussionDurationSeconds: 180,
          theories: [],
        },
        refusingSuspectIds: body.refusingSuspectIds ?? [],
        requestingPlayerId: body.requestingPlayerId ?? 'host',
      });
      return NextResponse.json({ ok: true, offer });
    }

    if (body.action === 'confirm' && body.offer) {
      const quota = checkAndConsumeInterrogationQuota(`hint:${clientKey}`);

      const hint = await confirmAndGenerateHint({
        caseData: fullCase,
        offer: body.offer,
        requestedByPlayerId: body.requestingPlayerId ?? 'host',
        requestedByPlayerName: body.requestingPlayerName ?? 'محقق',
        forceOffline: Boolean(body.forceOffline) || !quota.allowed,
      });
      return NextResponse.json({ ok: true, hint });
    }

    return NextResponse.json(
      { ok: false, error: 'نوع طلب التلميح غير صحيح.' },
      { status: 400 },
    );
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return createMissingSessionSecretResponse();
    }
    return NextResponse.json(
      { ok: false, error: 'تعذر تجهيز التلميح دلوقتي، جرب تاني.' },
      { status: 500 },
    );
  }
}
