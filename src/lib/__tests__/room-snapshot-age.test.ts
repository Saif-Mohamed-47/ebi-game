import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  SNAPSHOT_MAX_AGE_MS,
  isSnapshotTrustworthy,
  loadRoomSnapshotEnvelopeLocal,
  readSnapshotEnvelope,
  saveRoomSnapshotLocal,
} from '@/lib/realtime/room-transport';
import { createInitialRoomState } from '@/lib/room-state';

function makeRoom(phase: 'lobby' | 'interrogation' = 'interrogation') {
  const base = createInitialRoomState({
    code: 'SNAPAA',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: 100_000,
  });
  return {
    ...base,
    phase,
  };
}

describe('Snapshot envelope & age trustworthiness', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('parses v2 envelopes and legacy raw RoomState snapshots backward-compatibly', () => {
    const room = makeRoom('interrogation');

    const v2Raw = JSON.stringify({ v: 2, savedAt: 500_000, room });
    const parsedV2 = readSnapshotEnvelope(v2Raw);
    expect(parsedV2).not.toBeNull();
    expect(parsedV2?.v).toBe(2);
    expect(parsedV2?.savedAt).toBe(500_000);
    expect(parsedV2?.room.code).toBe('SNAPAA');

    const legacyRaw = JSON.stringify(room);
    const parsedLegacy = readSnapshotEnvelope(legacyRaw);
    expect(parsedLegacy).not.toBeNull();
    expect(parsedLegacy?.v).toBe(2);
    expect(parsedLegacy?.savedAt).toBe(0);
    expect(parsedLegacy?.room.code).toBe('SNAPAA');

    expect(readSnapshotEnvelope('not-json')).toBeNull();
    expect(readSnapshotEnvelope(JSON.stringify({ hello: 'world' }))).toBeNull();
  });

  it('always trusts lobby snapshots regardless of age, and enforces 90s TTL outside lobby', () => {
    expect(
      isSnapshotTrustworthy({
        savedAt: 0,
        phase: 'lobby',
        now: 1_000_000,
      }),
    ).toBe(true);
    expect(
      isSnapshotTrustworthy({
        savedAt: 1_000,
        phase: 'lobby',
        now: 1_000_000,
      }),
    ).toBe(true);

    expect(
      isSnapshotTrustworthy({
        savedAt: 100_000,
        phase: 'interrogation',
        now: 100_000 + SNAPSHOT_MAX_AGE_MS,
      }),
    ).toBe(true);

    expect(
      isSnapshotTrustworthy({
        savedAt: 100_000,
        phase: 'interrogation',
        now: 100_000 + SNAPSHOT_MAX_AGE_MS + 1,
      }),
    ).toBe(false);

    expect(
      isSnapshotTrustworthy({
        savedAt: 0,
        phase: 'interrogation',
        now: 100_000,
      }),
    ).toBe(false);
  });

  it('writes and reads v2 SnapshotEnvelope via saveRoomSnapshotLocal & loadRoomSnapshotEnvelopeLocal', () => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        key: (idx: number) => Array.from(store.keys())[idx] ?? null,
        get length() {
          return store.size;
        },
      },
    };

    const room = makeRoom('interrogation');
    saveRoomSnapshotLocal(room, 250_000);
    const loaded = loadRoomSnapshotEnvelopeLocal('SNAPAA');
    expect(loaded).not.toBeNull();
    expect(loaded?.savedAt).toBe(250_000);
    expect(loaded?.room.phase).toBe('interrogation');
  });
});
