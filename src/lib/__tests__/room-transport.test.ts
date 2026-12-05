import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomWireMessage } from '@/lib/realtime/room-transport';
import { connectRoomTransport } from '@/lib/realtime/room-transport';

type PresenceHandler = (payload: { key?: string; currentPresences?: unknown[] }) => void;

const handlers = new Map<string, PresenceHandler>();
let mockPresenceState: Record<string, unknown[]> = {};

const mockChannel = {
  on: vi.fn((type: string, filter: { event?: string }, cb: PresenceHandler) => {
    handlers.set(`${type}:${filter.event ?? ''}`, cb);
    return mockChannel;
  }),
  subscribe: vi.fn(() => mockChannel),
  track: vi.fn(async () => 'ok'),
  send: vi.fn(async () => 'ok'),
  presenceState: vi.fn(() => mockPresenceState),
};

const mockSupabase = {
  channel: vi.fn(() => mockChannel),
  removeChannel: vi.fn(async () => 'ok'),
};

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowserClient: () => mockSupabase,
}));

describe('connectRoomTransport presence leave debounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    handlers.clear();
    mockPresenceState = {};
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces player:leave by 9s and cancels if player rejoins before timeout', async () => {
    const messages: RoomWireMessage[] = [];
    const handle = connectRoomTransport({
      code: 'DEBNCE',
      localPlayerId: 'host-1',
      isSinglePhone: false,
      onMessage: (msg) => messages.push(msg),
    });

    const leaveCb = handlers.get('presence:leave');
    const joinCb = handlers.get('presence:join');
    expect(leaveCb).toBeDefined();
    expect(joinCb).toBeDefined();

    // Disconnect then rejoin within 5s -> must NOT emit player:leave
    leaveCb?.({ key: 'guest-1', currentPresences: [] });
    vi.advanceTimersByTime(5_000);
    expect(messages).toHaveLength(0);

    joinCb?.({ key: 'guest-1' });
    vi.advanceTimersByTime(10_000);
    expect(messages).toHaveLength(0);

    // Genuine disconnect with empty presences -> waits full 9s, then emits player:leave
    leaveCb?.({ key: 'guest-1', currentPresences: [] });
    vi.advanceTimersByTime(8_999);
    expect(messages).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(messages).toEqual([{ type: 'player:leave', playerId: 'guest-1', senderId: 'guest-1' }]);

    await handle.disconnect();
  });

  it('never emits player:leave when another tab with the same playerId is present', async () => {
    const messages: RoomWireMessage[] = [];
    const handle = connectRoomTransport({
      code: 'MULTAB',
      localPlayerId: 'host-1',
      isSinglePhone: false,
      onMessage: (msg) => messages.push(msg),
    });

    const leaveCb = handlers.get('presence:leave');
    expect(leaveCb).toBeDefined();

    // Case 1: currentPresences still has another tab for guest-1
    leaveCb?.({ key: 'guest-1', currentPresences: [{ playerId: 'guest-1' }] });
    vi.advanceTimersByTime(10_000);
    expect(messages).toHaveLength(0);

    // Case 2: presenceState populates before the 9s timer executes
    leaveCb?.({ key: 'guest-1', currentPresences: [] });
    mockPresenceState = { 'guest-1': [{ playerId: 'guest-1' }] };
    vi.advanceTimersByTime(10_000);
    expect(messages).toHaveLength(0);

    await handle.disconnect();
  });

  it('clears pending leave timers on disconnect()', async () => {
    const messages: RoomWireMessage[] = [];
    const handle = connectRoomTransport({
      code: 'DISCON',
      localPlayerId: 'host-1',
      isSinglePhone: false,
      onMessage: (msg) => messages.push(msg),
    });

    handlers.get('presence:leave')?.({ key: 'guest-1', currentPresences: [] });
    await handle.disconnect();
    vi.advanceTimersByTime(10_000);
    expect(messages).toHaveLength(0);
  });
});
