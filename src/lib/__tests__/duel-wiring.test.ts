import { describe, expect, it } from 'vitest';
import {
  resolveInviteMode,
  resolveRoomMode,
  resolveStartAction,
  shouldSkipBriefing,
} from '@/lib/duel/duel-wiring';

describe('F3 Batch 2: duel-wiring pure helpers', () => {
  it('resolveRoomMode always prefers server roomMode over urlMode', () => {
    expect(resolveRoomMode({ urlMode: 'online', roomMode: 'duel' })).toBe('duel');
    expect(resolveRoomMode({ urlMode: 'duel', roomMode: 'online' })).toBe('online');
    expect(resolveRoomMode({ urlMode: 'duel', roomMode: null })).toBe('duel');
  });

  it('resolveStartAction returns duel_start for duel and interrogation otherwise', () => {
    expect(
      resolveStartAction({ settings: { mode: 'duel' } as never }),
    ).toBe('duel_start');
    expect(
      resolveStartAction({ settings: { mode: 'online' } as never }),
    ).toBe('interrogation');
    expect(
      resolveStartAction({ settings: { mode: 'single_phone' } as never }),
    ).toBe('interrogation');
  });

  it('shouldSkipBriefing returns false for duel and true otherwise', () => {
    expect(
      shouldSkipBriefing({ settings: { mode: 'duel' } as never }),
    ).toBe(false);
    expect(
      shouldSkipBriefing({ settings: { mode: 'online' } as never }),
    ).toBe(true);
  });

  it('resolveInviteMode maps RoomMode cleanly', () => {
    expect(resolveInviteMode('duel')).toBe('duel');
    expect(resolveInviteMode('online')).toBe('online');
    expect(resolveInviteMode('single_phone')).toBe('single_phone');
  });
});
