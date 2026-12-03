import { NextRequest, NextResponse } from 'next/server';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  MAX_ROOM_PLAYERS,
  appendPlayerTheory,
  castPlayerVote,
  createInitialRoomState,
  mergeTheoriesById,
  removePlayerFromRoom,
  startVotingPhase,
  updateRoomSettings,
  upsertPlayerInRoom,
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
import {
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
  PlayerTheory,
  RoomPhase,
  RoomSettings,
  RoomState,
} from '@/types/game';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const roomMutationLocks = new Map<string, Promise<unknown>>();

async function withRoomLock<T>(code: string, task: () => Promise<T>): Promise<T> {
  const prev = roomMutationLocks.get(code) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  roomMutationLocks.set(code, chained);
  await prev;
  try {
    return await task();
  } finally {
    release();
    if (roomMutationLocks.get(code) === chained) {
      roomMutationLocks.delete(code);
    }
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
      suspects: ac.suspects.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        personality: s.personality,
        alibi: s.alibi,
        motive: s.motive,
        avatar: s.avatar,
      })),
      clues: ac.clues.map((c) => ({
        id: c.id,
        round: c.round,
        title: c.title,
        description: c.description,
      })),
      discussionPrompts: ac.discussionPrompts,
      generationMeta: {
        ...ac.generationMeta,
        verifierConclusion: ac.generationMeta.verifiedByAi
          ? 'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.'
          : '',
      },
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

  const allowSolution =
    entry.votingClosed && entry.room.phase === 'reveal';

  return NextResponse.json({
    ok: true,
    room: scrubRoomActiveCaseIfNeeded(entry.room, allowSolution),
  });
}

export async function GET(req: NextRequest) {
  try {
    return withNoStore(await handleGetRooms(req));
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return createMissingSessionSecretResponse();
    }
    throw err;
  }
}

interface RoomsPostBody {
  action?:
    | 'create'
    | 'join'
    | 'sync'
    | 'leave'
    | 'kick_player'
    | 'update_settings'
    | 'advance_phase'
    | 'append_theory'
    | 'start_voting'
    | 'cast_vote'
    | 'close_voting';
  code?: string;
  room?: RoomState;
  roomToken?: string;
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
}

export async function POST(req: NextRequest) {
  try {
    return await handlePostRooms(req);
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return createMissingSessionSecretResponse();
    }
    throw err;
  }
}

