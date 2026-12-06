import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  AUTO_SKIP_BANNER_MAX_AGE_MS,
  createInitialInterrogationState,
  createInitialRoomState,
  isAutoSkipSeen,
  markAutoSkipSeen,
  resolveAutoSkipAnnouncement,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeInterrogationRoom(overrides?: Partial<RoomState>): RoomState {
  const t0 = 1_000_000;
  const base = createInitialRoomState({
    code: 'ANNCE1',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
    now: t0,
  });
  return {
    ...base,
    phase: 'interrogation',
    players: [
      base.players[0]!,
      {
        id: 'p2',
        name: 'باسم',
        avatar: DEFAULT_AVATAR_CONFIG,
        isHost: false,
        isReady: true,
        joinedAt: t0,
        expression: 'neutral',
      },
      {
        id: 'p3',
        name: 'كريم',
        avatar: DEFAULT_AVATAR_CONFIG,
        isHost: false,
        isReady: true,
        joinedAt: t0,
        expression: 'neutral',
      },
    ],
    interrogation: {
      ...createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2', 'p3']),
      turnIndex: 1,
      lastAutoSkip: {
        playerId: 'p1',
        playerName: 'أحمد',
        at: t0,
        turnIndex: 1,
        reason: 'absent',
      },
    },
    ...overrides,
  };
}

describe('resolveAutoSkipAnnouncement (room-wide skip banner)', () => {
  it('announces once per event when caller marks seen only upon display', () => {
    const room = makeInterrogationRoom();
    const seenKeys = new Set<string>();
    const nowEst = 1_005_000;

    const first = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst,
    });
    expect(first).not.toBeNull();
    expect(first!.persistent).toBe(false);
    expect(first!.text).toContain('تم تخطي أحمد لأنه غايب');
    expect(seenKeys.size).toBe(0);

    markAutoSkipSeen(first!.key, seenKeys);

    for (let i = 0; i < 4; i += 1) {
      const next = resolveAutoSkipAnnouncement({
        room: { ...room, updatedAt: room.updatedAt + i + 1 },
        localPlayerId: 'p2',
        nowEst: nowEst + i * 500,
      });
      expect(next).not.toBeNull();
      expect(isAutoSkipSeen(next!.key, seenKeys)).toBe(true);
    }
  });

  it('gives the skipped player a persistent self-notice naming the next turn holder', () => {
    const room = makeInterrogationRoom();
    const res = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p1',
      nowEst: 1_003_000,
    });
    expect(res).not.toBeNull();
    expect(res!.persistent).toBe(true);
    expect(res!.text).toContain('دورك اتخطى وانت غايب');
    expect(res!.text).toContain('باسم');
  });

  it('returns announcement on reload 60s after skip when still the latest transition', () => {
    const room = makeInterrogationRoom();
    const res = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p3',
      nowEst: 1_000_000 + 60_000,
    });
    expect(res).not.toBeNull();
    expect(res!.text).toContain('تم تخطي أحمد لأنه غايب');
  });

  it('drops announcement once a new question advances turnIndex or records a newer message', () => {
    const room = makeInterrogationRoom(); // lastAutoSkip.turnIndex = 1
    const afterAdvance: RoomState = {
      ...room,
      interrogation: { ...room.interrogation!, turnIndex: 2 },
    };
    expect(
      resolveAutoSkipAnnouncement({
        room: afterAdvance,
        localPlayerId: 'p2',
        nowEst: 1_006_000,
      }),
    ).toBeNull();

    const afterNewMsg: RoomState = {
      ...room,
      interrogation: {
        ...room.interrogation!,
        messages: [
          {
            id: 'm1',
            round: 1,
            turnNumber: 2,
            playerId: 'p2',
            playerName: 'باسم',
            playerAvatar: room.players[1]!.avatar,
            suspectId: 's1',
            suspectName: 'مشتبه',
            question: 'سؤال',
            answer: 'جواب',
            suspectExpression: 'neutral',
            mode: 'offline_scripted',
            createdAt: 1_005_000,
          },
        ],
      },
    };
    expect(
      resolveAutoSkipAnnouncement({
        room: afterNewMsg,
        localPlayerId: 'p2',
        nowEst: 1_006_000,
      }),
    ).toBeNull();
  });

  it('drops announcement after 10 minutes without mutating seenKeys', () => {
    const room = makeInterrogationRoom();
    const seenKeys = new Set<string>();
    const res = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p3',
      nowEst: 1_000_000 + AUTO_SKIP_BANNER_MAX_AGE_MS + 1,
    });
    expect(res).toBeNull();
    expect(seenKeys.size).toBe(0);
  });

  it('returns null in single_phone mode and differentiates manual skips', () => {
    const spRoom = makeInterrogationRoom();
    spRoom.settings.mode = 'single_phone';
    expect(
      resolveAutoSkipAnnouncement({
        room: spRoom,
        localPlayerId: 'p1',
        nowEst: 1_001_000,
      }),
    ).toBeNull();

    const manualRoom = makeInterrogationRoom();
    manualRoom.interrogation!.lastAutoSkip!.reason = 'manual';
    const manualRes = resolveAutoSkipAnnouncement({
      room: manualRoom,
      localPlayerId: 'p3',
      nowEst: 1_001_000,
    });
    expect(manualRes?.text).toContain('اتخطى دور أحمد');
    expect(manualRes?.text).not.toContain('غايب');
  });

  it('key stays stable within the same turn transition', () => {
    const room = makeInterrogationRoom(); // lastAutoSkip.turnIndex = 1
    const first = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst: 1_005_000,
    });
    const second = resolveAutoSkipAnnouncement({
      room: { ...room, updatedAt: room.updatedAt + 1 },
      localPlayerId: 'p2',
      nowEst: 1_006_000,
    });
    expect(second?.key).toBe(first?.key);
    expect(second?.key).toBe('p1:1');
  });
});
