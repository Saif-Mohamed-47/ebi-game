import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  HOST_TOKEN_LOST_MESSAGE_AR,
  resolveBootstrapSource,
  resolveBootstrapTerminalState,
  resolveRejoinOutcome,
  shouldShowCodeEntry,
} from '@/lib/realtime/bootstrap';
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

  it('returns rejoin when serverRoom is null, hasToken is false, and canRejoin is true', () => {
    const localEnvelope = {
      room: makeRoom('BOOTAA', 'interrogation'),
      savedAt: 99_000,
    };
    const res = resolveBootstrapSource({
      serverRoom: null,
      localEnvelope,
      hasToken: false,
      now: 100_000,
      canRejoin: true,
    });
    expect(res.source).toBe('rejoin');
    expect(res.room?.code).toBe('BOOTAA');

    const resNoSnap = resolveBootstrapSource({
      serverRoom: null,
      localEnvelope: null,
      hasToken: false,
      now: 100_000,
      canRejoin: true,
    });
    expect(resNoSnap.source).toBe('rejoin');
    expect(resNoSnap.room).toBeNull();
  });

  it('classifies tokenless rejoin outcomes and code-entry visibility', () => {
    expect(
      resolveRejoinOutcome({
        status: 200,
        hasLocalSnapshot: false,
      }).kind,
    ).toBe('joined');

    const hostLost = resolveRejoinOutcome({
      status: 403,
      code: 'host_token_required',
      hasLocalSnapshot: true,
    });
    expect(hostLost.kind).toBe('host_token_lost');
    expect(hostLost.messageAr).toBe(HOST_TOKEN_LOST_MESSAGE_AR);

    expect(
      resolveRejoinOutcome({
        status: 404,
        code: 'not_found',
        hasLocalSnapshot: true,
      }).kind,
    ).toBe('not_found');

    expect(
      resolveRejoinOutcome({
        status: null,
        hasLocalSnapshot: true,
      }).kind,
    ).toBe('retry_snapshot');

    expect(
      resolveRejoinOutcome({
        status: 503,
        hasLocalSnapshot: false,
      }).kind,
    ).toBe('retry_blocked');

    expect(
      shouldShowCodeEntry({ hasRoom: false, source: 'blocked', joinFailed: false }),
    ).toBe(true);
    expect(
      shouldShowCodeEntry({ hasRoom: false, source: 'rejoin', joinFailed: true }),
    ).toBe(true);
    expect(
      shouldShowCodeEntry({ hasRoom: true, source: 'server', joinFailed: false }),
    ).toBe(false);
  });

  it('resolveBootstrapTerminalState maps loading, retrying, and blocked cleanly', () => {
    expect(
      resolveBootstrapTerminalState({
        hasRoom: false,
        retriesLeft: 5,
        joinFailed: false,
        hostLost: false,
        attemptCount: 0,
      }),
    ).toBe('loading');

    expect(
      resolveBootstrapTerminalState({
        hasRoom: false,
        retriesLeft: 3,
        joinFailed: false,
        hostLost: false,
        attemptCount: 2,
      }),
    ).toBe('retrying');

    expect(
      resolveBootstrapTerminalState({
        hasRoom: false,
        retriesLeft: 0,
        joinFailed: false,
        hostLost: false,
        attemptCount: 5,
      }),
    ).toBe('blocked');
  });
});