async function handlePostRooms(req: NextRequest): Promise<NextResponse> {
  const ip = getClientIpKey(req);
  const rl = checkApiRateLimit('rooms_post', ip, {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  const parsedBody = await parseJsonBodySafe<RoomsPostBody>(req);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const body = parsedBody.data;
  const now = Date.now();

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
      mode: body.room.settings?.mode === 'single_phone' ? 'single_phone' : 'online',
      hostPlayer: {
        id: hostPlayer.id.trim(),
        name: hostPlayer.name.trim().slice(0, 24),
        avatar: hostPlayer.avatar,
      },
      now,
    });
    const safeRoom = updateRoomSettings(baseRoom, body.room.settings ?? {}, now);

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
    return NextResponse.json({ ok: true, room: safeRoom, roomToken });
  }

  // 2) JOIN: validates room existence (brute-force rate-limited) & prevents host escalation
  if (body.action === 'join' && body.player) {
    if (!existing) {
      const throttled = consumeBadCodeAttempt(ip, now);
      if (throttled) return throttled;
      return NextResponse.json(
        {
          ok: false,
          error:
            'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف إعادة فتح الغرفة.',
        },
        { status: 404 },
      );
    }

    const cleanPlayerId = body.player.id?.trim();
    const cleanPlayerName = body.player.name?.trim();
    if (!cleanPlayerId || !cleanPlayerName || cleanPlayerName.length < 2) {
      return NextResponse.json(
        { ok: false, error: 'اسم اللاعب ومعرّفه مطلوبين للدخول.' },
        { status: 400 },
      );
    }

    // Enforce maximum 12 players per room
    const alreadyInRoom = existing.players.some((p) => p.id === cleanPlayerId);
    if (!alreadyInRoom && existing.players.length >= MAX_ROOM_PLAYERS) {
      return NextResponse.json(
        {
          ok: false,
          error: `الغرفة مكتملة (الحد الأقصى ${MAX_ROOM_PLAYERS} لاعباً).`,
        },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }

    // Prevent joining under the hostId unless presenting the valid host token
    const isClaimingHost = cleanPlayerId === existing.hostId;
    if (isClaimingHost) {
      const hostCheck = verifyRoomSessionToken(presentedToken, code, now);
      if (!hostCheck || !hostCheck.isHost || hostCheck.playerId !== existing.hostId) {
        return NextResponse.json(
          { ok: false, error: 'غير مسموح بانتحال هوية المضيف.' },
          { status: 403 },
        );
      }
    }

    const updated = scrubRoomActiveCaseIfNeeded(
      upsertPlayerInRoom(
        existing,
        {
          id: cleanPlayerId,
          name: cleanPlayerName,
          avatar: body.player.avatar,
          expression: isClaimingHost ? body.player.expression : 'neutral',
          isReady: isClaimingHost ? true : false,
        },
        now,
      ),
      existingEntry?.votingClosed ?? false,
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

    const roomToken = issueRoomSessionToken({
      roomCode: code,
      playerId: cleanPlayerId,
      isHost: isClaimingHost,
      now,
    });
    return NextResponse.json({ ok: true, room: updated, roomToken });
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

    if (existing) {
      const mergedPlayers = [...incoming.players];
      for (const p of existing.players) {
        if (!mergedPlayers.some((mp) => mp.id === p.id)) {
          mergedPlayers.push(p);
        }
      }

      // Preserve authoritative server-side hostId and votes if voting is active
      const serverVotes = existing.voting?.votes ?? [];
      const incomingVotes = incoming.voting?.votes ?? [];
      const mergedVotes = [...serverVotes];
      for (const v of incomingVotes) {
        const idx = mergedVotes.findIndex((sv) => sv.playerId === v.playerId);
        if (idx === -1) mergedVotes.push(v);
      }

      const sameCase =
        existing.activeCase?.id &&
        incoming.activeCase?.id &&
        existing.activeCase.id === incoming.activeCase.id;
      const mergedTheories =
        sameCase && incoming.phase !== 'lobby'
          ? mergeTheoriesById(
              existing.investigation?.theories ?? [],
              incoming.investigation?.theories ?? [],
            )
          : incoming.investigation?.theories ?? [];

      const merged: RoomState = {
        ...incoming,
        hostId: existing.hostId,
        players: mergedPlayers,
        investigation: incoming.investigation
          ? {
              ...incoming.investigation,
              theories: mergedTheories,
            }
          : existing.investigation ?? null,
        voting:
          incoming.voting || existing.voting
            ? {
                startedAt:
                  existingEntry?.votingStartedAt ??
                  incoming.voting?.startedAt ??
                  existing.voting?.startedAt ??
                  now,
                votes:
                  incoming.phase === 'lobby'
                    ? []
                    : mergedVotes,
                closedAt:
                  incoming.phase === 'reveal'
                    ? incoming.voting?.closedAt ?? existing.voting?.closedAt ?? now
                    : incoming.voting?.closedAt ?? null,
              }
            : null,
        updatedAt: Math.max(incoming.updatedAt, existing.updatedAt, now),
      };

      await setStoredRoom(
        code,
        {
          room: merged,
          lastTouched: now,
          votingStartedAt:
            incoming.phase === 'lobby'
              ? null
              : existingEntry?.votingStartedAt ??
                (incoming.phase === 'voting' ? now : null),
          votingClosed:
            incoming.phase === 'reveal'
              ? allowRevealSolution
              : incoming.phase === 'lobby'
                ? false
                : existingEntry?.votingClosed ?? false,
        },
        now,
      );
      return NextResponse.json({ ok: true, room: merged });
    }

    // Re-hydrate warm store only for verified host token (e.g. across serverless hops)
    await setStoredRoom(
      code,
      {
        room: incoming,
        lastTouched: now,
        votingStartedAt: incoming.phase === 'voting' ? now : null,
        votingClosed: allowRevealSolution && incoming.phase === 'reveal',
      },
      now,
    );
    return NextResponse.json({ ok: true, room: incoming });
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
    const updated = removePlayerFromRoom(existing, targetId, now);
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

  // 5) UPDATE SETTINGS / ADVANCE PHASE: host-only actions; never jumps directly to 'reveal'
  if (body.action === 'update_settings') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost || !existing || verified.playerId !== existing.hostId) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يعدل إعدادات الغرفة.' },
        { status: 403 },
      );
    }
    const updated = updateRoomSettings(existing, body.settings ?? {}, now);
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
    return NextResponse.json({ ok: true, room: updated });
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
        { ok: false, error: 'المرحلة المطلوبة غير مسموح الانتقال لها مباشرة.' },
        { status: 403 },
      );
    }
    const updated: RoomState = {
      ...existing,
      phase: body.phase,
      updatedAt: now,
    };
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

      const updated = appendPlayerTheory(latestRoom, theoryPayload, now);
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

  // 6) START VOTING: host-only action
  if (body.action === 'start_voting') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يبدأ مرحلة التصويت.' },
        { status: 403 },
      );
    }
    if (existing) {
      if (verified.playerId !== existing.hostId) {
        return NextResponse.json(
          { ok: false, error: 'المضيف فقط يقدر يبدأ مرحلة التصويت.' },
          { status: 403 },
        );
      }
      const hydrated =
        !existing.activeCase && body.room?.activeCase
          ? {
              ...existing,
              activeCase: scrubRoomActiveCaseIfNeeded(body.room, false).activeCase,
              caseSeal: body.room.caseSeal ?? existing.caseSeal,
              investigation: body.room.investigation ?? existing.investigation,
            }
          : existing;
      const nextRoom = startVotingPhase(hydrated, now);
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
        room: scrubRoomActiveCaseIfNeeded(nextRoom, false),
      });
    }
    return NextResponse.json({ ok: true, startedAt: now });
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

    const canActForSinglePhone =
      Boolean(existing && existing.settings.mode === 'single_phone' && verified.isHost);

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

    if (existing) {
      if (existing.phase !== 'voting') {
        return NextResponse.json(
          { ok: false, error: 'التصويت مش مفتوح حالياً في الغرفة.' },
          { status: 400 },
        );
      }

      const voterPlayer = existing.players.find((p) => p.id === voterId);
      if (!voterPlayer) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب مش موجود في الغرفة.' },
          { status: 403 },
        );
      }

      const suspect = existing.activeCase?.suspects.find(
        (s) => s.id === body.suspectId,
      );
      if (!suspect) {
        return NextResponse.json(
          { ok: false, error: 'المشتبه فيه المختار مش موجود في القضية.' },
          { status: 400 },
        );
      }

      const blocked = existing.investigation?.blockedVoterIds ?? [];
      if (blocked.includes(voterPlayer.id)) {
        return NextResponse.json(
          { ok: false, error: 'اللاعب ده محروم من التصويت الجولة دي.' },
          { status: 403 },
        );
      }

      const updated = castPlayerVote(
        existing,
        {
          playerId: voterPlayer.id,
          playerName: voterPlayer.name,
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
          votingStartedAt: existingEntry?.votingStartedAt ?? now,
          votingClosed: false,
        },
        now,
      );
      return NextResponse.json({
        ok: true,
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
      activeCase: scrubRoomActiveCaseIfNeeded({ ...tempBase, activeCase: unsealedCase }, false).activeCase,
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

      const updated = appendPlayerTheory(latestRoom, theoryPayload, now);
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

  // 8) CLOSE VOTING: host-only, enforces active voting state & at least 1 recorded vote
  if (body.action === 'close_voting') {
    const verified = verifyRoomSessionToken(presentedToken, code, now);
    if (!verified || !verified.isHost) {
      return NextResponse.json(
        { ok: false, error: 'المضيف فقط يقدر يقفل التصويت ويكشف الحقيقة.' },
        { status: 403 },
      );
    }

    if (existing) {
      if (verified.playerId !== existing.hostId) {
        return NextResponse.json(
          { ok: false, error: 'المضيف فقط يقدر يقفل التصويت ويكشف الحقيقة.' },
          { status: 403 },
        );
      }
      if (existing.phase !== 'voting' && existing.phase !== 'reveal') {
        return NextResponse.json(
          { ok: false, error: 'لازم التصويت يبدأ الأول قبل قفل التصويت وكشف الحل.' },
          { status: 400 },
        );
      }
    }

    const caseId = body.caseId?.trim() || existing?.activeCase?.id || '';
    if (!caseId) {
      return NextResponse.json(
        { ok: false, error: 'بيانات القضية مطلوبة لإغلاق التصويت.' },
        { status: 400 },
      );
    }

    const serverVotesCount = existing?.voting?.votes.length ?? 0;
    const votesCount = existing
      ? Math.max(
          serverVotesCount,
          typeof body.votesCount === 'number' && existing.settings.mode === 'single_phone'
            ? body.votesCount
            : serverVotesCount,
        )
      : typeof body.votesCount === 'number'
        ? body.votesCount
        : 0;

    const eligibleVotersCount = existing
      ? existing.players.filter(
          (p) => !(existing.investigation?.blockedVoterIds ?? []).includes(p.id),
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

    let savedClosedVotes = existingEntry?.room.voting?.votes ?? [];
    if (existingEntry) {
      const closedRoom: RoomState = {
        ...existingEntry.room,
        phase: 'reveal',
        revealToken,
        updatedAt: now,
      };
      await setStoredRoom(
        code,
        {
          room: closedRoom,
          lastTouched: now,
          votingStartedAt: existingEntry.votingStartedAt,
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
    const updated = removePlayerFromRoom(existing, body.playerId.trim(), now);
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
}
