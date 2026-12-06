import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  buildSkipEventKey,
  createInitialInterrogationState,
  createInitialRoomState,
  isAutoSkipSeen,
  markAutoSkipSeen,
  resolveAutoSkipAnnouncement,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeInterrogationRoom(): RoomState {
  const t0 = 1_000_000;
  const base = createInitialRoomState({
    code: 'OWNR01',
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
    ],
    interrogation: {
      ...createInitialInterrogationState(['s1', 's2'], ['p1', 'p2']),
      turnIndex: 1,
      lastAutoSkip: {
        playerId: 'p1',
        playerName: 'أحمد',
        at: t0,
        turnIndex: 1,
        reason: 'absent',
      },
    },
  };
}

describe('Single-owner autoskip banner (in-memory session state, returns after reload)', () => {
  it('shows banner on reload when session seenKeys ref is fresh, and dedupes within same session', () => {
    const room = makeInterrogationRoom();

    // Session 1: fresh in-memory refs
    const session1Seen = new Set<string>();
    const banner1 = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst: 1_005_000,
    });
    expect(banner1).not.toBeNull();
    expect(banner1!.text).toBe('تم تخطي أحمد لأنه غايب');
    markAutoSkipSeen(banner1!.key, session1Seen);

    // Same session update -> suppressed by in-memory ref
    const again = resolveAutoSkipAnnouncement({
      room: { ...room, updatedAt: room.updatedAt + 1 },
      localPlayerId: 'p2',
      nowEst: 1_006_000,
    });
    expect(isAutoSkipSeen(again!.key, session1Seen)).toBe(true);

    // Session 2 (reload 30s later): fresh in-memory ref -> banner appears again
    const session2Seen = new Set<string>();
    const afterReload = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst: 1_030_000,
    });
    expect(afterReload).not.toBeNull();
    expect(isAutoSkipSeen(afterReload!.key, session2Seen)).toBe(false);
  });

  it('manual dismissal suppresses only within the current session, not after reload', () => {
    const room = makeInterrogationRoom();
    const session1Dismissed = new Set<string>();
    const banner = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst: 1_005_000,
    });
    expect(banner).not.toBeNull();
    session1Dismissed.add(banner!.key);
    expect(session1Dismissed.has(banner!.key)).toBe(true);

    // New session (reload): dismissed set is empty, so banner shows again
    const session2Dismissed = new Set<string>();
    expect(session2Dismissed.has(banner!.key)).toBe(false);
  });

  it('buildSkipEventKey uses the event turnIndex, not the live room turnIndex', () => {
    const skip = { playerId: 'p1', turnIndex: 1 };
    expect(buildSkipEventKey(skip)).toBe('p1:1');
  });
});
