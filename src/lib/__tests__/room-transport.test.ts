import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  BOOTSTRAP_TIMEOUT_MS,
  bootstrapWithTimeout,
  submitStartVotingToServer,
} from '@/lib/realtime/room-sync';
import type { RoomWireMessage } from '@/lib/realtime/room-transport';
import { connectRoomTransport } from '@/lib/realtime/room-transport';
import {
  INTERROGATION_PRESENCE_ABSENT_MS,
  PRESENCE_ABSENT_MS,
  applyTurnSkippedEvent,
  autoSkipAbsentTurnHolder,
  createInitialInterrogationState,
  createInitialRoomState,
  getPresenceAbsentMs,
  startVotingPhase,
  upsertPlayerInRoom,
} from '@/lib/room-state';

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
    expect(messages).toEqual([
      { type: 'player:leave', playerId: 'guest-1', senderId: 'guest-1', reason: 'presence' },
    ]);

    await handle.disconnect();
  });

  it('sends POST /api/rooms action=leave in supabase mode when presence:leave debounce fires with a token', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const handle = connectRoomTransport({
      code: 'SUPALV',
      localPlayerId: 'host-1',
      isSinglePhone: false,
      getRoomToken: () => 'tok-host',
      onMessage: () => {},
    });

    handlers.get('presence:leave')?.({ key: 'guest-2', currentPresences: [] });
    vi.advanceTimersByTime(9_001);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/rooms');
    const parsed = JSON.parse(String(init.body)) as {
      action: string;
      playerId: string;
      reason: string;
    };
    expect(parsed.action).toBe('leave');
    expect(parsed.playerId).toBe('guest-2');
    expect(parsed.reason).toBe('presence');

    await handle.disconnect();
    vi.unstubAllGlobals();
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

describe('Batch 6 room sync: turn:skipped, bootstrap timeout, voting rollback & 15s interrogation absence', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('applies turn:skipped event once at the target turnIndex and deduplicates replays', () => {
    let room = createInitialRoomState({
      code: 'SKIPAB',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1_000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      1_000,
    );
    room = {
      ...room,
      phase: 'interrogation',
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2']),
    };

    const first = applyTurnSkippedEvent(room, {
      playerId: 'p1',
      playerName: 'سيف',
      at: 5_000,
      turnIndex: 1,
      reason: 'absent',
    });
    expect(first.applied).toBe(true);
    expect(first.room.interrogation?.turnIndex).toBe(1);
    expect(first.room.interrogation?.lastAutoSkip).toEqual({
      playerId: 'p1',
      playerName: 'سيف',
      at: 5_000,
      turnIndex: 1,
    });

    const replay = applyTurnSkippedEvent(first.room, {
      playerId: 'p1',
      playerName: 'سيف',
      at: 5_000,
      turnIndex: 1,
      reason: 'absent',
    });
    expect(replay.applied).toBe(false);
  });

  it('rejects bootstrapWithTimeout after 8s so UI never spins forever', async () => {
    vi.useFakeTimers();
    const hung = new Promise<string>(() => {});
    const p = bootstrapWithTimeout(hung, BOOTSTRAP_TIMEOUT_MS).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(BOOTSTRAP_TIMEOUT_MS + 10);
    const err = (await p) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('8 ثواني');
  });

  it('returns ok=false with errorMessage when server responds 403 to start_voting (enabling rollback)', async () => {
    const room = createInitialRoomState({
      code: 'VOTEAB',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1_000,
    });
    const votingRoom = startVotingPhase(room);
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: false,
          code: 'unauthorized',
          messageAr: 'المضيف فقط يقدر يبدأ التصويت.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await submitStartVotingToServer({
      code: 'VOTEAB',
      votingRoom,
      token: 'tok',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.errorMessage).toContain('المضيف');
  });

  it('uses 15s absence threshold during interrogation and 25s in other phases', () => {
    expect(INTERROGATION_PRESENCE_ABSENT_MS).toBe(15_000);
    expect(PRESENCE_ABSENT_MS).toBe(25_000);
    expect(getPresenceAbsentMs('interrogation')).toBe(15_000);
    expect(getPresenceAbsentMs('discussion')).toBe(25_000);

    let room = createInitialRoomState({
      code: 'ABSNCE',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: 10_000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      10_000,
    );
    room = {
      ...room,
      phase: 'interrogation',
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2']),
      presence: { p1: 10_000, p2: 26_000 },
    };

    const at14s = autoSkipAbsentTurnHolder(room, 24_000);
    expect(at14s.skipped).toBe(false);

    const at16s = autoSkipAbsentTurnHolder(room, 26_000);
    expect(at16s.skipped).toBe(true);
    expect(at16s.skippedPlayer?.id).toBe('p1');
  });
});
