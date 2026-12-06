import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  resolveRenderPhase,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeBaseRoom(): RoomState {
  return createInitialRoomState({
    code: 'RNDR01',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: 100_000,
  });
}

describe('Batch 1: resolveRenderPhase', () => {
  const c = sanitizeCaseForClient(
    buildFallbackCase({
      seed: 'RENDER-PHASE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    }),
  );

  it('resolves lobby + activeCase + interrogation to interrogation', () => {
    const room: RoomState = {
      ...makeBaseRoom(),
      phase: 'lobby',
      activeCase: c,
      interrogation: createInitialInterrogationState(
        c.suspects.map((s) => s.id),
        ['p1'],
      ),
    };
    expect(resolveRenderPhase(room)).toBe('interrogation');
  });

  it('resolves case_briefing + activeCase + interrogation to interrogation', () => {
    const room: RoomState = {
      ...makeBaseRoom(),
      phase: 'case_briefing',
      activeCase: c,
      interrogation: createInitialInterrogationState(
        c.suspects.map((s) => s.id),
        ['p1'],
      ),
    };
    expect(resolveRenderPhase(room)).toBe('interrogation');
  });

  it('keeps lobby without interrogation as lobby', () => {
    const room = makeBaseRoom();
    expect(resolveRenderPhase(room)).toBe('lobby');
  });

  it('keeps voting and reveal unchanged', () => {
    const votingRoom: RoomState = {
      ...makeBaseRoom(),
      phase: 'voting',
      activeCase: c,
      interrogation: createInitialInterrogationState(
        c.suspects.map((s) => s.id),
        ['p1'],
      ),
    };
    expect(resolveRenderPhase(votingRoom)).toBe('voting');

    const revealRoom: RoomState = {
      ...votingRoom,
      phase: 'reveal',
    };
    expect(resolveRenderPhase(revealRoom)).toBe('reveal');
  });

  it('keeps duel mode on case_briefing even when activeCase is present', () => {
    const room: RoomState = {
      ...makeBaseRoom(),
      settings: {
        ...makeBaseRoom().settings,
        mode: 'duel',
      },
      phase: 'case_briefing',
      activeCase: c,
      interrogation: null,
    };
    expect(resolveRenderPhase(room)).toBe('case_briefing');
  });

  it('resolves duel phase to duel', () => {
    const room: RoomState = {
      ...makeBaseRoom(),
      settings: {
        ...makeBaseRoom().settings,
        mode: 'duel',
      },
      phase: 'duel',
      activeCase: c,
      interrogation: null,
    };
    expect(resolveRenderPhase(room)).toBe('duel');
  });
});
