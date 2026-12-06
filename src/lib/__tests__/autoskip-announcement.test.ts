import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  AUTO_SKIP_BANNER_WINDOW_MS,
  createInitialInterrogationState,
  createInitialRoomState,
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
        reason: 'absent',
      },
    },
    ...overrides,
  };
}

describe('resolveAutoSkipAnnouncement (room-wide skip banner)', () => {
  it('announces once per (playerId, turnIndex) across 5 room updates for non-skipped players', () => {
    const room = makeInterrogationRoom();
    const seenKeys = new Set<string>();
    const nowEst = 1_005_000;

    const first = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst,
      seenKeys,
    });
    expect(first).not.toBeNull();
    expect(first!.persistent).toBe(false);
    expect(first!.text).toContain('تم تخطي أحمد لأنه غايب');

    for (let i = 0; i < 4; i += 1) {
      expect(
        resolveAutoSkipAnnouncement({
          room: { ...room, updatedAt: room.updatedAt + i + 1 },
          localPlayerId: 'p2',
          nowEst: nowEst + i * 500,
          seenKeys,
        }),
      ).toBeNull();
    }
  });

  it('gives the skipped player a persistent self-notice naming the next turn holder', () => {
    const room = makeInterrogationRoom();
    const res = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p1',
      nowEst: 1_003_000,
      seenKeys: new Set<string>(),
    });
    expect(res).not.toBeNull();
    expect(res!.persistent).toBe(true);
    expect(res!.text).toContain('دورك اتخطى وانت غايب');
    expect(res!.text).toContain('باسم');
  });

  it('suppresses stale events older than 12s (server clock) and marks them seen', () => {
    const room = makeInterrogationRoom();
    const seenKeys = new Set<string>();
    const res = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p3',
      nowEst: 1_000_000 + AUTO_SKIP_BANNER_WINDOW_MS + 1,
      seenKeys,
    });
    expect(res).toBeNull();
    expect(seenKeys.has('p1:1')).toBe(true);
  });

  it('returns null in single_phone mode and differentiates manual skips', () => {
    const spRoom = makeInterrogationRoom();
    spRoom.settings.mode = 'single_phone';
    expect(
      resolveAutoSkipAnnouncement({
        room: spRoom,
        localPlayerId: 'p1',
        nowEst: 1_001_000,
        seenKeys: new Set<string>(),
      }),
    ).toBeNull();

    const manualRoom = makeInterrogationRoom();
    manualRoom.interrogation!.lastAutoSkip!.reason = 'manual';
    const manualRes = resolveAutoSkipAnnouncement({
      room: manualRoom,
      localPlayerId: 'p3',
      nowEst: 1_001_000,
      seenKeys: new Set<string>(),
    });
    expect(manualRes?.text).toContain('اتخطى دور أحمد');
    expect(manualRes?.text).not.toContain('غايب');
  });
});
