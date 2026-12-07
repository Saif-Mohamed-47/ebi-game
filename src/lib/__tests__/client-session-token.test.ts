import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  loadRoomTokenLocal,
  saveRoomTokenLocal,
} from '@/lib/security/client-session';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('F6 Batch 1: client-session single-source token (localStorage only)', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  let ls: Storage;
  let ss: Storage;

  beforeEach(() => {
    ls = createMemoryStorage();
    ss = createMemoryStorage();
    (globalThis as { window?: unknown }).window = {
      localStorage: ls,
      sessionStorage: ss,
    };
  });

  afterEach(() => {
    if (prevWindow !== undefined) {
      (globalThis as { window?: unknown }).window = prevWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it('round-trip: save -> load returns the same token', () => {
    saveRoomTokenLocal('LSQKUQ', 'host-1', 'tok-abc-123');
    expect(loadRoomTokenLocal('LSQKUQ', 'host-1')).toBe('tok-abc-123');
  });

  it('regression: clearing localStorage returns null even if sessionStorage has a stale copy', () => {
    saveRoomTokenLocal('LSQKUQ', 'host-1', 'tok-abc-123');
    // Manually inject stale sessionStorage copy
    ss.setItem('ebi_room_token_v1_LSQKUQ_host-1', 'tok-stale-ss');
    ls.clear();
    expect(loadRoomTokenLocal('LSQKUQ', 'host-1')).toBeNull();
  });

  it('saveRoomTokenLocal never writes any key to sessionStorage', () => {
    saveRoomTokenLocal('LSQKUQ', 'host-1', 'tok-abc-123');
    expect(ss.length).toBe(0);
    expect(ls.length).toBe(1);
  });
});
