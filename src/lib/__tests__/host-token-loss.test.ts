import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, getStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.12',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F4 Batch 1: host token loss & store write failure', () => {
  const prevUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevUpstashUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUpstashUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (prevUpstashToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevUpstashToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  it('tokenless host join returns host_token_required', async () => {
    const code = 'LOSAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);

    const joinRes = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(joinRes.status).toBe(403);
    const json = (await joinRes.json()) as { code?: string };
    expect(json.code).toBe('host_token_required');
  });

  it('guest token cannot sync or advance phase', async () => {
    const code = 'LOSBBB';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    await roomsPost(makeJsonReq({ action: 'create', code, room: hostRoom }));
    const jg = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: guestTok, room } = (await jg.json()) as {
      roomToken: string;
      room: typeof hostRoom;
    };

    const syncRes = await roomsPost(
      makeJsonReq({ action: 'sync', code, room }, guestTok),
    );
    expect(syncRes.status).toBe(403);

    const advRes = await roomsPost(
      makeJsonReq({ action: 'advance_phase', code, phase: 'discussion' }, guestTok),
    );
    expect(advRes.status).toBe(403);
  });

  it('store write failure surfaces as 503 store_write_failed', async () => {
    const code = 'LOSCCC';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };

    const storedBefore = await getStoredRoom(code);
    expect(storedBefore).not.toBeNull();

    // Enable Upstash mock that fails SET while GET returns the stored room
    process.env.UPSTASH_REDIS_REST_URL = 'https://upstash.example.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'secret-token';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/set/')) {
          return new Response('Internal Server Error', { status: 500 });
        }
        return new Response(
          JSON.stringify({ result: JSON.stringify(storedBefore) }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }),
    );

    const advRes = await roomsPost(
      makeJsonReq(
        { action: 'advance_phase', code, phase: 'discussion' },
        hostTok,
      ),
    );
    expect(advRes.status).toBe(503);
    const advJson = (await advRes.json()) as {
      ok?: boolean;
      code?: string;
      retryable?: boolean;
    };
    expect(advJson.ok).toBe(false);
    expect(advJson.code).toBe('store_write_failed');
    expect(advJson.retryable).toBe(true);

    // Disable Upstash to inspect memory store state — phase must remain 'lobby'
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    const stored = await getStoredRoom(code);
    expect(stored?.room.phase).toBe('lobby');
  });

  it('session action without token and playerId===hostId returns 403 host_token_required; guest token returns role=guest & hostTokenValid=false', async () => {
    const code = 'LOSDDD';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    await roomsPost(makeJsonReq({ action: 'create', code, room: hostRoom }));
    const jg = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: guestTok } = (await jg.json()) as { roomToken: string };

    const lostRes = await roomsPost(
      makeJsonReq({ action: 'session', code, playerId: hostId }),
    );
    expect(lostRes.status).toBe(403);
    const lostJson = (await lostRes.json()) as {
      code?: string;
      tokenSource?: string;
    };
    expect(lostJson.code).toBe('host_token_required');
    expect(lostJson.tokenSource).toBe('none');

    const guestSessRes = await roomsPost(
      makeJsonReq({ action: 'session', code, playerId: hostId }, guestTok),
    );
    expect(guestSessRes.status).toBe(200);
    const guestSessJson = (await guestSessRes.json()) as {
      role?: string;
      hostTokenValid?: boolean;
      tokenSource?: string;
    };
    expect(guestSessJson.role).toBe('guest');
    expect(guestSessJson.hostTokenValid).toBe(false);
    expect(guestSessJson.tokenSource).toBe('header');
  });
});
