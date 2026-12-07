import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  DUEL_COUNTDOWN_MS,
  DUEL_FORFEIT_ABSENT_MS,
  evaluateDuelTimeoutLazily,
} from '@/lib/duel/duel-engine';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import {
  resetServerVaultForTests,
  sealCaseForServer,
} from '@/lib/security/server-vault';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.61',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F8 Batch 5: duel route-level flow coverage', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('duel_start validates host, mode_not_duel, exact 2 players, and activeCase+caseSeal', async () => {
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();

    // 1) Non-duel room -> 400 mode_not_duel
    const onlineCode = 'DLONLN';
    const onlineRoom = createInitialRoomState({
      code: onlineCode,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const crOnline = await roomsRoute(
      makeJsonReq({ action: 'create', code: onlineCode, room: onlineRoom }),
    );
    const { roomToken: tokOnline } = (await crOnline.json()) as {
      roomToken: string;
    };
    const notDuelRes = await roomsRoute(
      makeJsonReq({ action: 'duel_start', code: onlineCode }, tokOnline),
    );
    expect(notDuelRes.status).toBe(400);
    const notDuelJson = (await notDuelRes.json()) as { code?: string };
    expect(notDuelJson.code).toBe('mode_not_duel');

    // 2) Duel room with 1 player -> 400
    const code = 'DLFLOW';
    const duelRoom = createInitialRoomState({
      code,
      mode: 'duel',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsRoute(
      makeJsonReq({ action: 'create', code, room: duelRoom }),
    );
    const { roomToken: tok1 } = (await cr.json()) as { roomToken: string };

    const onePlayerRes = await roomsRoute(
      makeJsonReq({ action: 'duel_start', code }, tok1),
    );
    expect(onePlayerRes.status).toBe(400);

    // Join 2nd player
    const j2 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: tok2, room: joinedRoom } = (await j2.json()) as {
      roomToken: string;
      room: typeof duelRoom;
    };

    // 3) Missing activeCase -> 400
    const noCaseRes = await roomsRoute(
      makeJsonReq({ action: 'duel_start', code }, tok1),
    );
    expect(noCaseRes.status).toBe(400);

    // 4) Non-host -> 403
    const nonHostRes = await roomsRoute(
      makeJsonReq({ action: 'duel_start', code }, tok2),
    );
    expect(nonHostRes.status).toBe(403);

    // Attach case + seal
    const fullCase = buildFallbackCase({
      seed: 'DUEL-FLOW-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const caseSeal = sealCaseForServer(fullCase, code);
    await roomsRoute(
      makeJsonReq(
        {
          action: 'sync',
          code,
          room: {
            ...joinedRoom,
            activeCase: sanitizeCaseForClient(fullCase),
            caseSeal,
            updatedAt: Date.now() + 100,
          },
        },
        tok1,
      ),
    );

    // 5) Valid duel_start -> 200 countdown with playerIds = [p1, p2]
    const startRes = await roomsRoute(
      makeJsonReq({ action: 'duel_start', code }, tok1),
    );
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as {
      ok: boolean;
      room: {
        phase: string;
        duel: { status: string; playerIds: [string, string] };
      };
    };
    expect(startJson.ok).toBe(true);
    expect(startJson.room.phase).toBe('duel');
    expect(startJson.room.duel.status).toBe('countdown');
    expect(startJson.room.duel.playerIds).toEqual([p1, p2]);
  });

  it('duel_view isolates transcripts and duel_accuse finishes with winnerId + revealToken + votingClosed', async () => {
    const code = 'DLACCU';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();

    const duelRoom = createInitialRoomState({
      code,
      mode: 'duel',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsRoute(
      makeJsonReq({ action: 'create', code, room: duelRoom }),
    );
    const { roomToken: tok1 } = (await cr.json()) as { roomToken: string };

    const j2 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: tok2, room: joinedRoom } = (await j2.json()) as {
      roomToken: string;
      room: typeof duelRoom;
    };

    const fullCase = buildFallbackCase({
      seed: 'DUEL-ACC-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const caseSeal = sealCaseForServer(fullCase, code);
    await roomsRoute(
      makeJsonReq(
        {
          action: 'sync',
          code,
          room: {
            ...joinedRoom,
            activeCase: sanitizeCaseForClient(fullCase),
            caseSeal,
            updatedAt: Date.now() + 100,
          },
        },
        tok1,
      ),
    );

    const startRes = await roomsRoute(
      makeJsonReq({ action: 'duel_start', code }, tok1),
    );
    expect(startRes.status).toBe(200);

    // Move duel into running state by shifting startsAt past countdown
    const stored = await getStoredRoom(code, Date.now());
    const pastStart = Date.now() - DUEL_COUNTDOWN_MS - 1_000;
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          duel: {
            ...stored!.room.duel!,
            status: 'running',
            startsAt: pastStart,
            endsAt: pastStart + 180_000,
          },
        },
        duelPrivate: {
          nextSeq: 2,
          players: {
            ...stored!.duelPrivate?.players,
            [p1]: {
              ...(stored!.duelPrivate?.players[p1] ?? {
                transcript: [],
                questionsUsed: 0,
                wrongAccusations: 0,
                accusationCooldownUntil: 0,
                eliminated: false,
                forensicRequests: [],
                foundContradictionIds: [],
                lastSeenAt: Date.now(),
                solvedAtMs: null,
                seq: 1,
              }),
              transcript: [
                {
                  id: 'm-p1-secret',
                  playerId: p1,
                  playerName: 'سيف',
                  playerAvatar: DEFAULT_AVATAR_CONFIG,
                  suspectId: fullCase.suspects[0]!.id,
                  suspectName: fullCase.suspects[0]!.name,
                  question: 'سؤال سري للاعب الأول',
                  answer: 'إجابة سرية',
                  mode: 'scripted',
                  suspectExpression: 'neutral',
                  turnNumber: 1,
                  round: 1,
                  createdAt: Date.now(),
                },
              ],
            },
          },
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    // duel_view for p2 must NOT leak p1's private transcript
    const viewP2 = await roomsRoute(
      makeJsonReq({ action: 'duel_view', code }, tok2),
    );
    expect(viewP2.status).toBe(200);
    const viewP2Json = (await viewP2.json()) as {
      transcript: Array<{ question: string }>;
    };
    expect(viewP2Json.transcript).toEqual([]);
    expect(JSON.stringify(viewP2Json)).not.toContain('سؤال سري للاعب الأول');

    // duel_view for p1 returns p1's transcript
    const viewP1 = await roomsRoute(
      makeJsonReq({ action: 'duel_view', code }, tok1),
    );
    expect(viewP1.status).toBe(200);
    const viewP1Json = (await viewP1.json()) as {
      transcript: Array<{ question: string }>;
    };
    expect(viewP1Json.transcript).toHaveLength(1);

    // Correct accusation on first try -> finished + winnerId + revealToken + votingClosed
    const accRes = await roomsRoute(
      makeJsonReq(
        {
          action: 'duel_accuse',
          code,
          suspectId: fullCase.solution.culpritId,
        },
        tok1,
      ),
    );
    expect(accRes.status).toBe(200);
    const accJson = (await accRes.json()) as {
      ok: boolean;
      correct: boolean;
      revealToken: string | null;
      duel: { status: string; result?: { winnerId?: string } };
    };
    expect(accJson.ok).toBe(true);
    expect(accJson.correct).toBe(true);
    expect(accJson.duel.status).toBe('finished');
    expect(accJson.duel.result?.winnerId).toBe(p1);
    expect(accJson.revealToken).toBeTruthy();

    const afterStored = await getStoredRoom(code, Date.now());
    expect(afterStored?.votingClosed).toBe(true);
  });

  it('duel_forfeit awards opponent on self-forfeit, awards caller when opponent absent > 120s, and evaluateDuelTimeoutLazily closes expired duel', async () => {
    const code = 'DLFORF';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();

    const duelRoom = createInitialRoomState({
      code,
      mode: 'duel',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsRoute(
      makeJsonReq({ action: 'create', code, room: duelRoom }),
    );
    const { roomToken: tok1 } = (await cr.json()) as { roomToken: string };

    const j2 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: tok2, room: joinedRoom } = (await j2.json()) as {
      roomToken: string;
      room: typeof duelRoom;
    };

    const fullCase = buildFallbackCase({
      seed: 'DUEL-FORF-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    await roomsRoute(
      makeJsonReq(
        {
          action: 'sync',
          code,
          room: {
            ...joinedRoom,
            activeCase: sanitizeCaseForClient(fullCase),
            caseSeal: sealCaseForServer(fullCase, code),
            updatedAt: Date.now() + 100,
          },
        },
        tok1,
      ),
    );
    await roomsRoute(makeJsonReq({ action: 'duel_start', code }, tok1));

    // Self-forfeit by p1 -> p2 wins
    const forfeitSelf = await roomsRoute(
      makeJsonReq({ action: 'duel_forfeit', code }, tok1),
    );
    expect(forfeitSelf.status).toBe(200);
    const forfeitSelfJson = (await forfeitSelf.json()) as {
      duel: { status: string; result?: { winnerId?: string } };
      revealToken: string | null;
    };
    expect(forfeitSelfJson.duel.status).toBe('finished');
    expect(forfeitSelfJson.duel.result?.winnerId).toBe(p2);
    expect(forfeitSelfJson.revealToken).toBeTruthy();

    // Opponent absent > 120s scenario in a fresh duel room -> caller (p1) wins
    const codeAbsent = 'DLABSN';
    const roomAbs = createInitialRoomState({
      code: codeAbsent,
      mode: 'duel',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const crA = await roomsRoute(
      makeJsonReq({ action: 'create', code: codeAbsent, room: roomAbs }),
    );
    const { roomToken: tokA1 } = (await crA.json()) as { roomToken: string };
    const jA2 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code: codeAbsent,
        player: { id: p2, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { room: joinedA } = (await jA2.json()) as { room: typeof roomAbs };
    await roomsRoute(
      makeJsonReq(
        {
          action: 'sync',
          code: codeAbsent,
          room: {
            ...joinedA,
            activeCase: sanitizeCaseForClient(fullCase),
            caseSeal: sealCaseForServer(fullCase, codeAbsent),
            updatedAt: Date.now() + 100,
          },
        },
        tokA1,
      ),
    );
    await roomsRoute(makeJsonReq({ action: 'duel_start', code: codeAbsent }, tokA1));

    const storedA = await getStoredRoom(codeAbsent, Date.now());
    const staleSeenAt = Date.now() - DUEL_FORFEIT_ABSENT_MS - 10_000;
    await setStoredRoom(
      codeAbsent,
      {
        ...storedA!,
        room: {
          ...storedA!.room,
          duel: {
            ...storedA!.room.duel!,
            status: 'running',
            startsAt: Date.now() - 10_000,
            endsAt: Date.now() + 170_000,
          },
        },
        duelPrivate: {
          ...storedA!.duelPrivate!,
          players: {
            ...storedA!.duelPrivate!.players,
            [p2]: {
              ...storedA!.duelPrivate!.players[p2]!,
              lastSeenAt: staleSeenAt,
            },
          },
        },
      },
      Date.now(),
    );

    const forfeitAbsent = await roomsRoute(
      makeJsonReq({ action: 'duel_forfeit', code: codeAbsent }, tokA1),
    );
    expect(forfeitAbsent.status).toBe(200);
    const forfeitAbsentJson = (await forfeitAbsent.json()) as {
      duel: { status: string; result?: { winnerId?: string } };
    };
    expect(forfeitAbsentJson.duel.status).toBe('finished');
    expect(forfeitAbsentJson.duel.result?.winnerId).toBe(p1);

    // evaluateDuelTimeoutLazily after endsAt -> finished with reason='timeout'
    const storedForTimeout = await getStoredRoom(codeAbsent, Date.now());
    const runningEntry = {
      ...storedForTimeout!,
      room: {
        ...storedForTimeout!.room,
        duel: {
          ...storedForTimeout!.room.duel!,
          status: 'running' as const,
          result: undefined,
          startsAt: 1_000,
          endsAt: 2_000,
        },
      },
    };
    const evaluated = evaluateDuelTimeoutLazily(runningEntry, 5_000);
    expect(evaluated.room.duel?.status).toBe('finished');
    expect(evaluated.room.duel?.result?.reason).toBe('timeout');
    void tok2;
  });
});
