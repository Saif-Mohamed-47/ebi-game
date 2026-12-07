import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  buildRevealPayload,
  mergeRevealIntoCase,
  toPublicForensic,
} from '@/lib/cases/case-sanitizer';
import {
  toPublicGenerationMeta,
  toPublicReplyMode,
} from '@/lib/cases/case-public';
import { validateCaseForensic } from '@/lib/cases/case-validator';
import { buildOfflineForensic } from '@/lib/cases/forensic-builder';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import { sanitizeAvatarConfig } from '@/lib/avatar';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import {
  MAX_ROOM_PLAYERS,
  alignTurnIndexToPlayer,
  appendPlayerTheory,
  autoSkipAbsentTurnHolder,
  buildRoomStateRev,
  castPlayerVote,
  createInitialRoomState,
  extendInterrogationBudget,
  getCurrentTurnPlayer,
  getInterrogationBudgetStatus,
  getMaxForensicRequests,
  getPresenceAbsentMs,
  getRawTurnSlotPlayer,
  isPlayerAbsent,
  mergeInterrogationProgress,
  mergeInvestigationProgress,
  reconcileInterrogationRoster,
  recordForensicRequestInRoom,
  recordInterrogationExchange,
  recordPlayerPresence,
  removePlayerFromRoom,
  resolveActivePhase,
  resolveTurnState,
  restoreSkippedTurnIfEligible,
  seedInterrogationPhasePresence,
  skipInterrogationTurn,
  startVotingPhase,
  updateRoomSettings,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import {
  DUEL_FORFEIT_ABSENT_MS,
  DUEL_MAX_WRONG,
  DUEL_QUESTION_BUDGET,
  DUEL_WRONG_COOLDOWN_MS,
  computeDuelUnlockedClueRound,
  createInitialDuelState,
  ensureDuelPrivateState,
  evaluateDuelTimeoutLazily,
  finalizeDuel,
  resolveDuelStatus,
  toPublicDuel,
} from '@/lib/duel/duel-engine';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import { withRoomLock } from '@/lib/security/room-lock';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import {
  StoreWriteError,
  deleteStoredRoom,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import {
  isSessionSecretConfigError,
  issueRevealAuthorizationToken,
  issueRoomSessionToken,
  unsealCaseForServer,
  verifyRevealAuthorizationToken,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';
import type {
  AvatarConfig,
  AvatarExpression,
  InterrogationReplyMode,
  InterrogationState,
  Player,
  PlayerTheory,
  RoomPhase,
  RoomSettings,
  RoomState,
} from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const ROOM_LOCK_TIMEOUT_MS = 8_000;

export type RoomErrorCode =
  | 'phase_inactive'
  | 'turn_mismatch'
  | 'not_member'
  | 'cap_reached'
  | 'budget_exhausted'
  | 'duplicate_request'
  | 'phase_changed'
  | 'phase_not_allowed'
  | 'holder_present'
  | 'host_token_required'
  | 'session_required'
  | 'store_write_failed'
  | 'not_found'
  | 'rate_limited'
  | 'internal'
  | 'unauthorized'
  | 'bad_request'
  | 'conflict';

function roomError(
  status: number,
  code: RoomErrorCode,
  messageAr: string,
  requestId: string,
  retryable: boolean = false,
): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code,
      error: messageAr,
      messageAr,
      requestId,
      retryable,
    },
    { status, headers: NO_STORE_HEADERS },
  );
}

function inferRoomErrorCode(status: number, messageAr: string): {
  code: RoomErrorCode;
  retryable: boolean;
} {
  if (status === 429) return { code: 'rate_limited', retryable: true };
  if (status === 404) return { code: 'not_found', retryable: false };
  if (status >= 500) return { code: 'internal', retryable: true };
  if (status === 403) {
    if (/دور|الدور/.test(messageAr)) {
      return { code: 'turn_mismatch', retryable: false };
    }
    return { code: 'unauthorized', retryable: false };
  }
  if (status === 409) {
    if (/رصيد/.test(messageAr)) {
      return { code: 'budget_exhausted', retryable: false };
    }
    if (/حد الأقصى|قبل كده|اتطلب/.test(messageAr)) {
      return { code: 'cap_reached', retryable: false };
    }
    return { code: 'conflict', retryable: false };
  }
  if (/مرحلة|الطور|استجواب|تصويت|مناقشة/.test(messageAr)) {
    return { code: 'phase_changed', retryable: false };
  }
  return { code: 'bad_request', retryable: false };
}

function withPlayerPresence(
  room: RoomState,
): RoomState & { presenceAbsentMs: number } {
  const presenceAbsentMs = getPresenceAbsentMs(resolveActivePhase(room));
  return {
    ...room,
    players: room.players.map((p) => ({
      ...p,
      lastSeenAt: room.presence?.[p.id] ?? null,
      presenceAbsentMs,
    })),
    presenceAbsentMs,
  };
}

