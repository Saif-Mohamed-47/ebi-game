import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  buildSkipEventKey,
  createInitialInterrogationState,
  createInitialRoomState,
  markAutoSkipSeen,
  resolveAutoSkipAnnouncement,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeFakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    dump: () => map,
  };
}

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

describe('Single-owner autoskip banner & stable skip key', () => {
  it('child consumer cannot eat the parent banner (child runs first)', () => {
    const room = makeInterrogationRoom();
    const storage = makeFakeStorage();
    const storageKey = `ebi_skip_seen_v2_${room.code}_p2`;

    // child: only renders persistent notices, must not write anything
    const childSeen = new Set<string>();
    const childAnnouncement = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst: 1_005_000,
    });
    if (childAnnouncement?.persistent) {
      markAutoSkipSeen(childAnnouncement.key, childSeen);
    }
    expect(storage.getItem(storageKey)).toBeNull();

    // parent: reads empty storage, resolves, renders, then marks
    const parentSeen = new Set<string>();
    const raw = storage.getItem(storageKey);
    if (raw) {
      for (const k of JSON.parse(raw) as string[]) parentSeen.add(k);
    }
    const banner = resolveAutoSkipAnnouncement({
      room,
      localPlayerId: 'p2',
      nowEst: 1_005_000,
    });
    expect(banner).not.toBeNull();
    expect(banner!.text).toBe('تم تخطي أحمد لأنه غايب');
    markAutoSkipSeen(banner!.key, parentSeen);
    storage.setItem(storageKey, JSON.stringify([...parentSeen]));

    // second room update: no duplicate
    const again = resolveAutoSkipAnnouncement({
      room: { ...room, updatedAt: room.updatedAt + 1 },
      localPlayerId: 'p2',
      nowEst: 1_006_000,
    });
    expect(parentSeen.has(again!.key)).toBe(true);
  });

  it('buildSkipEventKey uses the event turnIndex, not the live room turnIndex', () => {
    const skip = { playerId: 'p1', turnIndex: 1 };
    expect(buildSkipEventKey(skip)).toBe('p1:1');
  });
});
