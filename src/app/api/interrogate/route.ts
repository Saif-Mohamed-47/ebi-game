import { NextRequest, NextResponse } from 'next/server';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { interrogateSuspect } from '@/lib/interrogation/interrogation-engine';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  alignTurnIndexToPlayer,
  getCurrentTurnPlayer,
  getRawTurnSlotPlayer,
  recordPlayerPresence,
} from '@/lib/room-state';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import { getStoredRoom, setStoredRoom } from '@/lib/security/room-store';
import {
  isSessionSecretConfigError,
  unsealCaseForServer,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';
import type { GeneratedCase } from '@/types/cases';
import type { InterrogationMessage, RoomState } from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function scrubRoomForTurnError(room: RoomState): RoomState {
  if (!room.activeCase) return room;
  return {
    ...room,
    activeCase: sanitizeCaseForClient(room.activeCase as GeneratedCase),
  };
}

export async function POST(req: NextRequest) {
  const clientKey = getClientIpKey(req);
  const rl = checkApiRateLimit('interrogate', clientKey, {
    maxRequests: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const parsedBody = await parseJsonBodySafe<{
      roomCode?: string;
      roomToken?: string;
      caseId?: string;
      caseSeal?: string | null;
      suspectId?: string;
      playerName?: string;
      question?: string;
      expectedTurnIndex?: number;
      unlockedClueRound?: number;
      statementLedger?: Array<{
        suspectId?: unknown;
        turnNumber?: unknown;
        question?: unknown;
        answer?: unknown;
      }>;
      foundContradictionIds?: unknown[];
      historyForSuspect?: InterrogationMessage[];
      refusingSuspectIds?: string[];
      forceOffline?: boolean;
    }>(req);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }
    const body = parsedBody.data;
    const now = Date.now();

    const roomCode = normalizeRoomCode(body.roomCode ?? '');
    if (!isValidRoomCode(roomCode)) {
      return NextResponse.json(
        { ok: false, error: 'كود الغرفة غير صحيح.' },
        { status: 400 },
      );
    }

    const token = req.headers.get('x-ebi-room-token') ?? body.roomToken;
    const session = verifyRoomSessionToken(token, roomCode, now);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: 'جلسة الغرفة غير صالحة للاستجواب.' },
        { status: 403 },
      );
    }

    if (!body.caseId || !body.suspectId || !body.question) {
      return NextResponse.json(
        { ok: false, error: 'البيانات المطلوبة للاستجواب ناقصة.' },
        { status: 400 },
      );
    }

    // Verify turn ownership on server BEFORE spending LLM quota (skip in single_phone)
    let authorizedTurnIndex: number | undefined = body.expectedTurnIndex;
    const storedEntry = await getStoredRoom(roomCode, now);
    if (storedEntry && storedEntry.room.settings.mode !== 'single_phone') {
      const isMember = storedEntry.room.players.some(
        (p) => p.id === session.playerId,
      );
      if (!isMember) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب ده مش مسجل جوه الغرفة حالياً.' },
          { status: 403 },
        );
      }

      const roomWithPresence = recordPlayerPresence(
        storedEntry.room,
        session.playerId,
        now,
      );
      const serverTurnIndex = roomWithPresence.interrogation?.turnIndex ?? 0;

      if (
        typeof body.expectedTurnIndex === 'number' &&
        Number.isFinite(body.expectedTurnIndex) &&
        body.expectedTurnIndex !== serverTurnIndex
      ) {
        await setStoredRoom(
          roomCode,
          {
            ...storedEntry,
            room: roomWithPresence,
            lastTouched: now,
          },
          now,
        );
        return NextResponse.json(
          {
            ok: false,
            error: 'turn_changed',
            messageAr: 'الدور اتغير، سؤالك لسه محفوظ.',
            room: scrubRoomForTurnError(roomWithPresence),
            serverNow: now,
          },
          { status: 409 },
        );
      }

      const turnPlayer = getCurrentTurnPlayer(roomWithPresence, now);
      if (!turnPlayer || turnPlayer.id !== session.playerId) {
        await setStoredRoom(
          roomCode,
          {
            ...storedEntry,
            room: roomWithPresence,
            lastTouched: now,
          },
          now,
        );
        return NextResponse.json(
          {
            ok: false,
            error: turnPlayer
              ? `مش دورك دلوقتي — الدور الحالي عند ${turnPlayer.name}.`
              : 'لا يوجد محققون في الغرفة.',
          },
          { status: 403 },
        );
      }

      const rawSlot = getRawTurnSlotPlayer(roomWithPresence);
      const roomToPersist =
        rawSlot && rawSlot.id !== session.playerId
          ? alignTurnIndexToPlayer(roomWithPresence, session.playerId, now)
          : roomWithPresence;

      authorizedTurnIndex = roomToPersist.interrogation?.turnIndex ?? serverTurnIndex;
      await setStoredRoom(
        roomCode,
        {
          ...storedEntry,
          room: roomToPersist,
          lastTouched: now,
        },
        now,
      );
    }

    const fullCase = unsealCaseForServer({
      caseSeal: body.caseSeal,
      roomCode,
      caseId: body.caseId,
      now,
    });

    if (!fullCase) {
      return NextResponse.json(
        { ok: false, error: 'ملف القضية غير صالح أو انتهت الجلسة.' },
        { status: 403 },
      );
    }

    const rawRound = Number(body.unlockedClueRound);
    const unlockedClueRound: 1 | 2 | 3 =
      rawRound === 1 ? 1 : rawRound === 2 ? 2 : 3;

    // Server-side statement ledger for online/duel rooms; bounded client ledger ONLY for single_phone
    let statementLedger: Array<{
      suspectId: string;
      turnNumber: number;
      question: string;
      answer: string;
    }> = [];
    let foundContradictionIds: string[] = [];

    if (storedEntry && storedEntry.room.settings.mode !== 'single_phone') {
      statementLedger = (storedEntry.room.interrogation?.messages ?? [])
        .slice(-40)
        .map((m) => ({
          suspectId: m.suspectId,
          turnNumber: m.turnNumber,
          question: m.question,
          answer: m.answer,
        }));
      foundContradictionIds =
        storedEntry.room.interrogation?.foundContradictionIds ?? [];
    } else {
      if (Array.isArray(body.statementLedger)) {
        statementLedger = body.statementLedger
          .slice(-12)
          .filter(
            (e) =>
              e &&
              typeof e.suspectId === 'string' &&
              typeof e.question === 'string' &&
              typeof e.answer === 'string',
          )
          .map((e, idx) => ({
            suspectId: String(e.suspectId).trim().slice(0, 40),
            turnNumber:
              typeof e.turnNumber === 'number' && Number.isFinite(e.turnNumber)
                ? e.turnNumber
                : idx + 1,
            question: String(e.question).trim().slice(0, 280),
            answer: String(e.answer).trim().slice(0, 280),
          }));
      }
      if (Array.isArray(body.foundContradictionIds)) {
        foundContradictionIds = body.foundContradictionIds
          .filter((id): id is string => typeof id === 'string')
          .slice(0, 12);
      }
    }

    const result = await interrogateSuspect({
      caseData: fullCase,
      suspectId: body.suspectId,
      playerName: body.playerName?.trim() || 'محقق',
      question: body.question,
      unlockedClueRound,
      statementLedger,
      foundContradictionIds,
      historyForSuspect: Array.isArray(body.historyForSuspect)
        ? body.historyForSuspect.slice(-16)
        : [],
      refusingSuspectIds: Array.isArray(body.refusingSuspectIds)
        ? body.refusingSuspectIds
        : [],
      forceOffline: Boolean(body.forceOffline),
      clientKey,
    });

    return NextResponse.json({
      ok: true,
      result,
      authorizedTurnIndex,
      serverNow: Date.now(),
    });
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return createMissingSessionSecretResponse();
    }
    return NextResponse.json(
      { ok: false, error: 'تعذر الحصول على رد المشتبه فيه دلوقتي، جرب تاني.' },
      { status: 400 },
    );
  }
}
