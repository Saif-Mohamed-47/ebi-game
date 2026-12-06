import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as interrogateRoute } from '@/app/api/interrogate/route';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  PRESENCE_ABSENT_MS,
  applyHeartbeatSnapshot,
  applyTurnSkippedEvent,
  autoSkipAbsentTurnHolder,
  buildSkipEventKey,
  createInitialInterrogationState,
  createInitialRoomState,
  getCurrentTurnPlayer,
  resolveTurnState,
  shouldAnnounceAutoSkip,
} from '@/lib/room-state';
import { setStoredRoom } from '@/lib/security/room-store';
import { issueRoomSessionToken } from '@/lib/security/server-vault';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.80'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Post-Playtest Batch B: Auto-Skip Absent Turn Holder', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('autoSkipAbsentTurnHolder skips absent slot holder only when online and at least one player is connected', () => {
    const t0 = 1_000_000;
    const base = createInitialRoomState({
      code: 'ASKIP1',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      players: [
        base.players[0]!,
        { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0 + 10, expression: 'neutral' },
        { id: 'p3', name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0 + 20, expression: 'neutral' },
      ],
      presence: {
        p1: t0,
        p2: t0 + PRESENCE_ABSENT_MS,
        p3: t0 + PRESENCE_ABSENT_MS,
      },
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2', 'p3']),
    };

    // Not absent yet at t0 + 1000
    expect(autoSkipAbsentTurnHolder(room, t0 + 1000).skipped).toBe(false);

    // At t0 + PRESENCE_ABSENT_MS + 1000, p1 is absent while p2 & p3 are connected
    const res = autoSkipAbsentTurnHolder(room, t0 + PRESENCE_ABSENT_MS + 1000);
    expect(res.skipped).toBe(true);
    expect(res.skippedPlayer?.id).toBe('p1');
    expect(res.room.interrogation?.turnIndex).toBe(1);
    expect(res.room.interrogation?.lastAutoSkip).toMatchObject({
      playerId: 'p1',
      playerName: 'أحمد',
      at: t0 + PRESENCE_ABSENT_MS + 1000,
      turnIndex: 1,
      roundNumber: 1,
    });
    expect(getCurrentTurnPlayer(res.room, t0 + PRESENCE_ABSENT_MS + 1000)?.id).toBe('p2');

    // Single phone never auto-skips
    const singlePhoneRoom: RoomState = {
      ...room,
      settings: { ...room.settings, mode: 'single_phone' },
    };
    expect(autoSkipAbsentTurnHolder(singlePhoneRoom, t0 + PRESENCE_ABSENT_MS + 1000).skipped).toBe(false);

    // All absent does not auto-skip
    const allAbsent = autoSkipAbsentTurnHolder(room, t0 + PRESENCE_ABSENT_MS * 3);
    expect(allAbsent.skipped).toBe(false);
  });

  it('auto-skips absent turn holder during heartbeat and GET /api/rooms so connected player can interrogate immediately', async () => {
    const t0 = 5_000_000;
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const code = 'ASKIPB';
      const p1 = generatePlayerUuid();
      const p2 = generatePlayerUuid();
      const p3 = generatePlayerUuid();

      const fullCase = buildFallbackCase({
        seed: 'AUTO-SKIP-2',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
      });
      const clientCase = sanitizeCaseForClient(fullCase);
      const caseSeal = sealCaseForServer(fullCase, code);

      let room = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: p1, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
        now: t0,
      });
      const cr = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room }),
      );
      const { roomToken: t1 } = (await cr.json()) as { roomToken: string };

      const j2 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: p2, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { roomToken: t2 } = (await j2.json()) as { roomToken: string };

      const j3 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: p3, name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { room: r3, roomToken: t3 } = (await j3.json()) as {
        room: RoomState;
        roomToken: string;
      };
      room = r3;

      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'sync',
          code,
          roomToken: t1,
          room: {
            ...room,
            phase: 'interrogation',
            activeCase: clientCase,
            caseSeal,
            interrogation: createInitialInterrogationState(
              fullCase.suspects.map((s) => s.id),
              [p1, p2, p3],
            ),
            updatedAt: t0 + 100,
          },
        }),
      );

      // Advance time past PRESENCE_ABSENT_MS; p2 & p3 heartbeat while p1 goes dark
      dateSpy.mockReturnValue(t0 + PRESENCE_ABSENT_MS + 5_000);
      const hb2Res = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: t2,
        }),
      );
      expect(hb2Res.status).toBe(200);
      const hb2Payload = (await hb2Res.json()) as {
        activeCase?: unknown;
        lastAutoSkip?: { playerId: string; playerName: string; at: number } | null;
        stateRev?: {
          turnIndex: number;
          roundNumber: number;
          lastAutoSkipAt: number | null;
        };
      };
      expect(hb2Payload.activeCase).toBeUndefined();
      expect(hb2Payload.stateRev?.turnIndex).toBe(1);
      expect(hb2Payload.lastAutoSkip?.playerName).toBe('أحمد');
      expect(hb2Payload.stateRev?.lastAutoSkipAt).toBe(t0 + PRESENCE_ABSENT_MS + 5_000);

      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: t3,
        }),
      );

      const getRes = await getRoomsRoute(
        new NextRequest(`http://localhost/api/rooms?code=${code}`, {
          method: 'GET',
          headers: {
            'x-ebi-room-token': t2,
            'x-forwarded-for': '198.51.100.80',
          },
        }),
      );
      expect(getRes.status).toBe(200);
      const getPayload = (await getRes.json()) as { room: RoomState };
      expect(getPayload.room.interrogation?.turnIndex).toBe(1);
      expect(getPayload.room.interrogation?.lastAutoSkip?.playerId).toBe(p1);

      // Now p2 can interrogate on turnIndex=1
      const intRes = await interrogateRoute(
        makeJsonReq('http://localhost/api/interrogate', {
          roomCode: code,
          roomToken: t2,
          caseId: fullCase.id,
          caseSeal,
          suspectId: fullCase.suspects[0]!.id,
          question: 'كنت فين ساعة الحادث؟',
          playerId: p2,
          playerName: 'باسم',
          expectedTurnIndex: 1,
          forceOffline: true,
        }),
      );
      expect(intRes.status).toBe(200);
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('applyHeartbeatSnapshot applies monotonic turnIndex/roundNumber, ignores stale turnIndex, preserves presence/turnOrder, and shouldAnnounceAutoSkip deduplicates', () => {
    const t0 = 1_000_000;
    const base = createInitialRoomState({
      code: 'HBSNAP',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      players: [
        base.players[0]!,
        { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0 + 10, expression: 'neutral' },
      ],
      presence: { p1: t0, p2: t0 },
      interrogation: {
        ...createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2']),
        turnIndex: 1,
        roundNumber: 1,
      },
    };

    const forward = applyHeartbeatSnapshot(room, {
      presence: { p2: t0 + 10_000 },
      lastAutoSkip: { playerId: 'p1', playerName: 'أحمد', at: t0 + 10_000 },
      stateRev: {
        turnIndex: 2,
        roundNumber: 2,
        lastAutoSkipAt: t0 + 10_000,
      },
    });
    expect(forward.needsFullFetch).toBe(true);
    expect(forward.room.interrogation?.turnIndex).toBe(2);
    expect(forward.room.interrogation?.roundNumber).toBe(2);
    expect(forward.room.interrogation?.turnOrder).toEqual(['p1', 'p2']);
    expect(forward.room.presence?.p1).toBe(t0);
    expect(forward.room.presence?.p2).toBe(t0 + 10_000);

    // Stale lower turnIndex must be ignored
    const stale = applyHeartbeatSnapshot(forward.room, {
      stateRev: { turnIndex: 0, roundNumber: 1 },
    });
    expect(stale.room.interrogation?.turnIndex).toBe(2);
    expect(stale.room.interrogation?.roundNumber).toBe(2);

    // shouldAnnounceAutoSkip
    expect(shouldAnnounceAutoSkip(0, t0 + 10_000, 'p1')).toBe(true);
    expect(shouldAnnounceAutoSkip(t0 + 10_000, t0 + 10_000, 'p1')).toBe(false);
    expect(shouldAnnounceAutoSkip(t0 + 12_000, t0 + 10_000, 'p2')).toBe(false);
    expect(shouldAnnounceAutoSkip(0, null, 'p1')).toBe(false);
  });

  it('Batch G: skips absent player even when room.phase="case_briefing" if activeCase+interrogation exist, and resolves turnState', () => {
    const t0 = 2_000_000;
    const base = createInitialRoomState({
      code: 'BRFINT',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const full = buildFallbackCase({
      seed: 'GSKIP-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const room: RoomState = {
      ...base,
      phase: 'case_briefing',
      activeCase: sanitizeCaseForClient(full),
      players: [
        base.players[0]!,
        { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0, expression: 'neutral' },
      ],
      presence: { p1: t0, p2: t0 + 16_000 },
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2']),
    };

    const turnState = resolveTurnState(room, t0 + 16_000);
    expect(turnState.slotPlayerId).toBe('p1');
    expect(turnState.activePlayerId).toBe('p2');
    expect(turnState.canAutoSkip).toBe(true);

    const skipped = autoSkipAbsentTurnHolder(room, t0 + 16_000);
    expect(skipped.skipped).toBe(true);
    expect(skipped.skippedPlayer?.id).toBe('p1');
  });

  it('Batch G: away, hidden >= 20s, and leave in interrogation mark presenceState instead of removing player and trigger skip', async () => {
    const t0 = Date.now();
    const code = 'GSIGNA';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const full = buildFallbackCase({
      seed: 'GSIG-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const base = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: p1, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      activeCase: sanitizeCaseForClient(full),
      players: [
        base.players[0]!,
        { id: p2, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0, expression: 'neutral' },
      ],
      presence: { [p1]: t0, [p2]: t0 },
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], [p1, p2]),
    };
    await setStoredRoom(
      code,
      { room, lastTouched: t0, votingStartedAt: null, votingClosed: false },
      t0,
    );
    const t1 = issueRoomSessionToken({ roomCode: code, playerId: p1, isHost: true });
    const t2 = issueRoomSessionToken({ roomCode: code, playerId: p2, isHost: false });

    // 1) p1 sends hiddenDurationMs >= 20s in heartbeat -> marked away & skipped
    const hbRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'heartbeat',
        code,
        roomToken: t1,
        hiddenDurationMs: 21_000,
      }),
    );
    expect(hbRes.status).toBe(200);
    const hbJson = (await hbRes.json()) as { skipped?: boolean; turnIndex?: number };
    expect(hbJson.skipped).toBe(true);
    expect(hbJson.turnIndex).toBe(1);

    // 2) p2 sends leave in interrogation -> kept in players with presenceState='gone' & skipped
    const leaveRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'leave',
        code,
        roomToken: t2,
        playerId: p2,
        reason: 'presence',
      }),
    );
    expect(leaveRes.status).toBe(200);
    const leaveJson = (await leaveRes.json()) as { room: RoomState };
    expect(leaveJson.room.players).toHaveLength(2);
    expect(leaveJson.room.presenceState?.[p2]?.state).toBe('gone');

    // 3) tick action evaluates without error
    const tickRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'tick',
        code,
        roomToken: t1,
      }),
    );
    expect(tickRes.status).toBe(200);
  });

  it('Retest-6 Batch 2: buildSkipEventKey & applyTurnSkippedEvent dedupe by (playerId, turnIndex) and broadcast via server GET', async () => {
    const k1 = buildSkipEventKey({ playerId: 'p1', turnIndex: 1 });
    const k2 = buildSkipEventKey({ playerId: 'p1', turnIndex: 1 });
    const k3 = buildSkipEventKey({ playerId: 'p1', turnIndex: 2 });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);

    const t0 = 5_000_000;
    const base = createInitialRoomState({
      code: 'DEDUPK',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      players: [
        base.players[0]!,
        { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0, expression: 'neutral' },
      ],
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2']),
    };

    const first = applyTurnSkippedEvent(room, {
      playerId: 'p1',
      playerName: 'أحمد',
      at: t0 + 1000,
      turnIndex: 1,
      reason: 'absent',
    });
    expect(first.applied).toBe(true);

    // Same (p1, turnIndex=1) even with newer `at` MUST NOT re-apply
    const dupNewerAt = applyTurnSkippedEvent(first.room, {
      playerId: 'p1',
      playerName: 'أحمد',
      at: t0 + 5000,
      turnIndex: 1,
      reason: 'absent',
    });
    expect(dupNewerAt.applied).toBe(false);

    // Higher turnIndex applies cleanly
    const nextTurn = applyTurnSkippedEvent(first.room, {
      playerId: 'p1',
      playerName: 'أحمد',
      at: t0 + 9000,
      turnIndex: 3,
      reason: 'absent',
    });
    expect(nextTurn.applied).toBe(true);
    expect(nextTurn.room.interrogation?.turnIndex).toBe(3);

    // Server propagation: p2 heartbeat triggers skip; p1 GET receives matching lastAutoSkip
    const code = 'PROPAG';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const now = Date.now();
    const full = buildFallbackCase({
      seed: 'PROP-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const r2: RoomState = {
      ...createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: p1, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
        now: now - 20_000,
      }),
      phase: 'interrogation',
      activeCase: sanitizeCaseForClient(full),
      players: [
        { id: p1, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG, isHost: true, isReady: true, joinedAt: now - 20_000, expression: 'neutral' },
        { id: p2, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: now - 20_000, expression: 'neutral' },
      ],
      presence: { [p1]: now - 20_000, [p2]: now },
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], [p1, p2]),
    };
    await setStoredRoom(
      code,
      { room: r2, lastTouched: now, votingStartedAt: null, votingClosed: false },
      now,
    );
    const t1 = issueRoomSessionToken({ roomCode: code, playerId: p1, isHost: true });
    const t2 = issueRoomSessionToken({ roomCode: code, playerId: p2, isHost: false });

    const hb2 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'heartbeat',
        code,
        roomToken: t2,
      }),
    );
    const hb2Json = (await hb2.json()) as {
      skipped?: boolean;
      turnIndex?: number;
      lastAutoSkip?: { at: number; playerId: string };
    };
    expect(hb2Json.skipped).toBe(true);
    expect(hb2Json.turnIndex).toBe(1);

    const get1 = await getRoomsRoute(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': t1 },
      }),
    );
    expect(get1.status).toBe(200);
    const get1Json = (await get1.json()) as { room: RoomState };
    expect(get1Json.room.interrogation?.lastAutoSkip?.at).toBe(hb2Json.lastAutoSkip?.at);
    expect(get1Json.room.interrogation?.turnIndex).toBe(1);
  });
});
