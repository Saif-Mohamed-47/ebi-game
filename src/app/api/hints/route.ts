import { NextRequest, NextResponse } from 'next/server';
import {
  buildHintPreviewOffer,
  confirmAndGenerateHint,
} from '@/lib/hints/hint-engine';
import { checkAndConsumeInterrogationQuota } from '@/lib/interrogation/interrogation-engine';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  applyConfirmedHintToRoom,
  createInitialInvestigationProgress,
} from '@/lib/room-state';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import { withRoomLock } from '@/lib/security/room-lock';
import { getStoredRoom, setStoredRoom } from '@/lib/security/room-store';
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
      const stored = await getStoredRoom(roomCode);
      const isSinglePhoneHost =
        stored?.room.settings.mode === 'single_phone' && session.isHost;
      const effectiveRequesterId =
        isSinglePhoneHost && body.requestingPlayerId
          ? body.requestingPlayerId
          : stored
            ? session.playerId
            : (body.requestingPlayerId ?? session.playerId);

      const offer = buildHintPreviewOffer({
        caseData: fullCase,
        tier,
        players: stored ? stored.room.players : (body.players ?? []),
        investigation: stored
          ? (stored.room.investigation ??
            createInitialInvestigationProgress(
              stored.room.settings.discussionMinutes,
            ))
          : (body.investigation ??
            createInitialInvestigationProgress(3)),
        refusingSuspectIds: stored
          ? (stored.room.interrogation?.refusingSuspectIds ?? [])
          : (body.refusingSuspectIds ?? []),
        requestingPlayerId: effectiveRequesterId,
      });
      return NextResponse.json({ ok: true, offer });
    }

    if (body.action === 'confirm' && body.offer) {
      const quota = checkAndConsumeInterrogationQuota(`hint:${clientKey}`);
      const preStored = await getStoredRoom(roomCode);
      const isSinglePhoneHost =
        preStored?.room.settings.mode === 'single_phone' && session.isHost;
      const effectiveRequesterId =
        isSinglePhoneHost && body.requestingPlayerId
          ? body.requestingPlayerId
          : preStored
            ? session.playerId
            : (body.requestingPlayerId ?? session.playerId);
      const matchedPlayer = preStored?.room.players.find(
        (p) => p.id === effectiveRequesterId,
      );
      const effectiveRequesterName =
        matchedPlayer?.name ??
        (isSinglePhoneHost ? body.requestingPlayerName : undefined) ??
        body.requestingPlayerName ??
        'محقق';

      const hint = await confirmAndGenerateHint({
        caseData: fullCase,
        offer: body.offer,
        requestedByPlayerId: effectiveRequesterId,
        requestedByPlayerName: effectiveRequesterName,
        forceOffline: Boolean(body.forceOffline) || !quota.allowed,
      });

      const savedRoom = await withRoomLock(roomCode, async () => {
        const latestEntry = await getStoredRoom(roomCode);
        if (!latestEntry) {
          return undefined;
        }
        const alreadyApplied =
          latestEntry.room.investigation?.revealedHints.some(
            (h) => h.id === hint.id,
          ) ?? false;
        const nextRoom = alreadyApplied
          ? latestEntry.room
          : applyConfirmedHintToRoom(latestEntry.room, hint);
        if (!alreadyApplied) {
          await setStoredRoom(roomCode, {
            ...latestEntry,
            room: nextRoom,
          });
        }
        return nextRoom;
      });

      return NextResponse.json({
        ok: true,
        hint,
        ...(savedRoom ? { room: savedRoom } : {}),
      });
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
