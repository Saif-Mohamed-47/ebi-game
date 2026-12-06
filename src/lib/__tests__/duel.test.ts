import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as interrogateRoute } from '@/app/api/interrogate/route';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  DUEL_MAX_WRONG,
  DUEL_ROUND2_MS,
  DUEL_ROUND3_MS,
  DUEL_TIME_LIMIT_MS,
  compareDuelOutcomes,
  computeDuelUnlockedClueRound,
  createInitialDuelState,
  evaluateDuelTimeoutLazily,
  finalizeDuel,
  toPublicDuel,
} from '@/lib/duel/duel-engine';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, type StoredRoomEntry } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.88'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Batch 4: 1vs1 Duel Engine & Leak Isolation', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('duel-engine: countdown/running/finished, time-gated clues, tie-breaker, idempotent finalize, and timeout', () => {
    const t0 = 1_000_000;
    const { duel, duelPrivate } = createInitialDuelState(['p1', 'p2'], t0);
    expect(toPublicDuel(duel, t0 + 1000).status).toBe('countdown');
    expect(toPublicDuel(duel, duel.startsAt + 100).status).toBe('running');
    expect(toPublicDuel(duel, duel.endsAt + 1).status).toBe('finished');

    expect(computeDuelUnlockedClueRound(duel.startsAt, duel.startsAt + 1000)).toBe(1);
    expect(computeDuelUnlockedClueRound(duel.startsAt, duel.startsAt + DUEL_ROUND2_MS)).toBe(2);
    expect(computeDuelUnlockedClueRound(duel.startsAt, duel.startsAt + DUEL_ROUND3_MS)).toBe(3);

    expect(
      compareDuelOutcomes(
        { playerId: 'p1', solvedAtMs: 5000, wrongAccusations: 0, questionsUsed: 3, seq: 1 },
        { playerId: 'p2', solvedAtMs: 7000, wrongAccusations: 0, questionsUsed: 2, seq: 2 },
      ),
    ).toBeLessThan(0);

    const entry: StoredRoomEntry = {
      room: {
        ...createInitialRoomState({
          code: 'DUELEN',
          mode: 'duel',
          hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
          now: t0,
        }),
        phase: 'duel',
        duel,
      },
      duelPrivate,
      lastTouched: t0,
      votingStartedAt: null,
      votingClosed: false,
    };

    const fin1 = finalizeDuel(entry, 'correct_first', 'p1', duel.startsAt + 10_000);
    expect(fin1.alreadyFinished).toBe(false);
    expect(fin1.entry.room.duel?.result?.winnerId).toBe('p1');

    // Idempotent second finalize
    const fin2 = finalizeDuel(fin1.entry, 'correct_first', 'p2', duel.startsAt + 12_000);
    expect(fin2.alreadyFinished).toBe(true);
    expect(fin2.entry.room.duel?.result?.winnerId).toBe('p1');

    // Lazy timeout
    const timedOut = evaluateDuelTimeoutLazily(entry, duel.startsAt + DUEL_TIME_LIMIT_MS + 1);
    expect(timedOut.room.duel?.status).toBe('finished');
    expect(timedOut.room.duel?.result?.reason).toBe('timeout');
  });

  it('duel API: enforces 2-player cap, isolates transcripts, blocks host sync duel mutation, and closes on first correct accusation', async () => {
    const code = 'DUELAP';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const p3 = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'duel',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: hostRoom }),
    );
    const { roomToken: tok1 } = (await cr.json()) as { roomToken: string };

    const j2 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: p2, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(j2.status).toBe(200);
    const { roomToken: tok2, room: joinedRoom } = (await j2.json()) as {
      roomToken: string;
      room: typeof hostRoom;
    };

    // 3rd player rejected in duel mode
    const j3 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: p3, name: 'متسلل', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(j3.status).toBe(409);

    const fullCase = buildFallbackCase({
      seed: 'DUEL-CASE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const caseSeal = sealCaseForServer(fullCase, code);

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: tok1,
        room: {
          ...joinedRoom,
          activeCase: sanitizeCaseForClient(fullCase),
          caseSeal,
          updatedAt: Date.now() + 100,
        },
      }),
    );

    const startRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'duel_start',
        code,
        roomToken: tok1,
      }),
    );
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as {
      room: { duel: { startsAt: number } };
    };

    // Host sync cannot overwrite duel state
    const spoofSync = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: tok1,
        room: {
          ...joinedRoom,
          phase: 'duel',
          duel: {
            status: 'finished',
            playerIds: [p1, p2],
            startsAt: 0,
            endsAt: 0,
            result: { winnerId: p1, reason: 'correct_first', finishedAt: 1, outcomes: [] },
          },
          updatedAt: Date.now() + 200,
        },
      }),
    );
    const spoofJson = (await spoofSync.json()) as { room: { duel: { status: string } } };
    expect(spoofJson.room.duel.status).not.toBe('finished');

    // Advance past 5s countdown using Date.now spy? Instead test after 6s:
    const realNow = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(startJson.room.duel.startsAt + 1_000);
    try {
      const secretQuestionP2 = 'سؤال سري خاص باللاعب التاني فقط';
      const askP2 = await interrogateRoute(
        makeJsonReq('http://localhost/api/interrogate', {
          roomCode: code,
          roomToken: tok2,
          caseId: fullCase.id,
          caseSeal,
          suspectId: fullCase.suspects[0].id,
          question: secretQuestionP2,
          forceOffline: true,
        }),
      );
      expect(askP2.status).toBe(200);

      // Player 1's duel_view must NEVER contain Player 2's question!
      const viewP1 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'duel_view',
          code,
          roomToken: tok1,
        }),
      );
      const viewP1Text = await viewP1.text();
      expect(viewP1Text).not.toContain(secretQuestionP2);

      // Wrong accusation by P2 -> wrongAccusations = 1
      const innocent = fullCase.suspects.find((s) => !s.isCulprit)!;
      const wrongAcc = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'duel_accuse',
          code,
          roomToken: tok2,
          suspectId: innocent.id,
        }),
      );
      expect(wrongAcc.status).toBe(200);
      const wrongJson = (await wrongAcc.json()) as { correct: boolean; wrongAccusations: number };
      expect(wrongJson.correct).toBe(false);
      expect(wrongJson.wrongAccusations).toBe(1);
      expect(DUEL_MAX_WRONG).toBe(2);

      // Correct accusation by P1 -> closes duel immediately
      const rightAcc = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'duel_accuse',
          code,
          roomToken: tok1,
          suspectId: fullCase.solution.culpritId,
        }),
      );
      expect(rightAcc.status).toBe(200);
      const rightJson = (await rightAcc.json()) as {
        correct: boolean;
        duel: { status: string; result?: { winnerId: string } };
      };
      expect(rightJson.correct).toBe(true);
      expect(rightJson.duel.status).toBe('finished');
      expect(rightJson.duel.result?.winnerId).toBe(p1);

      // Late accusation by P2 -> 409
      const lateAcc = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'duel_accuse',
          code,
          roomToken: tok2,
          suspectId: fullCase.solution.culpritId,
        }),
      );
      expect(lateAcc.status).toBe(409);
    } finally {
      spy.mockRestore();
      expect(realNow).toBeGreaterThan(0);
    }
  });

  it('rejects mode changes via update_settings, rejects duel_start on online room, and preserves mode on sync', async () => {
    const code = 'DLKABC';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const baseCase = buildFallbackCase({
      seed: 'duel-lock-seed',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const publicCase = sanitizeCaseForClient(baseCase);
    const seal = sealCaseForServer(baseCase, code);

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: {
        id: p1,
        name: 'عمر',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
    });
    const crRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'create',
        code,
        room: hostRoom,
      }),
    );
    expect(crRes.status).toBe(200);
    const crJson = (await crRes.json()) as {
      room: Record<string, unknown>;
      roomToken: string;
    };
    const tok1 = crJson.roomToken;

    const joinRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: p2, name: 'ريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(joinRes.status).toBe(200);

    // 1. update_settings cannot change mode
    const updRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'update_settings',
        code,
        roomToken: tok1,
        settings: { mode: 'duel' },
      }),
    );
    expect(updRes.status).toBe(400);
    const updJson = (await updRes.json()) as { code?: string };
    expect(updJson.code).toBe('mode_locked');

    // 2. sync cannot overwrite mode
    const syncRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: tok1,
        room: {
          ...crJson.room,
          settings: {
            ...(crJson.room.settings as Record<string, unknown>),
            mode: 'duel',
          },
          activeCase: publicCase,
          caseSeal: seal,
        },
      }),
    );
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      room: { settings: { mode: string } };
    };
    expect(syncJson.room.settings.mode).toBe('online');

    // 3. duel_start rejected on online room
    const dsRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'duel_start',
        code,
        roomToken: tok1,
      }),
    );
    expect(dsRes.status).toBe(400);
    const dsJson = (await dsRes.json()) as { code?: string };
    expect(dsJson.code).toBe('mode_not_duel');
  });
});