async function normalizeRoomResponse(
  res: NextResponse,
  requestId: string,
): Promise<NextResponse> {
  if (res.status < 400) {
    const body = (await res.clone().json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (body && body.ok === true && body.room) {
      const r = body.room as RoomState;
      const projectedRoom = withPlayerPresence(r);
      return NextResponse.json(
        {
          ...body,
          room: projectedRoom,
          ...(typeof body.stateRev !== 'number'
            ? {
                stateRev:
                  typeof r.updatedAt === 'number' ? r.updatedAt : Date.now(),
              }
            : {}),
        },
        { status: res.status, headers: res.headers },
      );
    }
    return res;
  }
  return normalizeRoomErrorResponse(res, requestId);
}
async function normalizeRoomErrorResponse(
  res: NextResponse,
  requestId: string,
): Promise<NextResponse> {
  if (res.status < 400) return res;
  const body = (await res.clone().json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return res;
  if (
    body.ok === false &&
    typeof body.code === 'string' &&
    typeof body.messageAr === 'string' &&
    typeof body.requestId === 'string' &&
    typeof body.retryable === 'boolean'
  ) {
    return res;
  }
  const messageAr =
    typeof body.messageAr === 'string'
      ? body.messageAr
      : typeof body.error === 'string'
        ? body.error
        : 'حدث خطأ غير متوقع.';
  const inferred = inferRoomErrorCode(res.status, messageAr);
  return NextResponse.json(
    {
      ...body,
      ok: false,
      code: typeof body.code === 'string' ? body.code : inferred.code,
      error: typeof body.error === 'string' ? body.error : messageAr,
      messageAr,
      requestId: typeof body.requestId === 'string' ? body.requestId : requestId,
      retryable:
        typeof body.retryable === 'boolean' ? body.retryable : inferred.retryable,
    },
    { status: res.status, headers: res.headers },
  );
}

async function withLockedRoom(
  code: string,
  requestId: string,
  task: () => Promise<NextResponse>,
): Promise<NextResponse> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      withRoomLock(code, task),
      new Promise<NextResponse>((resolve) => {
        timer = setTimeout(() => {
          resolve(
            roomError(
              503,
              'internal',
              'الخادم مشغول حالياً، جرّب تاني.',
              requestId,
              true,
            ),
          );
        }, ROOM_LOCK_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const BAD_CODE_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_BAD_CODE_ATTEMPTS_PER_MIN = 10;

const CLIENT_MUTABLE_PHASES = new Set<RoomPhase>([
  'lobby',
  'briefing_preview',
  'case_briefing',
  'interrogation',
  'discussion',
]);

/**
 * Ensures any non-reveal room snapshot stored/returned by the room registry never contains solutions.
 */
function scrubRoomActiveCaseIfNeeded(
  room: RoomState,
  allowRevealSolution: boolean = false,
): RoomState {
  if (!room.activeCase) {
    return room;
  }
  if (allowRevealSolution && room.phase === 'reveal') {
    if (room.activeCase.solution) {
      return room;
    }
    if (room.caseSeal) {
      const fullCase = unsealCaseForServer({
        caseSeal: room.caseSeal,
        roomCode: room.code,
        caseId: room.activeCase.id,
      });
      if (fullCase) {
        return {
          ...room,
          activeCase: mergeRevealIntoCase(
            room.activeCase,
            buildRevealPayload(fullCase),
          ) as unknown as typeof room.activeCase,
        };
      }
    }
    return room;
  }
  const ac = room.activeCase;
  return {
    ...room,
    activeCase: {
      id: ac.id,
      seed: ac.seed,
      category: ac.category,
      bannerText: ac.bannerText,
      settingLabel: ac.settingLabel,
      title: ac.title,
      victim: ac.victim,
      incidentSummary: ac.incidentSummary,
      suspectCount: ac.suspectCount,
      difficulty: ac.difficulty,
      ...(ac.difficultyTag ? { difficultyTag: ac.difficultyTag } : {}),
      ...(ac.forensic ? { forensic: toPublicForensic(ac.forensic) } : {}),
      suspects: ac.suspects.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        personality: s.personality,
        alibi: s.alibi,
        motive: s.motive,
        avatar: s.avatar,
      })),
      clues: (
        room.settings.mode === 'duel'
          ? ac.clues.filter((c) => c.round === 1)
          : ac.clues
      ).map((c) => ({
        id: c.id,
        round: c.round,
        title: c.title,
        description: c.description,
      })),
      discussionPrompts: ac.discussionPrompts,
      generationMeta: toPublicGenerationMeta(ac.generationMeta),
    },
  };
}

function consumeBadCodeAttempt(ip: string, now: number): NextResponse | null {
  const rl = checkApiRateLimit(
    'room_bad_code',
    ip,
    { maxRequests: MAX_BAD_CODE_ATTEMPTS_PER_MIN, windowMs: BAD_CODE_WINDOW_MS },
    now,
  );
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }
  return null;
}

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

async function handleGetRooms(req: NextRequest): Promise<NextResponse> {
  const ip = getClientIpKey(req);
  const rl = checkApiRateLimit('rooms_get', ip, {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  const now = Date.now();
  const rawCode = req.nextUrl.searchParams.get('code') ?? '';
  const code = normalizeRoomCode(rawCode);
  if (!isValidRoomCode(code)) {
    const throttled = consumeBadCodeAttempt(ip, now);
    if (throttled) return throttled;
    return NextResponse.json(
      { ok: false, error: 'كود الغرفة غير صحيح (لازم 6 حروف إنجليزية).' },
      { status: 400 },
    );
  }

  const presentedToken = req.headers.get('x-ebi-room-token');
  const verified = verifyRoomSessionToken(presentedToken, code, now);
  if (!verified) {
    return NextResponse.json(
      { ok: false, error: 'ممنوع: لازم يكون معاك توكن لاعب صالح جوه الغرفة دي.' },
      { status: 403 },
    );
  }

  return withRoomLock(code, async () => {
    const entry = await getStoredRoom(code, now);
    if (!entry) {
      const throttled = consumeBadCodeAttempt(ip, now);
      if (throttled) return throttled;
      return NextResponse.json(
        {
          ok: false,
          error:
            'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إنشاء غرفة جديدة.',
        },
        { status: 404 },
      );
    }

    const isMember = entry.room.players.some((p) => p.id === verified.playerId);
    if (!isMember) {
      return NextResponse.json(
        { ok: false, error: 'ممنوع: اللاعب ده مش مسجل جوه الغرفة.' },
        { status: 403 },
      );
    }

    const prevSeen = entry.room.presence?.[verified.playerId] ?? 0;
    const roomWithPresence = recordPlayerPresence(entry.room, verified.playerId, now);
    const { room: finalRoom, restored } = restoreSkippedTurnIfEligible(
      roomWithPresence,
      verified.playerId,
      now,
    );
    if (restored || now - prevSeen >= 5_000) {
      await setStoredRoom(
        code,
        {
          ...entry,
          room: finalRoom,
          lastTouched: now,
        },
        now,
      );
    } else {
      entry.room = finalRoom;
    }

    const revealAvailable = finalRoom.phase === 'reveal';
    const allowSolution = revealAvailable;

    return NextResponse.json({
      ok: true,
      serverNow: now,
      revealAvailable,
      ...(restored ? { restored: true } : {}),
      room: withPlayerPresence(scrubRoomActiveCaseIfNeeded(finalRoom, allowSolution)),
    });
  });
}

export async function GET(req: NextRequest) {
  const requestId = crypto.randomUUID();
  try {
    const res = withNoStore(await handleGetRooms(req));
    return await normalizeRoomErrorResponse(res, requestId);
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return await normalizeRoomErrorResponse(
        createMissingSessionSecretResponse(),
        requestId,
      );
    }
    if (
      err instanceof StoreWriteError ||
      (err as { code?: string })?.code === 'store_write_failed'
    ) {
      return withNoStore(
        roomError(
          503,
          'store_write_failed',
          USER_MESSAGES.store_write_failed,
          requestId,
          true,
        ),
      );
    }
    throw err;
  }
}

interface RoomsPostBody {
  action?:
    | 'session'
    | 'create'
    | 'join'
    | 'heartbeat'
    | 'tick'
    | 'away'
    | 'sync'
    | 'leave'
    | 'kick_player'
    | 'update_settings'
    | 'advance_phase'
    | 'append_theory'
    | 'record_exchange'
    | 'skip_turn'
    | 'extend_interrogation'
    | 'forensic_request'
    | 'duel_start'
    | 'duel_view'
    | 'duel_accuse'
    | 'duel_forfeit'
    | 'start_voting'
    | 'cast_vote'
    | 'close_voting';
  code?: string;
  room?: RoomState;
  roomToken?: string;
  clientMutationId?: string;
  expectedTurnIndex?: number;
  expectedQuestionsUsed?: number;
  clientRoom?: RoomState;
  hiddenDurationMs?: number;
  reason?: 'presence' | 'explicit';
  player?: {
    id: string;
    name: string;
    avatar: AvatarConfig;
    expression?: AvatarExpression;
    isReady?: boolean;
  };
  playerId?: string;
  targetPlayerId?: string;
  settings?: Partial<RoomSettings>;
  phase?: RoomPhase;
  suspectId?: string;
  suspectName?: string;
  reactionMs?: number;
  caseId?: string;
  caseSeal?: string | null;
  testId?: string;
  voterName?: string;
  blockedVoterIds?: string[];
  votesCount?: number;
  eligibleVotersCount?: number;
  theory?: {
    id?: string;
    playerId?: string;
    playerName?: string;
    playerAvatar?: AvatarConfig;
    suspectedId?: string;
    suspectedName?: string;
    theoryText?: string;
    timestamp?: number;
  };
  exchange?: {
    playerId?: string;
    playerName?: string;
    playerAvatar?: AvatarConfig;
    suspectId?: string;
    suspectName?: string;
    question?: string;
    answer?: string;
    suspectExpression?: AvatarExpression;
    mode?: InterrogationReplyMode;
    contradictionId?: string;
  };
}

export async function POST(req: NextRequest) {
  const requestId = crypto.randomUUID();
  try {
    const res = await handlePostRooms(req, requestId);
    return await normalizeRoomResponse(res, requestId);
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return await normalizeRoomErrorResponse(
        createMissingSessionSecretResponse(),
        requestId,
      );
    }
    if (
      err instanceof StoreWriteError ||
      (err as { code?: string })?.code === 'store_write_failed'
    ) {
      return withNoStore(
        roomError(
          503,
          'store_write_failed',
          USER_MESSAGES.store_write_failed,
          requestId,
          true,
        ),
      );
    }
    throw err;
  }
}

async function handlePostRooms(
  req: NextRequest,
  requestId: string = crypto.randomUUID(),
): Promise<NextResponse> {
  const ip = getClientIpKey(req);
  const parsedBody = await parseJsonBodySafe<RoomsPostBody>(req);
  if (!parsedBody.ok) {
    const rlBad = checkApiRateLimit('rooms_post', ip, {
      maxRequests: 120,
      windowMs: 60 * 1000,
    });
    if (!rlBad.allowed) {
      return createRateLimitErrorResponse(rlBad.retryAfterSeconds);
    }
    return parsedBody.response;
  }
  const body = parsedBody.data;
  const now = Date.now();

  if (body.action === 'heartbeat') {
    const hbKey = `${ip}:${normalizeRoomCode(body.code ?? '')}`;
    const hbRl = checkApiRateLimit(
      'rooms_heartbeat',
      hbKey,
      { maxRequests: 180, windowMs: 60 * 1000 },
      now,
    );
    if (!hbRl.allowed) {
      return createRateLimitErrorResponse(hbRl.retryAfterSeconds);
    }
  } else {
    const rl = checkApiRateLimit(
      'rooms_post',
      ip,
      { maxRequests: 120, windowMs: 60 * 1000 },
      now,
    );
    if (!rl.allowed) {
      return createRateLimitErrorResponse(rl.retryAfterSeconds);
    }
  }

  const code = normalizeRoomCode(body.code ?? body.room?.code ?? '');
  if (!isValidRoomCode(code)) {
    const throttled = consumeBadCodeAttempt(ip, now);
    if (throttled) return throttled;
    return NextResponse.json(
      { ok: false, error: 'كود الغرفة غير صحيح (لازم 6 حروف إنجليزية).' },
      { status: 400 },
    );
  }

  const headerToken = req.headers.get('x-ebi-room-token');
  const presentedToken = body.roomToken ?? headerToken;

  const existingEntry = await getStoredRoom(code, now);
  const existing = existingEntry?.room ?? null;

  const clientMutationId =
    typeof body.clientMutationId === 'string' &&
    body.clientMutationId.trim().length > 0
      ? body.clientMutationId.trim().slice(0, 128)
      : undefined;

  if (
    clientMutationId &&
    existingEntry &&
    existing &&
    body.action !== 'session' &&
    body.action !== 'create' &&
    existingEntry.recentMutationIds?.includes(clientMutationId) &&
    now - existingEntry.lastTouched < 60_000 &&
    verifyRoomSessionToken(presentedToken, code, now)
  ) {
    return NextResponse.json({
      ok: true,
      room: scrubRoomActiveCaseIfNeeded(existing, existingEntry.votingClosed),
      serverNow: now,
      stateRev: buildRoomStateRev(existing),
      deduplicated: true,
    });
  }

  const res = await (async (): Promise<NextResponse> => {

  // 0) SESSION: authoritative token-based role check (never trusts room.hostId === playerId)
  if (body.action === 'session') {
    if (!existing) {
      return NextResponse.json(
        {
          ok: false,
          code: 'not_found',
          error: 'الغرفة غير موجودة أو انتهت صلاحيتها.',
        },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }
    const tokenSource: 'header' | 'body' | 'none' = headerToken
      ? 'header'
      : body.roomToken
        ? 'body'
        : 'none';
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      const requestedPlayerId =
        typeof body.playerId === 'string'
          ? body.playerId.trim()
          : typeof body.player?.id === 'string'
            ? body.player.id.trim()
            : '';
      if (requestedPlayerId && requestedPlayerId === existing.hostId) {
        return NextResponse.json(
          {
            ok: false,
            code: 'host_token_required',
            tokenSource,
            error: 'يلزم توكن مضيف صالح.',
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      return NextResponse.json(
        {
          ok: false,
          code: 'session_required',
          tokenSource,
          error: 'يلزم توكن جلسة صالح.',
        },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }
    const isMember = existing.players.some((p) => p.id === verified.playerId);
    if (!isMember) {
      return NextResponse.json(
        {
          ok: false,
          code: 'not_member',
          tokenSource,
          error: 'اللاعب ده مش مسجل جوه الغرفة.',
        },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    const hostTokenValid =
      Boolean(verified.isHost) && verified.playerId === existing.hostId;
    return NextResponse.json(
      {
        ok: true,
        role: hostTokenValid ? 'host' : 'guest',
        hostTokenValid,
        tokenSource,
        phase: existing.phase,
        votingClosed: Boolean(existingEntry?.votingClosed),
        revealAvailable: existing.phase === 'reveal',
        hostId: existing.hostId,
        serverNow: now,
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  // 1) CREATE: initializes room cleanly in lobby state & issues host token
  if (body.action === 'create' && body.room) {
    if (existing) {
      return NextResponse.json(
        { ok: false, error: 'كود الغرفة مستخدم بالفعل، اختار كود تاني.' },
        { status: 409 },
      );
    }
    const hostPlayer = body.room.players.find((p) => p.id === body.room?.hostId);
    if (!hostPlayer || !hostPlayer.id?.trim() || !hostPlayer.name?.trim()) {
      return NextResponse.json(
        { ok: false, error: 'بيانات المضيف مطلوبة لإنشاء الغرفة.' },
        { status: 400 },
      );
    }

    const baseRoom = createInitialRoomState({
      code,
      mode:
        body.room.settings?.mode === 'single_phone'
          ? 'single_phone'
          : body.room.settings?.mode === 'duel'
            ? 'duel'
            : 'online',
      hostPlayer: {
        id: hostPlayer.id.trim(),
        name: hostPlayer.name.trim().slice(0, 24),
        avatar: hostPlayer.avatar,
      },
      now,
    });
    const safeRoom = recordPlayerPresence(
      updateRoomSettings(baseRoom, body.room.settings ?? {}, now),
      baseRoom.hostId,
      now,
    );

    // Issue token BEFORE persisting so production secret misconfiguration fails closed cleanly
    const roomToken = issueRoomSessionToken({
      roomCode: code,
      playerId: safeRoom.hostId,
      isHost: true,
      now,
    });
    await setStoredRoom(
      code,
      {
        room: safeRoom,
        lastTouched: now,
        votingStartedAt: null,
        votingClosed: false,
      },
      now,
    );
    return NextResponse.json({ ok: true, room: safeRoom, roomToken, serverNow: now });
  }

  // 1b) HEARTBEAT: lightweight presence ping (10s interval) in separate rate-limit bucket
  if (body.action === 'heartbeat') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إعادة فتح الغرفة.',
          },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      const isMember = latestEntry.room.players.some(
        (p) => p.id === verified.playerId,
      );
      if (!isMember) {
        return NextResponse.json(
          { ok: false, error: 'ممنوع: اللاعب ده مش مسجل جوه الغرفة.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const hbState =
        typeof body.hiddenDurationMs === 'number' && body.hiddenDurationMs >= 20_000
          ? 'away'
          : 'active';
      const withPresence = recordPlayerPresence(
        latestEntry.room,
        verified.playerId,
        now,
        hbState,
      );
      const { room: withRestored, restored } = restoreSkippedTurnIfEligible(
        withPresence,
        verified.playerId,
        now,
      );
      const { room: updated, skipped, skippedPlayer } = autoSkipAbsentTurnHolder(
        withRestored,
        now,
      );
      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          presence: updated.presence ?? {},
          presenceState: updated.presenceState ?? {},
          presenceAbsentMs: getPresenceAbsentMs(resolveActivePhase(updated)),
          players: withPlayerPresence(updated).players,
          hostId: updated.hostId,
          turnIndex: updated.interrogation?.turnIndex ?? 0,
          skipped,
          ...(restored ? { restored: true } : {}),
          ...(skippedPlayer
            ? { skippedPlayer: { id: skippedPlayer.id, name: skippedPlayer.name } }
            : {}),
          lastAutoSkip: updated.interrogation?.lastAutoSkip ?? null,
          stateRev: {
            updatedAt: updated.updatedAt,
            phase: updated.phase,
            turnIndex: updated.interrogation?.turnIndex ?? 0,
            roundNumber: updated.interrogation?.roundNumber ?? 1,
            usedQuestions:
              updated.interrogation?.questionsUsed ??
              updated.interrogation?.messages.length ??
              0,
            votesCount: updated.voting?.votes.length ?? 0,
            closedAt: updated.voting?.closedAt ?? null,
            lastAutoSkipAt: updated.interrogation?.lastAutoSkip?.at ?? null,
          },
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 1c) TICK: lightweight 5s interrogation auto-skip evaluator callable by any member
  if (body.action === 'tick') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return roomError(403, 'unauthorized', 'لازم يكون معاك توكن لاعب صالح.', requestId);
    }

    return withLockedRoom(code, requestId, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return roomError(404, 'not_found', 'الغرفة غير موجودة أو انتهت صلاحيتها.', requestId);
      }
      const isMember = latestEntry.room.players.some((p) => p.id === verified.playerId);
      if (!isMember) {
        return roomError(403, 'not_member', 'ممنوع: اللاعب ده مش مسجل جوه الغرفة.', requestId);
      }
      const withPresence = recordPlayerPresence(
        latestEntry.room,
        verified.playerId,
        now,
        'active',
      );
      const { room: withRestored, restored } = restoreSkippedTurnIfEligible(
        withPresence,
        verified.playerId,
        now,
      );
      const { room: updated, skipped, skippedPlayer } = autoSkipAbsentTurnHolder(
        withRestored,
        now,
      );
      if (skipped || restored || now - (latestEntry.room.presence?.[verified.playerId] ?? 0) >= 4_000) {
        await setStoredRoom(
          code,
          {
            ...latestEntry,
            room: updated,
            lastTouched: now,
          },
          now,
        );
      }
      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          skipped,
          ...(restored ? { restored: true } : {}),
          ...(skippedPlayer
            ? { skippedPlayer: { id: skippedPlayer.id, name: skippedPlayer.name } }
            : {}),
          turnState: resolveTurnState(updated, now),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 1d) AWAY: fast beacon from pagehide/beforeunload marking player away immediately
  if (body.action === 'away') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return roomError(403, 'unauthorized', 'لازم يكون معاك توكن لاعب صالح.', requestId);
    }

    return withLockedRoom(code, requestId, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return roomError(404, 'not_found', 'الغرفة غير موجودة أو انتهت صلاحيتها.', requestId);
      }
      const withAway = recordPlayerPresence(
        latestEntry.room,
        verified.playerId,
        now,
        'away',
      );
      const { room: updated, skipped, skippedPlayer } = autoSkipAbsentTurnHolder(
        withAway,
        now,
      );
      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
        },
        now,
      );
      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          skipped,
          ...(skippedPlayer
            ? { skippedPlayer: { id: skippedPlayer.id, name: skippedPlayer.name } }
            : {}),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 2) JOIN: validates room existence (brute-force rate-limited) & prevents host escalation
  if (body.action === 'join' && body.player) {
    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      const latestExisting = latestEntry?.room ?? null;
      if (!latestExisting) {
        const throttled = consumeBadCodeAttempt(ip, now);
        if (throttled) return throttled;
        return NextResponse.json(
          {
            ok: false,
            error:
              'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إعادة فتح الغرفة.',
          },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      const cleanPlayerId = body.player?.id?.trim() ?? '';
      const cleanPlayerName = body.player?.name?.trim() ?? '';
      if (!cleanPlayerId || !cleanPlayerName || cleanPlayerName.length < 2) {
        return NextResponse.json(
          { ok: false, error: 'اسم اللاعب ومعرّفه مطلوبين للدخول.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      // Enforce maximum 2 players in duel, 12 players in standard rooms
      const alreadyInRoom = latestExisting.players.some(
        (p) => p.id === cleanPlayerId,
      );
      if (
        !alreadyInRoom &&
        latestExisting.settings.mode === 'duel' &&
        latestExisting.players.length >= 2
      ) {
        return NextResponse.json(
          {
            ok: false,
            error: 'تحدي 1vs1 بيتسع للاعبين اتنين فقط.',
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }
      if (!alreadyInRoom && latestExisting.players.length >= MAX_ROOM_PLAYERS) {
        return NextResponse.json(
          {
            ok: false,
            error: `الغرفة مكتملة (الحد الأقصى ${MAX_ROOM_PLAYERS} لاعباً).`,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      // Prevent joining under the hostId unless presenting a valid signed room token for that exact playerId
      // (Supports legitimate host promotion when old host leaves and new hostId refreshes their guest token to isHost: true)
      const isClaimingHost = cleanPlayerId === latestExisting.hostId;
      if (isClaimingHost) {
        const hostCheck = verifyRoomSessionToken(presentedToken, code, now);
        if (!hostCheck || hostCheck.playerId !== latestExisting.hostId) {
          return NextResponse.json(
            {
              ok: false,
              code: 'host_token_required',
              error: 'غير مسموح بانتحال هوية المضيف.',
            },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
      }

      const updated = scrubRoomActiveCaseIfNeeded(
        reconcileInterrogationRoster(
          recordPlayerPresence(
            upsertPlayerInRoom(
              latestExisting,
              {
                id: cleanPlayerId,
                name: cleanPlayerName,
                avatar: sanitizeAvatarConfig(body.player?.avatar),
                expression: isClaimingHost ? body.player?.expression : 'neutral',
                isReady: isClaimingHost ? true : undefined,
              },
              now,
            ),
            cleanPlayerId,
            now,
          ),
          now,
        ).room,
        latestEntry?.votingClosed ?? false,
      );

      await setStoredRoom(
        code,
        {
          room: updated,
          lastTouched: now,
          votingStartedAt: latestEntry?.votingStartedAt ?? null,
          votingClosed: latestEntry?.votingClosed ?? false,
        },
        now,
      );

      const roomToken = issueRoomSessionToken({
        roomCode: code,
        playerId: cleanPlayerId,
        isHost: isClaimingHost,
        now,
      });
      return NextResponse.json(
        { ok: true, room: updated, roomToken, serverNow: now },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 3) SYNC: ALWAYS requires verified host roomToken (403 otherwise!) & enforces server invariants
  if (body.action === 'sync' && body.room) {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'ممنوع: المزامنة محتاجة توكن مضيف صالح.' },
        { status: 403 },
      );
    }

    if (existing && verified.playerId !== existing.hostId) {
      return NextResponse.json(
        { ok: false, error: 'ممنوع: توكن المضيف لا يطابق صاحب الغرفة.' },
        { status: 403 },
      );
    }

    if (!existing && body.room.hostId !== verified.playerId) {
      return NextResponse.json(
        { ok: false, error: 'ممنوع: غير مسموح بتغيير هوية المضيف.' },
        { status: 403 },
      );
    }

    let allowRevealSolution = Boolean(existingEntry?.votingClosed);
    if (body.room.phase === 'reveal' && !allowRevealSolution) {
      const revealAuthorized = verifyRevealAuthorizationToken({
        revealToken: body.room.revealToken,
        roomCode: code,
        caseId: body.room.activeCase?.id ?? '',
        now,
      });
      if (!revealAuthorized) {
        return NextResponse.json(
          {
            ok: false,
            error: 'غير مسموح بالانتقال لمرحلة الكشف قبل إغلاق التصويت من السيرفر.',
          },
          { status: 403 },
        );
      }
      allowRevealSolution = true;
    }

    const incoming = scrubRoomActiveCaseIfNeeded(body.room, allowRevealSolution);

    return withRoomLock(code, async () => {
      const freshEntry = await getStoredRoom(code, now);
      const freshExisting = freshEntry?.room ?? null;

      if (freshExisting) {
        const mergedFormerJoinedAt: Record<string, number> = {
          ...(incoming.formerPlayerJoinedAt ?? {}),
          ...(freshExisting.formerPlayerJoinedAt ?? {}),
        };

        // Merge existing players stably ordered by joinedAt (never blindly pushing missing players to end)
        const playersById = new Map<string, Player>();
        for (const p of incoming.players) {
          const histJoined = mergedFormerJoinedAt[p.id];
          playersById.set(
            p.id,
            typeof histJoined === 'number' && histJoined < (p.joinedAt ?? now)
              ? { ...p, joinedAt: histJoined }
              : p,
          );
        }
        for (const p of freshExisting.players) {
          const inc = playersById.get(p.id);
          if (!inc) {
            playersById.set(p.id, p);
          } else if ((p.joinedAt ?? 0) < (inc.joinedAt ?? 0)) {
            playersById.set(p.id, { ...inc, joinedAt: p.joinedAt });
          }
        }
        const mergedPlayers = Array.from(playersById.values()).sort(
          (a, b) =>
            (a.joinedAt ?? 0) - (b.joinedAt ?? 0) || a.id.localeCompare(b.id),
        );

        const mergedPresence: Record<string, number> = {
          ...(freshExisting.presence ?? {}),
          [verified.playerId]: now,
        };

        // Preserve authoritative server-side hostId and votes if voting is active
        const serverVotes = freshExisting.voting?.votes ?? [];
        const incomingVotes = incoming.voting?.votes ?? [];
        const mergedVotes = [...serverVotes];
        for (const v of incomingVotes) {
          const idx = mergedVotes.findIndex((sv) => sv.playerId === v.playerId);
          if (idx === -1) mergedVotes.push(v);
        }

        const sameCase =
          freshExisting.activeCase?.id &&
          incoming.activeCase?.id &&
          freshExisting.activeCase.id === incoming.activeCase.id;
        const mergedInvestigation =
          sameCase && incoming.phase !== 'lobby'
            ? mergeInvestigationProgress(
                freshExisting.investigation,
                incoming.investigation,
              )
            : incoming.investigation;
        const mergedTheories = mergedInvestigation?.theories ?? [];

        let mergedInterrogation: InterrogationState | null | undefined =
          incoming.interrogation ?? freshExisting.interrogation;
        if (
          sameCase &&
          incoming.phase !== 'lobby' &&
          freshExisting.interrogation &&
          incoming.interrogation
        ) {
          const lockedOrder =
            freshExisting.interrogation.turnOrder &&
            freshExisting.interrogation.turnOrder.length > 0
              ? freshExisting.interrogation.turnOrder
              : incoming.interrogation.turnOrder ?? [];
          const mergedInt = mergeInterrogationProgress(
            freshExisting.interrogation,
            incoming.interrogation,
          );
          mergedInterrogation = mergedInt
            ? { ...mergedInt, turnOrder: lockedOrder }
            : null;
        }

        const incomingUpdatedAt =
          typeof incoming.updatedAt === 'number' &&
          Number.isFinite(incoming.updatedAt)
            ? incoming.updatedAt
            : freshExisting.updatedAt;

        const incomingCaseSeq =
          incoming.activeCase?.generationMeta?.caseGen?.caseSeq ?? 0;
        const existingCaseSeq = freshExisting.caseGenCaseSeq ?? 0;
        const useIncomingCase =
          Boolean(incoming.activeCase) && incomingCaseSeq >= existingCaseSeq;

        const merged: RoomState = {
          ...incoming,
          hostId: freshExisting.hostId,
          settings: {
            ...incoming.settings,
            mode: freshExisting.settings.mode,
          },
          players: mergedPlayers,
          activeCase: useIncomingCase
            ? incoming.activeCase
            : freshExisting.activeCase,
          caseSeal: useIncomingCase
            ? incoming.caseSeal ?? freshExisting.caseSeal
            : freshExisting.caseSeal,
          presence: mergedPresence,
          formerPlayerJoinedAt:
            Object.keys(mergedFormerJoinedAt).length > 0
              ? mergedFormerJoinedAt
              : undefined,
          // Server is the sole source of truth for duel state; ignore any client-supplied duel
          duel: freshExisting.duel ?? null,
          interrogation: mergedInterrogation,
          investigation: incoming.investigation
            ? {
                ...incoming.investigation,
                theories: mergedTheories,
              }
            : freshExisting.investigation ?? null,
          voting:
            incoming.voting || freshExisting.voting
              ? {
                  startedAt:
                    freshEntry?.votingStartedAt ??
                    incoming.voting?.startedAt ??
                    freshExisting.voting?.startedAt ??
                    now,
                  votes: incoming.phase === 'lobby' ? [] : mergedVotes,
                  closedAt:
                    incoming.phase === 'reveal'
                      ? incoming.voting?.closedAt ??
                        freshExisting.voting?.closedAt ??
                        now
                      : incoming.voting?.closedAt ?? null,
                }
              : null,
          updatedAt: Math.max(incomingUpdatedAt, freshExisting.updatedAt),
        };
        const { room: finalMerged } = reconcileInterrogationRoster(
          merged,
          now,
        );

        await setStoredRoom(
          code,
          {
            ...freshEntry,
            room: finalMerged,
            lastTouched: now,
            votingStartedAt:
              incoming.phase === 'lobby'
                ? null
                : freshEntry?.votingStartedAt ??
                  (incoming.phase === 'voting' ? now : null),
            votingClosed:
              incoming.phase === 'reveal'
                ? allowRevealSolution
                : incoming.phase === 'lobby'
                  ? false
                  : freshEntry?.votingClosed ?? false,
          },
          now,
        );
        return NextResponse.json(
          { ok: true, room: finalMerged, serverNow: now },
          { headers: NO_STORE_HEADERS },
        );
      }

      // Re-hydrate warm store only for verified host token (e.g. across serverless hops)
      const hydratedIncoming = recordPlayerPresence(incoming, verified.playerId, now);
      await setStoredRoom(
        code,
        {
          room: hydratedIncoming,
          lastTouched: now,
          votingStartedAt: hydratedIncoming.phase === 'voting' ? now : null,
          votingClosed: allowRevealSolution && hydratedIncoming.phase === 'reveal',
        },
        now,
      );
      return NextResponse.json(
        { ok: true, room: hydratedIncoming, serverNow: now },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 4) KICK PLAYER: host-only action validated by host token
  if (body.action === 'kick_player') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost || !existing || verified.playerId !== existing.hostId) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يطرد لاعب من الغرفة.' },
        { status: 403 },
      );
    }
    const targetId = body.targetPlayerId?.trim();
    if (!targetId || targetId === existing.hostId) {
      return NextResponse.json(
        { ok: false, error: 'معرّف اللاعب غير صحيح أو لا يمكن طرد المضيف.' },
        { status: 400 },
      );
    }
    const updated = recordPlayerPresence(
      reconcileInterrogationRoster(
        removePlayerFromRoom(existing, targetId, now),
        now,
      ).room,
      verified.playerId,
      now,
    );
    await setStoredRoom(
      code,
      {
        room: updated,
        lastTouched: now,
        votingStartedAt: existingEntry?.votingStartedAt ?? null,
        votingClosed: existingEntry?.votingClosed ?? false,
      },
      now,
    );
    return NextResponse.json({
      ok: true,
      serverNow: now,
      room: scrubRoomActiveCaseIfNeeded(updated, existingEntry?.votingClosed ?? false),
    });
  }

  // 5) UPDATE SETTINGS / ADVANCE PHASE: host-only actions; never jumps directly to 'reveal'
  if (body.action === 'update_settings') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost || !existing || verified.playerId !== existing.hostId) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يعدل إعدادات الغرفة.' },
        { status: 403 },
      );
    }
    if (body.settings?.mode && body.settings.mode !== existing.settings.mode) {
      return NextResponse.json(
        {
          ok: false,
          code: 'mode_locked',
          error: 'لا يمكن تغيير وضع الغرفة بعد إنشائها.',
        },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const updated = recordPlayerPresence(
      updateRoomSettings(existing, body.settings ?? {}, now),
      verified.playerId,
      now,
    );
    await setStoredRoom(
      code,
      {
        room: updated,
        lastTouched: now,
        votingStartedAt: existingEntry?.votingStartedAt ?? null,
        votingClosed: existingEntry?.votingClosed ?? false,
      },
      now,
    );
    return NextResponse.json({ ok: true, room: updated, serverNow: now });
  }

  if (body.action === 'advance_phase') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost || !existing || verified.playerId !== existing.hostId) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يتحكم في مراحل اللعبة.' },
        { status: 403 },
      );
    }
    if (!body.phase || !CLIENT_MUTABLE_PHASES.has(body.phase)) {
      return NextResponse.json(
        {
          ok: false,
          code: 'phase_not_allowed',
          error: 'المرحلة المطلوبة غير مسموح الانتقال لها مباشرة.',
        },
        { status: 403 },
      );
    }
    const nextActiveCase = existing.activeCase ?? body.room?.activeCase;
    const nextCaseSeal = existing.caseSeal ?? body.caseSeal ?? body.room?.caseSeal ?? null;
    const nextInterrogation =
      body.room?.interrogation ?? existing.interrogation;
    const nextInvestigation =
      body.room?.investigation ?? existing.investigation;
    const baseAdvanced: RoomState = scrubRoomActiveCaseIfNeeded(
      reconcileInterrogationRoster(
        recordPlayerPresence(
          {
            ...existing,
            phase: body.phase,
            phaseStartedAt: now,
            ...(nextActiveCase ? { activeCase: nextActiveCase } : {}),
            ...(nextCaseSeal ? { caseSeal: nextCaseSeal } : {}),
            ...(nextInterrogation ? { interrogation: nextInterrogation } : {}),
            ...(nextInvestigation ? { investigation: nextInvestigation } : {}),
            updatedAt: now,
          },
          verified.playerId,
          now,
        ),
        now,
      ).room,
      false,
    );
    const updated: RoomState =
      body.phase === 'interrogation'
        ? seedInterrogationPhasePresence(baseAdvanced, now)
        : baseAdvanced;
    await setStoredRoom(
      code,
      {
        room: updated,
        lastTouched: now,
        votingStartedAt: body.phase === 'lobby' ? null : existingEntry?.votingStartedAt ?? null,
        votingClosed: body.phase === 'lobby' ? false : existingEntry?.votingClosed ?? false,
      },
      now,
    );
    return NextResponse.json({
      ok: true,
      room: updated,
      serverNow: now,
    });
    return NextResponse.json({
      ok: true,
      room: scrubRoomActiveCaseIfNeeded(updated, false),
    });
  }

  // 5b) APPEND THEORY: concurrent-safe append-only discussion theory record with unique id + timestamp
  if (body.action === 'append_theory' && body.theory) {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح لإضافة نظرية.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    const cleanTheoryText = body.theory.theoryText?.trim().slice(0, 400);
    if (!cleanTheoryText || cleanTheoryText.length < 5) {
      return NextResponse.json(
        { ok: false, error: 'اكتب النظرية (5 حروف على الأقل).' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إعادة فتح الغرفة.',
          },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      const latestRoom = latestEntry.room;
      const canActForSinglePhone =
        latestRoom.settings.mode === 'single_phone' && verified.isHost;
      const requestedAuthorId = body.theory?.playerId?.trim() || verified.playerId;

      if (requestedAuthorId !== verified.playerId && !canActForSinglePhone) {
        return NextResponse.json(
          { ok: false, error: 'ممنوع إرسال نظرية باسم لاعب تاني.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const authorPlayer = latestRoom.players.find(
        (p) => p.id === requestedAuthorId,
      );
      if (!authorPlayer) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب مش موجود في الغرفة.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const theoryPayload: Omit<PlayerTheory, 'id' | 'timestamp' | 'updatedAt'> & {
        id?: string;
        timestamp?: number;
      } = {
        id: body.theory?.id?.trim() || crypto.randomUUID(),
        playerId: authorPlayer.id,
        playerName: authorPlayer.name,
        playerAvatar: authorPlayer.avatar,
        suspectedId: body.theory?.suspectedId,
        suspectedName: body.theory?.suspectedName,
        theoryText: cleanTheoryText,
        timestamp:
          typeof body.theory?.timestamp === 'number' &&
          Number.isFinite(body.theory.timestamp)
            ? body.theory.timestamp
            : now,
      };

      const updated = recordPlayerPresence(
        appendPlayerTheory(latestRoom, theoryPayload, now),
        verified.playerId,
        now,
      );
      await setStoredRoom(
        code,
        {
          room: updated,
          lastTouched: now,
          votingStartedAt: latestEntry.votingStartedAt,
          votingClosed: latestEntry.votingClosed,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          theory:
            updated.investigation?.theories.find(
              (t) => t.id === theoryPayload.id,
            ) ?? null,
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 5c) RECORD INTERROGATION EXCHANGE: verifies player token, expectedTurnIndex & current turn ownership inside withRoomLock
  if (body.action === 'record_exchange' && body.exchange) {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح لتسجيل السؤال.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    const cleanQuestion = body.exchange.question?.trim();
    const cleanAnswer = body.exchange.answer?.trim();
    const suspectId = body.exchange.suspectId?.trim();
    const suspectName = body.exchange.suspectName?.trim() || 'مشتبه فيه';
    if (!cleanQuestion || !cleanAnswer || !suspectId) {
      return NextResponse.json(
        { ok: false, error: 'بيانات السؤال أو الرد ناقصة.' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إعادة فتح الغرفة.',
          },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      const withPresence = recordPlayerPresence(
        latestEntry.room,
        verified.playerId,
        now,
      );
      const { room: roomWithPresence } = restoreSkippedTurnIfEligible(
        withPresence,
        verified.playerId,
        now,
      );
      if (
        resolveActivePhase(roomWithPresence) !== 'interrogation' &&
        roomWithPresence.phase !== 'case_briefing'
      ) {
        return roomError(
          400,
          'phase_inactive',
          'مرحلة الاستجواب غير نشطة حالياً في الغرفة.',
          requestId,
        );
      }

      const budgetStatus = getInterrogationBudgetStatus(roomWithPresence);
      if (!budgetStatus.canAskMore) {
        return NextResponse.json(
          {
            ok: false,
            error: 'ميزانية أسئلة الاستجواب خلصت — انزلوا لغرفة النقاش أو اطلبوا تمديد من المضيف.',
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      const serverTurnIndex = roomWithPresence.interrogation?.turnIndex ?? 0;
      const serverQuestionsUsed =
        roomWithPresence.interrogation?.questionsUsed ??
        roomWithPresence.interrogation?.messages.length ??
        0;
      const isSinglePhoneHost =
        roomWithPresence.settings.mode === 'single_phone' && verified.isHost;

      if (
        typeof body.expectedQuestionsUsed === 'number' &&
        Number.isFinite(body.expectedQuestionsUsed) &&
        body.expectedQuestionsUsed !== serverQuestionsUsed
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: 'stale_room',
            error: 'الغرفة غير متزامنة.',
            room: scrubRoomActiveCaseIfNeeded(
              roomWithPresence,
              latestEntry.votingClosed,
            ),
            serverNow: now,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      if (
        isSinglePhoneHost &&
        typeof body.expectedTurnIndex === 'number' &&
        Number.isFinite(body.expectedTurnIndex) &&
        body.expectedTurnIndex !== serverTurnIndex
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: 'stale_room',
            error: 'الغرفة غير متزامنة.',
            room: scrubRoomActiveCaseIfNeeded(
              roomWithPresence,
              latestEntry.votingClosed,
            ),
            serverNow: now,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      if (!isSinglePhoneHost) {
        const requestedPlayerId = body.exchange?.playerId?.trim();
        if (requestedPlayerId && requestedPlayerId !== verified.playerId) {
          return NextResponse.json(
            { ok: false, error: 'ممنوع تسجيل سؤال باسم لاعب تاني.' },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }

        if (
          typeof body.expectedTurnIndex === 'number' &&
          Number.isFinite(body.expectedTurnIndex) &&
          body.expectedTurnIndex !== serverTurnIndex
        ) {
          await setStoredRoom(
            code,
            {
              ...latestEntry,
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
              room: scrubRoomActiveCaseIfNeeded(
                roomWithPresence,
                latestEntry.votingClosed,
              ),
              serverNow: now,
            },
            { status: 409, headers: NO_STORE_HEADERS },
          );
        }
      }

      const turnPlayer = getCurrentTurnPlayer(roomWithPresence, now);
      if (!turnPlayer) {
        return NextResponse.json(
          { ok: false, error: 'لا يوجد محققون في الغرفة.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      if (!isSinglePhoneHost && turnPlayer.id !== verified.playerId) {
        await setStoredRoom(
          code,
          {
            ...latestEntry,
            room: roomWithPresence,
            lastTouched: now,
          },
          now,
        );
        return NextResponse.json(
          {
            ok: false,
            error: `مش دورك دلوقتي — الدور الحالي عند ${turnPlayer.name}.`,
            room: scrubRoomActiveCaseIfNeeded(
              roomWithPresence,
              latestEntry.votingClosed,
            ),
            serverNow: now,
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const validExpr = (
        ['neutral', 'nervous', 'confident', 'shocked'] as const
      ).includes(body.exchange?.suspectExpression as AvatarExpression)
        ? (body.exchange?.suspectExpression as AvatarExpression)
        : 'neutral';
      const validMode = toPublicReplyMode(body.exchange?.mode);

      let baseForRecord: RoomState =
        roomWithPresence.phase === 'interrogation'
          ? roomWithPresence
          : { ...roomWithPresence, phase: 'interrogation' };

      if (!isSinglePhoneHost) {
        const rawSlot = getRawTurnSlotPlayer(baseForRecord);
        if (rawSlot && rawSlot.id !== turnPlayer.id) {
          baseForRecord = alignTurnIndexToPlayer(
            baseForRecord,
            turnPlayer.id,
            now,
          );
        }
      }

      const updated = recordInterrogationExchange(
        baseForRecord,
        {
          playerId: turnPlayer.id,
          playerName: turnPlayer.name,
          playerAvatar: turnPlayer.avatar,
          suspectId,
          suspectName,
          question: cleanQuestion,
          answer: cleanAnswer,
          suspectExpression: validExpr,
          mode: validMode,
          ...(body.exchange?.contradictionId?.trim()
            ? { contradictionId: body.exchange.contradictionId.trim() }
            : {}),
        },
        now,
      );

      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
          votingStartedAt: latestEntry.votingStartedAt,
          votingClosed: latestEntry.votingClosed,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          stateRev: buildRoomStateRev(updated),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 5e) EXTEND INTERROGATION: host-only action granting +2 turns for -2 room points
  if (String(body.action) === 'extend_interrogation') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يمدد أسئلة الاستجواب.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          { ok: false, error: 'الغرفة غير موجودة أو انتهت صلاحيتها.' },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      if (verified.playerId !== latestEntry.room.hostId) {
        return NextResponse.json(
          { ok: false, error: 'المضيف فقط يقدر يمدد أسئلة الاستجواب.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const srvTurn = latestEntry.room.interrogation?.turnIndex ?? 0;
      const srvUsed =
        latestEntry.room.interrogation?.questionsUsed ??
        latestEntry.room.interrogation?.messages.length ??
        0;
      if (
        (typeof body.expectedTurnIndex === 'number' &&
          Number.isFinite(body.expectedTurnIndex) &&
          body.expectedTurnIndex !== srvTurn) ||
        (typeof body.expectedQuestionsUsed === 'number' &&
          Number.isFinite(body.expectedQuestionsUsed) &&
          body.expectedQuestionsUsed !== srvUsed)
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: 'stale_room',
            error: 'الغرفة غير متزامنة.',
            room: scrubRoomActiveCaseIfNeeded(
              latestEntry.room,
              latestEntry.votingClosed,
            ),
            serverNow: now,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      const updated = recordPlayerPresence(
        extendInterrogationBudget(latestEntry.room, 2, 2, now),
        verified.playerId,
        now,
      );
      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          stateRev: buildRoomStateRev(updated),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 5d) SKIP TURN: host anytime, OR any connected player when current turn holder is absent > PRESENCE_ABSENT_MS
  if (body.action === 'skip_turn') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح لتخطي الدور.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إعادة فتح الغرفة.',
          },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }

      const isMember = latestEntry.room.players.some(
        (p) => p.id === verified.playerId,
      );
      if (!isMember) {
        return NextResponse.json(
          { ok: false, error: 'ممنوع: اللاعب ده مش مسجل جوه الغرفة.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const roomWithPresence = recordPlayerPresence(
        latestEntry.room,
        verified.playerId,
        now,
      );
      const holder =
        getRawTurnSlotPlayer(roomWithPresence) ??
        getCurrentTurnPlayer(roomWithPresence, now);
      if (!holder) {
        return roomError(409, 'conflict', 'مفيش صاحب دور حالي.', requestId);
      }

      const isSelf = holder.id === verified.playerId;
      const absentThresholdMs = getPresenceAbsentMs('interrogation');
      if (
        roomWithPresence.settings.mode !== 'single_phone' &&
        !isSelf &&
        !isPlayerAbsent(roomWithPresence, holder.id, now)
      ) {
        await setStoredRoom(
          code,
          {
            ...latestEntry,
            room: roomWithPresence,
            lastTouched: now,
          },
          now,
        );
        const lastSeenAt = roomWithPresence.presence?.[holder.id] ?? null;
        return NextResponse.json(
          {
            ok: false,
            code: 'holder_present',
            error: `${holder.name} موجود دلوقتي — التخطي مسموح بس لو غاب ${Math.round(absentThresholdMs / 1000)} ثانية.`,
            holderPresence: {
              playerId: holder.id,
              lastSeenAt,
              ageMs: lastSeenAt === null ? null : now - lastSeenAt,
              absentAfterMs: absentThresholdMs,
            },
            serverNow: now,
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const prevHolder = holder;
      const skippedRoom = skipInterrogationTurn(roomWithPresence, now);
      const updated: RoomState =
        prevHolder &&
        skippedRoom.interrogation &&
        skippedRoom.interrogation.turnIndex !== roomWithPresence.interrogation?.turnIndex
          ? {
              ...skippedRoom,
              interrogation: {
                ...skippedRoom.interrogation,
                lastAutoSkip: {
                  playerId: prevHolder.id,
                  playerName: prevHolder.name,
                  at: now,
                  turnIndex: skippedRoom.interrogation.turnIndex,
                  reason: 'manual',
                },
              },
            }
          : skippedRoom;
      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
          votingStartedAt: latestEntry.votingStartedAt,
          votingClosed: latestEntry.votingClosed,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          stateRev: buildRoomStateRev(updated),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 5e) EXTEND INTERROGATION: host-only action granting +2 turns for -2 room points
  if (String(body.action) === 'extend_interrogation') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يمدد أسئلة الاستجواب.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          { ok: false, error: 'الغرفة غير موجودة أو انتهت صلاحيتها.' },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      if (verified.playerId !== latestEntry.room.hostId) {
        return NextResponse.json(
          { ok: false, error: 'المضيف فقط يقدر يمدد أسئلة الاستجواب.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const srvTurn = latestEntry.room.interrogation?.turnIndex ?? 0;
      const srvUsed =
        latestEntry.room.interrogation?.questionsUsed ??
        latestEntry.room.interrogation?.messages.length ??
        0;
      if (
        (typeof body.expectedTurnIndex === 'number' &&
          Number.isFinite(body.expectedTurnIndex) &&
          body.expectedTurnIndex !== srvTurn) ||
        (typeof body.expectedQuestionsUsed === 'number' &&
          Number.isFinite(body.expectedQuestionsUsed) &&
          body.expectedQuestionsUsed !== srvUsed)
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: 'stale_room',
            error: 'الغرفة غير متزامنة.',
            room: scrubRoomActiveCaseIfNeeded(
              latestEntry.room,
              latestEntry.votingClosed,
            ),
            serverNow: now,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      const updated = recordPlayerPresence(
        extendInterrogationBudget(latestEntry.room, 2, 2, now),
        verified.playerId,
        now,
      );
      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          stateRev: buildRoomStateRev(updated),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 5f) FORENSIC REQUEST: verifies player token, turn ownership, cap, budget, and unseals static resultAr
  if (String(body.action) === 'forensic_request') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return roomError(
        403,
        'unauthorized',
        'لازم يكون معاك توكن لاعب صالح لطلب فحص الطب الشرعي.',
        requestId,
      );
    }

    const testId = body.testId?.trim();
    if (!testId) {
      return roomError(400, 'bad_request', 'معرّف الفحص الشرعي مطلوب.', requestId);
    }

    return withLockedRoom(code, requestId, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return roomError(
          404,
          'not_found',
          'الغرفة غير موجودة أو انتهت صلاحيتها.',
          requestId,
        );
      }

      const roomWithPresence = recordPlayerPresence(
        latestEntry.room,
        verified.playerId,
        now,
      );
      if (resolveActivePhase(roomWithPresence) !== 'interrogation') {
        return roomError(
          400,
          'phase_inactive',
          'طلبات الطب الشرعي متاحة أثناء مرحلة الاستجواب فقط.',
          requestId,
        );
      }

      const isSinglePhoneHost =
        roomWithPresence.settings.mode === 'single_phone' && verified.isHost;

      let workingRoom = roomWithPresence;
      if (
        isSinglePhoneHost &&
        body.clientRoom &&
        body.clientRoom.code === code &&
        body.clientRoom.phase !== 'lobby' &&
        body.clientRoom.activeCase?.id &&
        body.clientRoom.activeCase.id === roomWithPresence.activeCase?.id
      ) {
        const mergedInt = mergeInterrogationProgress(
          body.clientRoom.interrogation,
          roomWithPresence.interrogation,
        );
        const lockedOrder =
          roomWithPresence.interrogation?.turnOrder?.length
            ? roomWithPresence.interrogation.turnOrder
            : mergedInt?.turnOrder ?? [];
        const mergedInv = mergeInvestigationProgress(
          body.clientRoom.investigation,
          roomWithPresence.investigation,
        );
        workingRoom = {
          ...roomWithPresence,
          interrogation: mergedInt
            ? { ...mergedInt, turnOrder: lockedOrder }
            : null,
          ...(mergedInv ? { investigation: mergedInv } : {}),
        };
      }

      const srvTurn = workingRoom.interrogation?.turnIndex ?? 0;
      const srvUsed =
        workingRoom.interrogation?.questionsUsed ??
        workingRoom.interrogation?.messages.length ??
        0;
      if (
        (typeof body.expectedTurnIndex === 'number' &&
          Number.isFinite(body.expectedTurnIndex) &&
          body.expectedTurnIndex !== srvTurn) ||
        (typeof body.expectedQuestionsUsed === 'number' &&
          Number.isFinite(body.expectedQuestionsUsed) &&
          body.expectedQuestionsUsed !== srvUsed)
      ) {
        console.info('[EBI forensic_request]', {
          status: 409,
          code: 'stale_room',
          requestId,
          expectedTurnIndex: body.expectedTurnIndex,
          srvTurn,
          expectedQuestionsUsed: body.expectedQuestionsUsed,
          srvUsed,
        });
        return NextResponse.json(
          {
            ok: false,
            code: 'stale_room',
            srvTurn,
            srvUsed,
            stateRev: buildRoomStateRev(workingRoom),
            error: 'الغرفة غير متزامنة، جاري إعادة المزامنة.',
            messageAr: 'الغرفة غير متزامنة، جاري إعادة المزامنة.',
            room: scrubRoomActiveCaseIfNeeded(
              workingRoom,
              latestEntry.votingClosed,
            ),
            serverNow: now,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      const turnPlayer = getCurrentTurnPlayer(workingRoom, now);
      if (!turnPlayer) {
        return roomError(
          400,
          'bad_request',
          'لا يوجد محققون في الغرفة.',
          requestId,
        );
      }
      if (!isSinglePhoneHost && turnPlayer.id !== verified.playerId) {
        return roomError(
          403,
          'turn_mismatch',
          `مش دورك دلوقتي — الدور الحالي عند ${turnPlayer.name}.`,
          requestId,
        );
      }

      const existingRequests = workingRoom.interrogation?.forensicRequests ?? [];
      const existingSameTest = existingRequests.find((r) => r.testId === testId);
      if (existingSameTest) {
        const sameRequester =
          existingSameTest.requestedByPlayerId === turnPlayer.id ||
          existingSameTest.requestedByPlayerId === verified.playerId;
        if (sameRequester) {
        return NextResponse.json(
          {
            ok: true,
            idempotent: true,
            serverNow: now,
            room: scrubRoomActiveCaseIfNeeded(
              workingRoom,
              latestEntry.votingClosed,
            ),
          },
          { headers: NO_STORE_HEADERS },
        );
        }
        return roomError(409, 'cap_reached', 'الفحص ده اتطلب قبل كده.', requestId);
      }

      const maxCap = getMaxForensicRequests(
        workingRoom.activeCase?.suspects.length ??
          workingRoom.settings.suspectCount,
      );
      if (existingRequests.length >= maxCap) {
        return roomError(
          409,
          'cap_reached',
          `وصلتم للحد الأقصى من فحوصات المعمل (${maxCap}).`,
          requestId,
        );
      }

      const fullCase = unsealCaseForServer({
        caseSeal: workingRoom.caseSeal ?? body.caseSeal,
        roomCode: code,
        caseId: workingRoom.activeCase?.id ?? body.caseId,
        now,
      });
      const testObj = fullCase?.forensic?.tests.find((t) => t.id === testId);
      if (!fullCase || !testObj) {
        return roomError(
          404,
          'not_found',
          'الفحص المطلوب غير موجود في ملف القضية.',
          requestId,
        );
      }

      const cost = Math.max(1, testObj.questionCost || 2);
      const budgetStatus = getInterrogationBudgetStatus(workingRoom);
      if (budgetStatus.remaining < cost) {
        return roomError(
          409,
          'budget_exhausted',
          `رصيد الأسئلة المتبقي (${budgetStatus.remaining}) غير كافٍ لتكلفة الفحص (${cost}).`,
          requestId,
        );
      }

      let safeResultAr = testObj.resultAr;
      const forensicReport = validateCaseForensic(fullCase, {
        requireForensic: true,
      });
      if (!forensicReport.valid) {
        const offline = buildOfflineForensic(fullCase);
        const testIdx = fullCase.forensic?.tests.findIndex(
          (t) => t.id === testObj.id,
        ) ?? 0;
        safeResultAr =
          offline.tests[testIdx]?.resultAr ??
          offline.tests[0]?.resultAr ??
          'النتائج المعملية غير حاسمة وتستدعي مطابقة أقوال المشتبهين.';
      }

      const updated = recordForensicRequestInRoom(
        workingRoom,
        {
          testId: testObj.id,
          requestedByPlayerId: turnPlayer.id,
          requestedByName: turnPlayer.name,
          resultAr: safeResultAr,
          questionCost: cost,
        },
        now,
      );

      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updated,
          lastTouched: now,
        },
        now,
      );

      console.info('[EBI forensic_request]', {
        status: 200,
        code: 'ok',
        requestId,
        expectedTurnIndex: body.expectedTurnIndex,
        srvTurn,
        expectedQuestionsUsed: body.expectedQuestionsUsed,
        srvUsed,
      });

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          stateRev: buildRoomStateRev(updated),
          room: scrubRoomActiveCaseIfNeeded(updated, latestEntry.votingClosed),
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 5g) DUEL ACTIONS: duel_start, duel_view, duel_accuse, duel_forfeit
  if (String(body.action) === 'duel_start') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يبدأ تحدي 1vs1.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      if (!latestEntry) {
        return NextResponse.json(
          { ok: false, error: 'الغرفة غير موجودة أو انتهت صلاحيتها.' },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      if (latestEntry.room.settings.mode !== 'duel') {
        return NextResponse.json(
          {
            ok: false,
            code: 'mode_not_duel',
            error: 'الغرفة دي مش في وضع التحدي الثنائي 1vs1.',
          },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      if (latestEntry.room.players.length !== 2) {
        return NextResponse.json(
          { ok: false, error: 'وضع التحدي الثنائي يتطلب لاعبين اتنين بالضبط.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      if (!latestEntry.room.activeCase || !latestEntry.room.caseSeal) {
        return NextResponse.json(
          { ok: false, error: 'لازم تجهز القضية الأول قبل بدء التحدي.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      const playerIds: [string, string] = [
        latestEntry.room.players[0].id,
        latestEntry.room.players[1].id,
      ];
      const { duel, duelPrivate } = createInitialDuelState(playerIds, now);
      const updatedRoom = scrubRoomActiveCaseIfNeeded(
        recordPlayerPresence(
          {
            ...latestEntry.room,
            phase: 'duel',
            duel,
            updatedAt: now,
          },
          verified.playerId,
          now,
        ),
        false,
      );

      await setStoredRoom(
        code,
        {
          ...latestEntry,
          room: updatedRoom,
          duelPrivate,
          lastTouched: now,
          votingClosed: false,
        },
        now,
      );

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          room: updatedRoom,
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  if (String(body.action) === 'duel_view') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const rawEntry = await getStoredRoom(code, now);
      if (!rawEntry || !rawEntry.room.duel) {
        return NextResponse.json(
          { ok: false, error: 'تحدي 1vs1 غير نشط في الغرفة.' },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      const ensured = ensureDuelPrivateState(rawEntry, now);
      const evaluated = evaluateDuelTimeoutLazily(ensured.entry, now);
      const priv = evaluated.duelPrivate?.players[verified.playerId];
      if (!priv) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب ده مش مشارك في التحدي.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      priv.lastSeenAt = now;
      const publicDuel = toPublicDuel(evaluated.room.duel!, now);
      evaluated.room = {
        ...evaluated.room,
        duel: publicDuel,
      };

      const fullCase = unsealCaseForServer({
        caseSeal: evaluated.room.caseSeal,
        roomCode: code,
        caseId: evaluated.room.activeCase?.id,
        now,
      });

      const unlockedRound =
        publicDuel.status === 'finished'
          ? 3
          : computeDuelUnlockedClueRound(publicDuel.startsAt, now);

      const unlockedClues = (fullCase?.clues ?? evaluated.room.activeCase?.clues ?? [])
        .filter((c) => c.round <= unlockedRound)
        .map((c) => ({
          id: c.id,
          round: c.round,
          title: c.title,
          description: c.description,
        }));

      let revealToken = evaluated.room.revealToken ?? null;
      if (publicDuel.status === 'finished' && !revealToken && evaluated.room.activeCase?.id) {
        revealToken = issueRevealAuthorizationToken({
          roomCode: code,
          caseId: evaluated.room.activeCase.id,
          votesCount: 1,
          eligibleVotersCount: 2,
          now,
        });
        evaluated.room.revealToken = revealToken;
        evaluated.votingClosed = true;
      }

      await setStoredRoom(code, evaluated, now);

      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          duel: publicDuel,
          unlockedClueRound: unlockedRound,
          unlockedClues,
          transcript: priv.transcript,
          questionsRemaining: Math.max(0, DUEL_QUESTION_BUDGET - priv.questionsUsed),
          questionsUsed: priv.questionsUsed,
          questionBudget: DUEL_QUESTION_BUDGET,
          wrongAccusations: priv.wrongAccusations,
          maxWrongAccusations: DUEL_MAX_WRONG,
          accusationCooldownUntil: priv.accusationCooldownUntil,
          eliminated: priv.eliminated,
          forensicRequests: priv.forensicRequests,
          revealToken,
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  if (String(body.action) === 'duel_accuse') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    const suspectId = body.suspectId?.trim();
    if (!suspectId) {
      return NextResponse.json(
        { ok: false, error: 'اختار مشتبه فيه للاتهام.' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const rawEntry = await getStoredRoom(code, now);
      if (!rawEntry || !rawEntry.room.duel) {
        return NextResponse.json(
          { ok: false, error: 'تحدي 1vs1 غير نشط.' },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      const ensured = ensureDuelPrivateState(rawEntry, now);
      const evaluated = evaluateDuelTimeoutLazily(ensured.entry, now);
      if (evaluated.room.duel!.status === 'finished') {
        await setStoredRoom(code, evaluated, now);
        return NextResponse.json(
          {
            ok: false,
            error: 'الخصم سبقك أو الوقت خلص.',
            duel: toPublicDuel(evaluated.room.duel!, now),
            serverNow: now,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      if (resolveDuelStatus(evaluated.room.duel!, now) !== 'running') {
        return NextResponse.json(
          { ok: false, error: 'التحدي لسه في العدّ التنازلي.' },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      const priv = evaluated.duelPrivate!.players[verified.playerId];
      if (!priv) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب مش مشارك في التحدي.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      if (priv.eliminated) {
        return NextResponse.json(
          { ok: false, error: 'استنفدت محاولات الاتهام المتاحة ليك.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      if (now < priv.accusationCooldownUntil) {
        const waitSec = Math.ceil((priv.accusationCooldownUntil - now) / 1000);
        return NextResponse.json(
          { ok: false, error: `استنّى ${waitSec} ثانية قبل الاتهام التاني.` },
          { status: 429, headers: NO_STORE_HEADERS },
        );
      }

      const fullCase = unsealCaseForServer({
        caseSeal: evaluated.room.caseSeal,
        roomCode: code,
        caseId: evaluated.room.activeCase?.id,
        now,
      });
      if (!fullCase) {
        return NextResponse.json(
          { ok: false, error: 'ملف القضية غير متاح.' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      priv.lastSeenAt = now;
      const isCorrect = fullCase.solution.culpritId === suspectId;

      if (isCorrect) {
        priv.solvedAtMs = Math.max(0, now - evaluated.room.duel!.startsAt);
        const { entry: finalized } = finalizeDuel(
          evaluated,
          'correct_first',
          verified.playerId,
          now,
        );
        if (finalized.room.activeCase?.id) {
          finalized.room.revealToken = issueRevealAuthorizationToken({
            roomCode: code,
            caseId: finalized.room.activeCase.id,
            votesCount: 1,
            eligibleVotersCount: 2,
            now,
          });
          finalized.votingClosed = true;
        }
        await setStoredRoom(code, finalized, now);
        return NextResponse.json(
          {
            ok: true,
            correct: true,
            serverNow: now,
            duel: finalized.room.duel,
            revealToken: finalized.room.revealToken,
          },
          { headers: NO_STORE_HEADERS },
        );
      }

      priv.wrongAccusations += 1;
      if (priv.wrongAccusations >= DUEL_MAX_WRONG) {
        priv.eliminated = true;
      } else {
        priv.accusationCooldownUntil = now + DUEL_WRONG_COOLDOWN_MS;
      }

      const allEliminated = evaluated.room.duel!.playerIds.every(
        (pid) => evaluated.duelPrivate!.players[pid]?.eliminated,
      );
      let finalEntry = evaluated;
      if (allEliminated) {
        finalEntry = finalizeDuel(evaluated, 'both_failed', null, now).entry;
        if (finalEntry.room.activeCase?.id) {
          finalEntry.room.revealToken = issueRevealAuthorizationToken({
            roomCode: code,
            caseId: finalEntry.room.activeCase.id,
            votesCount: 1,
            eligibleVotersCount: 2,
            now,
          });
          finalEntry.votingClosed = true;
        }
      }

      await setStoredRoom(code, finalEntry, now);
      return NextResponse.json(
        {
          ok: true,
          correct: false,
          serverNow: now,
          wrongAccusations: priv.wrongAccusations,
          maxWrongAccusations: DUEL_MAX_WRONG,
          accusationCooldownUntil: priv.accusationCooldownUntil,
          eliminated: priv.eliminated,
          duel: toPublicDuel(finalEntry.room.duel!, now),
          revealToken: finalEntry.room.revealToken ?? null,
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  if (String(body.action) === 'duel_forfeit') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    return withRoomLock(code, async () => {
      const rawEntry = await getStoredRoom(code, now);
      if (!rawEntry || !rawEntry.room.duel) {
        return NextResponse.json(
          { ok: false, error: 'تحدي 1vs1 غير نشط.' },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      const ensured = ensureDuelPrivateState(rawEntry, now);
      const ensuredEntry = ensured.entry;

      const duel = ensuredEntry.room.duel!;
      const otherId = duel.playerIds.find((id) => id !== verified.playerId);
      if (!otherId) {
        return NextResponse.json(
          { ok: false, error: 'الخصم غير موجود.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      // Either the caller is forfeiting themselves, or claiming win because opponent is absent > 120s
      const opponentPriv = ensuredEntry.duelPrivate!.players[otherId];
      const opponentAbsent =
        opponentPriv && now - opponentPriv.lastSeenAt > DUEL_FORFEIT_ABSENT_MS;
      const isSelfForfeit = !opponentAbsent;
      const winnerId = isSelfForfeit ? otherId : verified.playerId;

      const { entry: finalized } = finalizeDuel(ensuredEntry, 'forfeit', winnerId, now);
      if (finalized.room.activeCase?.id) {
        finalized.room.revealToken = issueRevealAuthorizationToken({
          roomCode: code,
          caseId: finalized.room.activeCase.id,
          votesCount: 1,
          eligibleVotersCount: 2,
          now,
        });
        finalized.votingClosed = true;
      }
      await setStoredRoom(code, finalized, now);
      return NextResponse.json(
        {
          ok: true,
          serverNow: now,
          duel: finalized.room.duel,
          revealToken: finalized.room.revealToken ?? null,
        },
        { headers: NO_STORE_HEADERS },
      );
    });
  }

  // 6) START VOTING: host-only action (idempotent if already voting!)
  if (body.action === 'start_voting') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يبدأ مرحلة التصويت.' },
        { status: 403 },
      );
    }
    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      const latestExisting = latestEntry?.room ?? null;
      if (latestExisting) {
        if (verified.playerId !== latestExisting.hostId) {
          return NextResponse.json(
            { ok: false, error: 'المضيف فقط يقدر يبدأ مرحلة التصويت.' },
            { status: 403 },
          );
        }
        // Idempotent: if already in voting phase, never wipe existing votes!
        if (latestExisting.phase === 'voting') {
          return NextResponse.json({
            ok: true,
            startedAt: latestExisting.voting?.startedAt ?? latestEntry?.votingStartedAt ?? now,
            room: scrubRoomActiveCaseIfNeeded(latestExisting, false),
          });
        }
        const hydrated =
          !latestExisting.activeCase && body.room?.activeCase
            ? {
                ...latestExisting,
                activeCase: scrubRoomActiveCaseIfNeeded(body.room, false).activeCase,
                caseSeal: body.room.caseSeal ?? latestExisting.caseSeal,
                investigation: body.room.investigation ?? latestExisting.investigation,
              }
            : latestExisting;
        const nextRoom = startVotingPhase(hydrated, now);
        await setStoredRoom(
          code,
          {
            ...latestEntry!,
            room: nextRoom,
            lastTouched: now,
            votingStartedAt: now,
            votingClosed: false,
          },
          now,
        );
        return NextResponse.json({
          ok: true,
          startedAt: now,
          stateRev: buildRoomStateRev(nextRoom),
          room: scrubRoomActiveCaseIfNeeded(nextRoom, false),
        });
      }
      if (body.room && body.room.hostId === verified.playerId) {
        const scrubbed = scrubRoomActiveCaseIfNeeded(body.room, false);
        const nextRoom = startVotingPhase(scrubbed, now);
        await setStoredRoom(
          code,
          {
            room: nextRoom,
            lastTouched: now,
            votingStartedAt: now,
            votingClosed: false,
          },
          now,
        );
        return NextResponse.json({
          ok: true,
          startedAt: now,
          stateRev: buildRoomStateRev(nextRoom),
          room: scrubRoomActiveCaseIfNeeded(nextRoom, false),
        });
      }
      return NextResponse.json({ ok: true, startedAt: now });
    });
  }

  // 7) CAST VOTE: verifies player token, voting phase, non-blocked voter, valid suspect
  if (body.action === 'cast_vote') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified) {
      return NextResponse.json(
        { ok: false, error: 'لازم يكون معاك توكن لاعب صالح للتصويت.' },
        { status: 403 },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      const latestExisting = latestEntry?.room ?? null;

      const canActForSinglePhone = Boolean(
        latestExisting && latestExisting.settings.mode === 'single_phone' && verified.isHost,
      );

      if (
        body.playerId &&
        body.playerId.trim() !== verified.playerId &&
        !canActForSinglePhone
      ) {
        return NextResponse.json(
          { ok: false, error: 'ممنوع التصويت باسم لاعب تاني.' },
          { status: 403 },
        );
      }

      const voterId =
        canActForSinglePhone && body.playerId
          ? body.playerId.trim()
          : verified.playerId;

      if (latestExisting) {
        if (latestExisting.phase !== 'voting') {
          return NextResponse.json(
            { ok: false, error: 'التصويت مش مفتوح حالياً في الغرفة.' },
            { status: 400 },
          );
        }

        const voterPlayer = latestExisting.players.find((p) => p.id === voterId);
        if (!voterPlayer) {
          return NextResponse.json(
            { ok: false, error: 'اللاعب مش موجود في الغرفة.' },
            { status: 403 },
          );
        }

        const suspect = latestExisting.activeCase?.suspects.find(
          (s) => s.id === body.suspectId,
        );
        if (!suspect) {
          return NextResponse.json(
            { ok: false, error: 'المشتبه فيه المختار مش موجود في القضية.' },
            { status: 400 },
          );
        }

        const blocked = latestExisting.investigation?.blockedVoterIds ?? [];
        if (blocked.includes(voterPlayer.id)) {
          return NextResponse.json(
            { ok: false, error: 'اللاعب ده محروم من التصويت الجولة دي.' },
            { status: 403 },
          );
        }

        const updated = recordPlayerPresence(
          castPlayerVote(
            latestExisting,
            {
              playerId: voterPlayer.id,
              playerName: voterPlayer.name,
              suspectId: suspect.id,
              suspectName: suspect.name,
              reactionMs: body.reactionMs,
            },
            now,
          ),
          verified.playerId,
          now,
        );
        await setStoredRoom(
          code,
          {
            ...latestEntry!,
            room: updated,
            lastTouched: now,
            votingStartedAt: latestEntry?.votingStartedAt ?? now,
            votingClosed: false,
          },
          now,
        );
        return NextResponse.json({
          ok: true,
          stateRev: buildRoomStateRev(updated),
          room: scrubRoomActiveCaseIfNeeded(updated, false),
        });
      }

      // Re-hydrate safely on cold serverless instance ONLY with an authentic sealed case
      const unsealedCase =
        body.caseSeal && body.caseId
          ? unsealCaseForServer({
              caseSeal: body.caseSeal,
              roomCode: code,
              caseId: body.caseId,
            })
          : null;

      if (!unsealedCase) {
        return NextResponse.json(
          { ok: false, error: 'الغرفة غير موجودة أو انتهت الجلسة. جرّب تحديث الصفحة.' },
          { status: 403 },
        );
      }

      const suspect = unsealedCase.suspects.find((s) => s.id === body.suspectId);
      if (!suspect) {
        return NextResponse.json(
          { ok: false, error: 'المشتبه فيه المختار مش موجود في القضية.' },
          { status: 400 },
        );
      }

      const blocked = Array.isArray(body.blockedVoterIds) ? body.blockedVoterIds : [];
      if (blocked.includes(voterId)) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب ده محروم من التصويت الجولة دي.' },
          { status: 403 },
        );
      }

      const cleanName = body.voterName?.trim().slice(0, 24) || 'محقق';
      const tempBase = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: {
          id: voterId,
          name: cleanName,
          avatar: {
            faceShape: 'oval',
            skinTone: '#F1C27D',
            hairStyle: 'short_fade',
            hairColor: '#1F1B18',
            eyeStyle: 'sharp',
            accessory: 'none',
            bgColor: '#1E293B',
          },
        },
        now,
      });
      const votingBase: RoomState = {
        ...tempBase,
        phase: 'voting',
        activeCase: scrubRoomActiveCaseIfNeeded(
          {
            ...tempBase,
            activeCase: {
              ...unsealedCase,
              generationMeta: toPublicGenerationMeta(unsealedCase.generationMeta),
            },
          },
          false,
        ).activeCase,
        caseSeal: body.caseSeal ?? null,
        voting: { startedAt: now, votes: [], closedAt: null },
      };
      const updated = castPlayerVote(
        votingBase,
        {
          playerId: voterId,
          playerName: cleanName,
          suspectId: suspect.id,
          suspectName: suspect.name,
          reactionMs: body.reactionMs,
        },
        now,
      );
      await setStoredRoom(
        code,
        {
          room: updated,
          lastTouched: now,
          votingStartedAt: now,
          votingClosed: false,
        },
        now,
      );
      return NextResponse.json({
        ok: true,
        room: scrubRoomActiveCaseIfNeeded(updated, false),
      });
    });
  }

  // 8) CLOSE VOTING: host-only, enforces active voting state & at least 1 recorded vote inside lock
  if (body.action === 'close_voting') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يقفل التصويت ويكشف الحقيقة.' },
        { status: 403 },
      );
    }

    return withRoomLock(code, async () => {
      const latestEntry = await getStoredRoom(code, now);
      const latestExisting = latestEntry?.room ?? null;

      if (latestExisting) {
        if (verified.playerId !== latestExisting.hostId) {
          return NextResponse.json(
            { ok: false, error: 'المضيف فقط يقدر يقفل التصويت ويكشف الحقيقة.' },
            { status: 403 },
          );
        }
        if (latestExisting.phase !== 'voting' && latestExisting.phase !== 'reveal') {
          return NextResponse.json(
            { ok: false, error: 'لازم التصويت يبدأ الأول قبل قفل التصويت وكشف الحل.' },
            { status: 400 },
          );
        }
      }

      const caseId = body.caseId?.trim() || latestExisting?.activeCase?.id || '';
      if (!caseId) {
        return NextResponse.json(
          { ok: false, error: 'بيانات القضية مطلوبة لإغلاق التصويت.' },
          { status: 400 },
        );
      }

      const serverVotesCount = latestExisting?.voting?.votes.length ?? 0;
      if (
        latestExisting &&
        latestExisting.settings.mode !== 'single_phone' &&
        serverVotesCount === 0
      ) {
        return NextResponse.json(
          {
            ok: false,
            error: 'لسه محدش صوّت على السيرفر، استنى ثانية وجرب تاني',
            votesOnServer: 0,
          },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }

      const votesCount = latestExisting
        ? Math.max(
            serverVotesCount,
            typeof body.votesCount === 'number' &&
              latestExisting.settings.mode === 'single_phone'
              ? body.votesCount
              : serverVotesCount,
          )
        : typeof body.votesCount === 'number'
          ? body.votesCount
          : 0;

      const eligibleVotersCount = latestExisting
        ? latestExisting.players.filter(
            (p) => !(latestExisting.investigation?.blockedVoterIds ?? []).includes(p.id),
          ).length
        : typeof body.eligibleVotersCount === 'number'
          ? body.eligibleVotersCount
          : 1;

      const revealToken = issueRevealAuthorizationToken({
        roomCode: code,
        caseId,
        votesCount,
        eligibleVotersCount,
        now,
      });

      if (!revealToken) {
        return NextResponse.json(
          {
            ok: false,
            error: 'لازم يتسجل صوت واحد على الأقل قبل قفل التصويت وكشف الحل.',
          },
          { status: 400 },
        );
      }

      let savedClosedVotes = latestEntry?.room.voting?.votes ?? [];
      if (latestEntry) {
        const closedRoom: RoomState = {
          ...latestEntry.room,
          phase: 'reveal',
          revealToken,
          updatedAt: now,
        };
        await setStoredRoom(
          code,
          {
            ...latestEntry,
            room: closedRoom,
            lastTouched: now,
            votingStartedAt: latestEntry.votingStartedAt,
            votingClosed: true,
          },
          now,
        );
        savedClosedVotes = closedRoom.voting?.votes ?? [];
      }

      return NextResponse.json({
        ok: true,
        revealToken,
        votes: savedClosedVotes,
      });
    });
  }

  // 9) LEAVE: verifies self or host token
  if (body.action === 'leave' && body.playerId) {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (
      !verified ||
      (verified.playerId !== body.playerId.trim() && !verified.isHost)
    ) {
      return NextResponse.json(
        { ok: false, error: 'ممنوع إخراج لاعب بدون توكن صالح.' },
        { status: 403 },
      );
    }
    if (!existing) {
      return NextResponse.json({ ok: true, room: null });
    }
    const targetId = body.playerId.trim();
    const keepInRoster = body.reason === 'presence';
    if (keepInRoster) {
      const withGone = recordPlayerPresence(existing, targetId, now, 'gone');
      const { room: updated } = autoSkipAbsentTurnHolder(withGone, now);
      await setStoredRoom(
        code,
        {
          room: updated,
          lastTouched: now,
          votingStartedAt: existingEntry?.votingStartedAt ?? null,
          votingClosed: existingEntry?.votingClosed ?? false,
        },
        now,
      );
      return NextResponse.json({
        ok: true,
        room: scrubRoomActiveCaseIfNeeded(updated, existingEntry?.votingClosed ?? false),
      });
    }

    const updated = removePlayerFromRoom(existing, targetId, now);
    if (updated.players.length === 0) {
      await deleteStoredRoom(code);
    } else {
      await setStoredRoom(
        code,
        {
          room: updated,
          lastTouched: now,
          votingStartedAt: existingEntry?.votingStartedAt ?? null,
          votingClosed: existingEntry?.votingClosed ?? false,
        },
        now,
      );
    }
    return NextResponse.json({
      ok: true,
      room: scrubRoomActiveCaseIfNeeded(updated, existingEntry?.votingClosed ?? false),
    });
  }

  return NextResponse.json(
    { ok: false, error: 'طلب غير صالح أو بيانات ناقصة.' },
    { status: 400 },
  );
  })();

  if (
    clientMutationId &&
    res.status === 200 &&
    body.action !== 'session' &&
    body.action !== 'create'
  ) {
    await withRoomLock(code, async () => {
      const latest = await getStoredRoom(code, now);
      if (!latest) return;
      const prevIds = latest.recentMutationIds ?? [];
      if (prevIds.includes(clientMutationId)) return;
      await setStoredRoom(
        code,
        {
          ...latest,
          recentMutationIds: [...prevIds, clientMutationId].slice(-20),
        },
        now,
      );
    });
  }

  return res;
}
