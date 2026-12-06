import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  applyHeartbeatSnapshot,
  createInitialRoomState,
  mergeServerSnapshot,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeBaseRoom(now = 10_000): RoomState {
  return createInitialRoomState({
    code: 'MRGROO',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now,
  });
}

describe('mergeServerSnapshot & monotonic heartbeat', () => {
  it('keeps the local case and phase when the server snapshot is still in lobby and older', () => {
    const c = sanitizeCaseForClient(
      buildFallbackCase({
        seed: 'MERGE-1',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
      }),
    );
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'case_briefing',
      activeCase: c,
      caseSeal: 'sealed-1',
      updatedAt: 20_000,
    };
    const server: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'lobby',
      activeCase: null,
      updatedAt: 15_000,
    };

    const merged = mergeServerSnapshot(local, server);
    expect(merged.phase).toBe('case_briefing');
    expect(merged.activeCase?.id).toBe(c.id);
    expect(merged.caseSeal).toBe('sealed-1');
  });

  it('accepts the server snapshot when it has the same activeCase id', () => {
    const c = sanitizeCaseForClient(
      buildFallbackCase({
        seed: 'MERGE-2',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
      }),
    );
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'case_briefing',
      activeCase: c,
      updatedAt: 20_000,
    };
    const server: RoomState = {
      ...local,
      phase: 'interrogation',
      updatedAt: 25_000,
    };

    const merged = mergeServerSnapshot(local, server);
    expect(merged.phase).toBe('interrogation');
    expect(merged.updatedAt).toBe(25_000);
  });

  it('never moves the phase backwards for the same case', () => {
    const c = sanitizeCaseForClient(
      buildFallbackCase({
        seed: 'MERGE-3',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
      }),
    );
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'interrogation',
      activeCase: c,
      updatedAt: 20_000,
    };
    const serverBehind: RoomState = {
      ...local,
      phase: 'case_briefing',
      updatedAt: 22_000,
    };

    const merged = mergeServerSnapshot(local, serverBehind);
    expect(merged.phase).toBe('interrogation');
  });

  it('takes players and presence from the server even when keeping the local case', () => {
    const c = sanitizeCaseForClient(
      buildFallbackCase({
        seed: 'MERGE-4',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
      }),
    );
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'case_briefing',
      activeCase: c,
      presence: { p1: 12_000 },
      updatedAt: 20_000,
    };
    const server: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'lobby',
      activeCase: null,
      players: [
        ...local.players,
        {
          id: 'p2',
          name: 'عمر',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          joinedAt: 15_000,
          expression: 'neutral',
        },
      ],
      presence: { p1: 18_000, p2: 18_500 },
      updatedAt: 18_500,
    };

    const merged = mergeServerSnapshot(local, server);
    expect(merged.activeCase?.id).toBe(c.id);
    expect(merged.players).toHaveLength(2);
    expect(merged.presence?.p2).toBe(18_500);
    expect(merged.presence?.p1).toBe(18_000);
  });

  it('does not request a full fetch when the server phase is behind', () => {
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'case_briefing',
      updatedAt: 20_000,
    };

    const res = applyHeartbeatSnapshot(local, {
      stateRev: {
        phase: 'lobby',
        updatedAt: 20_000,
      },
    });
    expect(res.needsFullFetch).toBe(false);
  });

  it('discards stale local activeCase (> 90s old) when server snapshot has no activeCase', () => {
    const c = sanitizeCaseForClient(
      buildFallbackCase({
        seed: 'MERGE-STALE',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
      }),
    );
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'interrogation',
      activeCase: c,
      caseSeal: 'sealed-stale',
      updatedAt: 20_000,
    };
    const server: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'lobby',
      activeCase: null,
      updatedAt: 15_000,
    };

    const merged = mergeServerSnapshot(local, server, {
      localSavedAt: 100_000,
      now: 100_000 + 95_000,
    });
    expect(merged.phase).toBe('lobby');
    expect(merged.activeCase).toBeNull();
  });

  it('adopts server interrogation when local snapshot is older than 90s and server is in interrogation', () => {
    const c = sanitizeCaseForClient(
      buildFallbackCase({
        seed: 'MERGE-OLD-INT',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
      }),
    );
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'case_briefing',
      activeCase: c,
      updatedAt: 20_000,
    };
    const server: RoomState = {
      ...makeBaseRoom(10_000),
      phase: 'interrogation',
      activeCase: c,
      updatedAt: 50_000,
    };

    const merged = mergeServerSnapshot(local, server, {
      localSavedAt: 100_000,
      now: 100_000 + 180_000, // 3 minutes old
    });
    expect(merged.phase).toBe('interrogation');
    expect(merged.activeCase?.id).toBe(c.id);
  });

  it('resolves settings by updatedAt and preserves higher caseNonce', () => {
    const local: RoomState = {
      ...makeBaseRoom(10_000),
      settings: {
        ...makeBaseRoom(10_000).settings,
        seed: 'NEW-SEED-LOCAL',
        suspectCount: 7,
      },
      caseNonce: 3,
      updatedAt: 50_000,
    };
    const server: RoomState = {
      ...makeBaseRoom(10_000),
      settings: {
        ...makeBaseRoom(10_000).settings,
        seed: 'OLD-SEED-SERVER',
        suspectCount: 5,
      },
      caseNonce: 1,
      updatedAt: 30_000,
    };

    const merged = mergeServerSnapshot(local, server, {
      localSavedAt: 99_000,
      now: 100_000,
    });
    expect(merged.settings.seed).toBe('NEW-SEED-LOCAL');
    expect(merged.settings.suspectCount).toBe(7);
    expect(merged.caseNonce).toBe(3);
  });
});
