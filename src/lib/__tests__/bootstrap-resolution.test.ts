import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { resolveBootstrapSource } from '@/lib/realtime/bootstrap';
import { createInitialRoomState } from '@/lib/room-state';

function makeRoom(code = 'BOOT01', phase: 'lobby' | 'interrogation' = 'interrogation') {
  const base = createInitialRoomState({
    code,
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: 100_000,
  });
  return { ...base, phase };
}

describe('Batch 1: resolveBootstrapSource', () => {
  it('always prefers serverRoom when present', () => {
    const serverRoom = makeRoom('BOOTAA', 'interrogation');
    const localEnvelope = {
      room: makeRoom('BOOTAA', 'lobby'),
      savedAt: 99_000,
    };
    const res = resolveBootstrapSource({
      serverRoom,
      localEnvelope,
      hasToken: true,
      now: 100_000,
    });
    expect(res.source).toBe('server');
    expect(res.room?.phase).toBe('interrogation');
  });

  it('uses snapshot when serverRoom is null and snapshot matches room code even if old', () => {
    const localEnvelope = {
      room: makeRoom('BOOTAA', 'interrogation'),
      savedAt: 10_000,
    };
    const res = resolveBootstrapSource({
      serverRoom: null,
      localEnvelope,
      hasToken: false,
      now: 10_000 + 300_000, // 5 minutes old
    });
    expect(res.source).toBe('snapshot');
    expect(res.room?.phase).toBe('interrogation');
  });

  it('returns blocked with room === null when both server and snapshot are missing (never fabricates)', () => {
    const res = resolveBootstrapSource({
      serverRoom: null,
      localEnvelope: null,
      hasToken: false,
      now: 200_000,
    });
    expect(res.source).toBe('blocked');
    expect(res.room).toBeNull();
  });
});
