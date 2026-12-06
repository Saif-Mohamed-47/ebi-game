import { describe, expect, it, vi } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  mergeBroadcastRoom,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeRoom(caseSeed: string, phase: RoomState['phase']): RoomState {
  const c = sanitizeCaseForClient(
    buildFallbackCase({
      seed: caseSeed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    }),
  );
  const base = createInitialRoomState({
    code: 'BRDM01',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: 100_000,
  });
  return {
    ...base,
    phase,
    activeCase: c,
    interrogation: createInitialInterrogationState(
      c.suspects.map((s) => s.id),
      ['p1'],
    ),
  };
}

describe('Batch 1: mergeBroadcastRoom', () => {
  it('ignores backward lobby broadcast when local is in interrogation for the same case', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const local = makeRoom('BRD-1', 'interrogation');
      const incoming: RoomState = {
        ...local,
        phase: 'lobby',
        updatedAt: local.updatedAt + 500,
      };
      const merged = mergeBroadcastRoom(local, incoming, 200_000);
      expect(merged.phase).toBe('interrogation');
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('upgrades phase from interrogation to voting for the same case', () => {
    const local = makeRoom('BRD-2', 'interrogation');
    const incoming: RoomState = {
      ...local,
      phase: 'voting',
      updatedAt: local.updatedAt + 500,
    };
    const merged = mergeBroadcastRoom(local, incoming, 200_000);
    expect(merged.phase).toBe('voting');
  });

  it('adopts incoming state when activeCase changes to a new case', () => {
    const local = makeRoom('BRD-OLD', 'interrogation');
    const incoming = makeRoom('BRD-NEW', 'case_briefing');
    const merged = mergeBroadcastRoom(local, incoming, 200_000);
    expect(merged.activeCase?.id).toBe(incoming.activeCase?.id);
    expect(merged.phase).toBe('case_briefing');
  });
});
