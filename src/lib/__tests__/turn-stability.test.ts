import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as interrogateRoute } from '@/app/api/interrogate/route';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  PRESENCE_ABSENT_MS,
  createInitialInterrogationState,
  createInitialRoomState,
  getCurrentTurnPlayer,
  handlePeerDisconnect,
  removePlayerFromRoom,
  resolveTurnState,
  skipInterrogationTurn,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import {
  resetServerVaultForTests,
  sealCaseForServer,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.42'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
}

describe('Batch 1: Turn stability, presence, solo rule, and turn_changed protection', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('1.A: 3 players A,B,C — B leaving and returning preserves joinedAt, player order after host sync, turnIndex, and turn holder A', async () => {
    const code = 'TRNSTB';
    const playerA = generatePlayerUuid();
    const playerB = generatePlayerUuid();
    const playerC = generatePlayerUuid();

    const baseNow = 100_000;
    const dateSpy = vi.spyOn(Date, 'now');
    try {
      dateSpy.mockReturnValue(baseNow + 1_000);
      let room = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: playerA, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
        now: baseNow + 1_000,
      });
      const crRes = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room }),
      );
      expect(crRes.status).toBe(200);
      const { roomToken: tokenA } = (await crRes.json()) as { roomToken: string };

      dateSpy.mockReturnValue(baseNow + 2_000);
      const joinB = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: playerB, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      expect(joinB.status).toBe(200);

      dateSpy.mockReturnValue(baseNow + 3_000);
      const joinC = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: playerC, name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      expect(joinC.status).toBe(200);
      room = ((await joinC.json()) as { room: typeof room }).room;

      const fullCase = buildFallbackCase({
        seed: 'TURN-STAB-1',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
      });
      const seal = sealCaseForServer(fullCase, code, baseNow + 3_500);

      room = {
        ...room,
        phase: 'interrogation',
        activeCase: sanitizeCaseForClient(fullCase),
        caseSeal: seal,
        interrogation: createInitialInterrogationState(
          fullCase.suspects.map((s) => s.id),
          [playerA, playerB, playerC],
        ),
        updatedAt: baseNow + 4_000,
      };

      dateSpy.mockReturnValue(baseNow + 4_000);
      const sync1 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'sync',
          code,
          roomToken: tokenA,
          room,
        }),
      );
      expect(sync1.status).toBe(200);

      // Even if B was removed locally and re-upserted much later, B's original joinedAt must be preserved idempotently
      const originalJoinedB = room.players.find((p) => p.id === playerB)!.joinedAt;
      const afterRemoveB = removePlayerFromRoom(room, playerB, baseNow + 15_000);
      const afterRejoinB = upsertPlayerInRoom(
        afterRemoveB,
        { id: playerB, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
        baseNow + 50_000,
      );
      expect(getCurrentTurnPlayer(afterRejoinB, baseNow + 50_000)?.id).toBe(playerA);
      expect(afterRejoinB.interrogation?.turnIndex).toBe(0);
      expect(afterRejoinB.players.find((p) => p.id === playerB)?.joinedAt).toBe(originalJoinedB);

      // Host syncs after B's return: player order [A, B, C] and turn holder A must remain stable
      dateSpy.mockReturnValue(baseNow + 51_000);
      const sync2 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'sync',
          code,
          roomToken: tokenA,
          room: { ...afterRejoinB, updatedAt: baseNow + 51_000 },
        }),
      );
      expect(sync2.status).toBe(200);
      const synced2Room = ((await sync2.json()) as { room: typeof room }).room;
      expect(synced2Room.players.map((p) => p.id)).toEqual([playerA, playerB, playerC]);
      expect(getCurrentTurnPlayer(synced2Room, baseNow + 51_000)?.id).toBe(playerA);
      expect(synced2Room.interrogation?.turnIndex).toBe(0);
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('1.A: A starts /api/interrogate, B rejoins mid-question, and A still records exchange cleanly', async () => {
    const code = 'MIDASK';
    const playerA = generatePlayerUuid();
    const playerB = generatePlayerUuid();
    const playerC = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: playerA, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const crRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: hostRoom }),
    );
    const { roomToken: tokenA } = (await crRes.json()) as { roomToken: string };

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: playerB, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const jC = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: playerC, name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const joinedRoom = ((await jC.json()) as { room: typeof hostRoom }).room;

    const fullCase = buildFallbackCase({
      seed: 'MID-ASK-SEED',
      category: 'fictional',
      egyptianSetting: 'farah',
      suspectCount: 4,
    });
    const caseSeal = sealCaseForServer(fullCase, code);

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: tokenA,
        room: {
          ...joinedRoom,
          phase: 'interrogation',
          activeCase: sanitizeCaseForClient(fullCase),
          caseSeal,
          interrogation: createInitialInterrogationState(
            fullCase.suspects.map((s) => s.id),
            [playerA, playerB, playerC],
          ),
          updatedAt: Date.now() + 100,
        },
      }),
    );

    // A asks question at expectedTurnIndex = 0
    const askRes = await interrogateRoute(
      makeJsonReq('http://localhost/api/interrogate', {
        roomCode: code,
        roomToken: tokenA,
        caseId: fullCase.id,
        caseSeal,
        suspectId: fullCase.suspects[0].id,
        playerName: 'أحمد',
        question: 'كنت فين وقت الفرح؟',
        expectedTurnIndex: 0,
        forceOffline: true,
      }),
    );
    expect(askRes.status).toBe(200);
    const askPayload = (await askRes.json()) as {
      ok: boolean;
      result: { answer: string; expression: 'neutral'; mode: 'offline_scripted' };
    };

    // B reconnects / calls join while A's question is in flight!
    const rejoinB = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: playerB, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(rejoinB.status).toBe(200);

    // A records exchange with expectedTurnIndex = 0 -> must succeed (200) and advance turnIndex to 1!
    const recRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'record_exchange',
        code,
        roomToken: tokenA,
        expectedTurnIndex: 0,
        exchange: {
          playerId: playerA,
          suspectId: fullCase.suspects[0].id,
          suspectName: fullCase.suspects[0].name,
          question: 'كنت فين وقت الفرح؟',
          answer: askPayload.result.answer,
          suspectExpression: askPayload.result.expression,
          mode: askPayload.result.mode,
        },
      }),
    );
    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as {
      room: { interrogation?: { turnIndex: number; messages: unknown[] } };
    };
    expect(recJson.room.interrogation?.turnIndex).toBe(1);
    expect(recJson.room.interrogation?.messages).toHaveLength(1);
  });

  it('1.A.5: rejects /api/interrogate before LLM call and returns 409 turn_changed on stale expectedTurnIndex', async () => {
    const code = 'TRNCHG';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const crRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: hostRoom }),
    );
    const { roomToken: hostToken } = (await crRes.json()) as { roomToken: string };

    const jRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: guestId, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: guestToken, room: joinedRoom } = (await jRes.json()) as {
      roomToken: string;
      room: typeof hostRoom;
    };

    const fullCase = buildFallbackCase({
      seed: 'TURN-CHANGED-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const caseSeal = sealCaseForServer(fullCase, code);

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: hostToken,
        room: {
          ...joinedRoom,
          phase: 'interrogation',
          activeCase: sanitizeCaseForClient(fullCase),
          caseSeal,
          interrogation: createInitialInterrogationState(
            fullCase.suspects.map((s) => s.id),
            [hostId, guestId],
          ),
          updatedAt: Date.now() + 100,
        },
      }),
    );

    // Out-of-turn guest calling /api/interrogate at turnIndex 0 must be blocked BEFORE LLM quota!
    const guestAskWrongTurn = await interrogateRoute(
      makeJsonReq('http://localhost/api/interrogate', {
        roomCode: code,
        roomToken: guestToken,
        caseId: fullCase.id,
        caseSeal,
        suspectId: fullCase.suspects[0].id,
        playerName: 'كريم',
        question: 'سؤال بدون دوري؟',
        expectedTurnIndex: 0,
        forceOffline: true,
      }),
    );
    expect(guestAskWrongTurn.status).toBe(403);

    // Host skips turn 0 -> turnIndex is now 1
    const skipRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'skip_turn',
        code,
        roomToken: hostToken,
      }),
    );
    expect(skipRes.status).toBe(200);

    // Stale expectedTurnIndex = 0 on /api/interrogate returns 409 turn_changed with updated room
    const staleAsk = await interrogateRoute(
      makeJsonReq('http://localhost/api/interrogate', {
        roomCode: code,
        roomToken: hostToken,
        caseId: fullCase.id,
        caseSeal,
        suspectId: fullCase.suspects[0].id,
        playerName: 'سيف',
        question: 'سؤالي اتأخر؟',
        expectedTurnIndex: 0,
        forceOffline: true,
      }),
    );
    expect(staleAsk.status).toBe(409);
    const staleAskJson = (await staleAsk.json()) as {
      error?: string;
      room?: { interrogation?: { turnIndex: number } };
    };
    expect(staleAskJson.error).toBe('turn_changed');
    expect(staleAskJson.room?.interrogation?.turnIndex).toBe(1);

    // Stale expectedTurnIndex = 0 on record_exchange also returns 409 { error: 'turn_changed', room }
    const staleRec = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'record_exchange',
        code,
        roomToken: hostToken,
        expectedTurnIndex: 0,
        exchange: {
          playerId: hostId,
          suspectId: fullCase.suspects[0].id,
          suspectName: fullCase.suspects[0].name,
          question: 'سؤالي اتأخر؟',
          answer: 'رد',
          suspectExpression: 'neutral',
          mode: 'offline_scripted',
        },
      }),
    );
    expect(staleRec.status).toBe(409);
    const staleRecJson = (await staleRec.json()) as {
      error?: string;
      room?: { interrogation?: { turnIndex: number } };
    };
    expect(staleRecJson.error).toBe('turn_changed');
    expect(staleRecJson.room?.interrogation?.turnIndex).toBe(1);
  });

  it('1.A.3 & 1.A.6: heartbeat tracks presence; any connected player can skip a turn holder absent > 25s (and jumps past absent players)', async () => {
    const code = 'ABSSKP';
    const hostId = generatePlayerUuid();
    const playerB = generatePlayerUuid();
    const playerC = generatePlayerUuid();

    const baseNow = Date.now();
    const dateSpy = vi.spyOn(Date, 'now');
    try {
      dateSpy.mockReturnValue(baseNow);
      const hostRoom = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: hostId, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
        now: baseNow,
      });
      const crRes = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: hostRoom }),
      );
      const { roomToken: tokenA } = (await crRes.json()) as { roomToken: string };

      const jB = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: playerB, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { roomToken: tokenB } = (await jB.json()) as { roomToken: string };

      const jC = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: playerC, name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { roomToken: tokenC, room: joinedRoom } = (await jC.json()) as {
        roomToken: string;
        room: typeof hostRoom;
      };

      const fullCase = buildFallbackCase({
        seed: 'ABSENT-SKIP-1',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
      });
      const caseSeal = sealCaseForServer(fullCase, code, baseNow);

      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'sync',
          code,
          roomToken: tokenA,
          room: {
            ...joinedRoom,
            phase: 'interrogation',
            activeCase: sanitizeCaseForClient(fullCase),
            caseSeal,
            interrogation: createInitialInterrogationState(
              fullCase.suspects.map((s) => s.id),
              [hostId, playerB, playerC],
            ),
            updatedAt: baseNow + 100,
          },
        }),
      );

      // Before 25s: non-host C CANNOT skip present turn holder A (403)
      dateSpy.mockReturnValue(baseNow + 10_000);
      const earlySkip = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'skip_turn',
          code,
          roomToken: tokenC,
        }),
      );
      expect(earlySkip.status).toBe(403);

      // At +30s: both A and B stopped sending heartbeats (absent > 25s), while B and C? Wait: let B AND C send heartbeat so 2 players are connected while A is absent!
      dateSpy.mockReturnValue(baseNow + 30_000);
      const hbB = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: tokenB,
        }),
      );
      expect(hbB.status).toBe(200);
      const hbC = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: tokenC,
        }),
      );
      expect(hbC.status).toBe(200);

      // Now A is absent (> 25s), B and C are connected -> heartbeat auto-skips A's turn to B!
      const hbBJson = (await hbB.json()) as { turnIndex?: number };
      expect(hbBJson.turnIndex).toBe(1);
      const getAfterHb = await getRoomsRoute(
        new NextRequest(`http://localhost/api/rooms?code=${code}`, {
          method: 'GET',
          headers: {
            'x-ebi-room-token': tokenC,
            'x-forwarded-for': '198.51.100.42',
          },
        }),
      );
      expect(getAfterHb.status).toBe(200);
      const afterSkipRoom = ((await getAfterHb.json()) as { room: typeof hostRoom }).room;
      expect(getCurrentTurnPlayer(afterSkipRoom, baseNow + 30_000)?.id).toBe(playerB);
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('1.B.1 & 1.B.2: solo remaining connected player asks consecutive turns without being host, and promoted host refreshes token cleanly via join', async () => {
    const code = 'SOLOPR';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();

    const baseNow = Date.now();
    const dateSpy = vi.spyOn(Date, 'now');
    try {
      dateSpy.mockReturnValue(baseNow);
      const hostRoom = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
        now: baseNow,
      });
      const crRes = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: hostRoom }),
      );
      const { roomToken: hostToken } = (await crRes.json()) as { roomToken: string };

      const jRes = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: guestId, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { roomToken: guestToken, room: joinedRoom } = (await jRes.json()) as {
        roomToken: string;
        room: typeof hostRoom;
      };

      const fullCase = buildFallbackCase({
        seed: 'SOLO-RULE-1',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
      });
      const caseSeal = sealCaseForServer(fullCase, code, baseNow);

      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'sync',
          code,
          roomToken: hostToken,
          room: {
            ...joinedRoom,
            phase: 'interrogation',
            activeCase: sanitizeCaseForClient(fullCase),
            caseSeal,
            interrogation: createInitialInterrogationState(
              fullCase.suspects.map((s) => s.id),
              [hostId, guestId],
            ),
            updatedAt: baseNow + 100,
          },
        }),
      );

      // Host closes app (no explicit leave!). 30s pass; Guest sends heartbeat -> Guest is now sole connected player!
      dateSpy.mockReturnValue(baseNow + 30_000);
      const hbRes = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: guestToken,
        }),
      );
      expect(hbRes.status).toBe(200);
      const hbJson = (await hbRes.json()) as { turnIndex?: number };

      // Solo non-host Guest asks Turn 1 (heartbeat already auto-skipped absent Host from 0 -> 1) -> succeeds!
      const ask1 = await interrogateRoute(
        makeJsonReq('http://localhost/api/interrogate', {
          roomCode: code,
          roomToken: guestToken,
          caseId: fullCase.id,
          caseSeal,
          suspectId: fullCase.suspects[0].id,
          playerName: 'كريم',
          question: 'كنت فين الساعة تسعة؟',
          expectedTurnIndex: hbJson.turnIndex ?? 1,
          forceOffline: true,
        }),
      );
      expect(ask1.status).toBe(200);
      const ask1Json = (await ask1.json()) as {
        authorizedTurnIndex?: number;
        result: { answer: string; expression: 'neutral'; mode: 'offline_scripted' };
      };

      const rec1 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'record_exchange',
          code,
          roomToken: guestToken,
          expectedTurnIndex: ask1Json.authorizedTurnIndex ?? 0,
          exchange: {
            playerId: guestId,
            suspectId: fullCase.suspects[0].id,
            suspectName: fullCase.suspects[0].name,
            question: 'كنت فين الساعة تسعة؟',
            answer: ask1Json.result.answer,
            suspectExpression: ask1Json.result.expression,
            mode: ask1Json.result.mode,
          },
        }),
      );
      expect(rec1.status).toBe(200);
      const afterRec1 = ((await rec1.json()) as { room: typeof hostRoom }).room;

      // Solo non-host Guest immediately continues to a second turn too!
      expect(getCurrentTurnPlayer(afterRec1, baseNow + 30_000)?.id).toBe(guestId);
      const nextExpected = afterRec1.interrogation?.turnIndex ?? 1;
      const ask2 = await interrogateRoute(
        makeJsonReq('http://localhost/api/interrogate', {
          roomCode: code,
          roomToken: guestToken,
          caseId: fullCase.id,
          caseSeal,
          suspectId: fullCase.suspects[1].id,
          playerName: 'كريم',
          question: 'إيه علاقتك بالمجني عليه؟',
          expectedTurnIndex: nextExpected,
          forceOffline: true,
        }),
      );
      expect(ask2.status).toBe(200);
      const ask2Json = (await ask2.json()) as {
        authorizedTurnIndex?: number;
        result: { answer: string; expression: 'neutral'; mode: 'offline_scripted' };
      };
      const rec2 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'record_exchange',
          code,
          roomToken: guestToken,
          expectedTurnIndex: ask2Json.authorizedTurnIndex ?? nextExpected,
          exchange: {
            playerId: guestId,
            suspectId: fullCase.suspects[1].id,
            suspectName: fullCase.suspects[1].name,
            question: 'إيه علاقتك بالمجني عليه؟',
            answer: ask2Json.result.answer,
            suspectExpression: ask2Json.result.expression,
            mode: ask2Json.result.mode,
          },
        }),
      );
      expect(rec2.status).toBe(200);

      // Now Host explicitly leaves -> Guest is promoted to room.hostId and calls join once to refresh token to isHost: true
      const leaveHost = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'leave',
          code,
          roomToken: hostToken,
          playerId: hostId,
        }),
      );
      expect(leaveHost.status).toBe(200);

      const promoteJoin = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          roomToken: guestToken,
          player: { id: guestId, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      expect(promoteJoin.status).toBe(200);
      const { roomToken: promotedToken } = (await promoteJoin.json()) as { roomToken: string };
      const verifiedPromoted = verifyRoomSessionToken(promotedToken, code, baseNow + 30_000);
      expect(verifiedPromoted?.isHost).toBe(true);
      expect(verifiedPromoted?.playerId).toBe(guestId);
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('1.A.2 & 1.A.6: presence leave outside lobby keeps player in room (offlinePlayerIds only), returning before skip keeps turn, and skip jumps over multiple absent players', () => {
    const pA = generatePlayerUuid();
    const pB = generatePlayerUuid();
    const pC = generatePlayerUuid();
    const pD = generatePlayerUuid();

    let room = createInitialRoomState({
      code: 'PRSLVE',
      mode: 'online',
      hostPlayer: { id: pA, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1_000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: pB, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
      2_000,
    );
    room = upsertPlayerInRoom(
      room,
      { id: pC, name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG },
      3_000,
    );
    room = upsertPlayerInRoom(
      room,
      { id: pD, name: 'خالد', avatar: DEFAULT_AVATAR_CONFIG },
      4_000,
    );

    // In lobby: presence leave removes player cleanly
    const lobbyLeave = handlePeerDisconnect(room, [], pD, 'presence', 5_000);
    expect(lobbyLeave.room.players.some((p) => p.id === pD)).toBe(false);

    // Outside lobby (interrogation): presence leave NEVER removes player from room.players
    const activeRoom = {
      ...room,
      phase: 'interrogation' as const,
      interrogation: createInitialInterrogationState(['s1'], [pA, pB, pC, pD]),
      presence: {
        [pA]: 10_000,
        [pB]: 10_000,
        [pC]: 40_000,
        [pD]: 40_000,
      },
    };
    const intPresenceLeave = handlePeerDisconnect(activeRoom, [], pB, 'presence', 20_000);
    expect(intPresenceLeave.room.players).toHaveLength(4);
    expect(intPresenceLeave.offlinePlayerIds).toEqual([pB]);

    // Explicit leave button still removes player even during interrogation
    const explicitLeave = handlePeerDisconnect(activeRoom, [pB], pB, 'explicit', 20_000);
    expect(explicitLeave.room.players.some((p) => p.id === pB)).toBe(false);
    expect(explicitLeave.offlinePlayerIds).toEqual([]);

    // If absent turn holder pA returns BEFORE anyone skips, pA still owns turn 0
    const aReturned = {
      ...activeRoom,
      presence: { ...activeRoom.presence, [pA]: 39_500 },
    };
    expect(getCurrentTurnPlayer(aReturned, 40_000)?.id).toBe(pA);

    // At t = 40_000 (> 10_000 + PRESENCE_ABSENT_MS), both pA and pB are absent while pC and pD are connected:
    // skipInterrogationTurn from turnIndex=0 (pA) jumps past absent pB directly to connected pC!
    expect(40_000 - 10_000).toBeGreaterThan(PRESENCE_ABSENT_MS);
    const skipped = skipInterrogationTurn(activeRoom, 40_000);
    expect(getCurrentTurnPlayer(skipped, 40_000)?.id).toBe(pC);
    expect(skipped.interrogation?.turnIndex).toBe(2);

    // While hydrating, resolveTurnState never marks players as absent or allows auto-skip
    const hydratingTurn = resolveTurnState(activeRoom, 40_000, { isHydrating: true });
    expect(hydratingTurn.absentPlayerIds).toEqual([]);
    expect(hydratingTurn.canAutoSkip).toBe(false);
    expect(hydratingTurn.activePlayerId).toBe(pA);
  });
});
