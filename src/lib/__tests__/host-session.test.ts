import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { resolveHostSession } from '@/lib/realtime/host-session';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.11',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F4 Batch 1: host-session truth', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('session returns role=host only with a valid host token', async () => {
    const code = 'SESAAA';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };

    const jg = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(jg.status).toBe(200);
    const { roomToken: guestTok } = (await jg.json()) as { roomToken: string };

    // Valid host token -> role: 'host'
    const sHost = await roomsPost(
      makeJsonReq({ action: 'session', code, playerId: hostId }, hostTok),
    );
    expect(sHost.status).toBe(200);
    const sHostJson = (await sHost.json()) as {
      role: string;
      hostTokenValid: boolean;
    };
    expect(sHostJson.role).toBe('host');
    expect(sHostJson.hostTokenValid).toBe(true);

    // Valid guest token -> role: 'guest'
    const sGuest = await roomsPost(
      makeJsonReq({ action: 'session', code, playerId: hostId }, guestTok),
    );
    expect(sGuest.status).toBe(200);
    const sGuestJson = (await sGuest.json()) as {
      role: string;
      hostTokenValid: boolean;
    };
    expect(sGuestJson.role).toBe('guest');
    expect(sGuestJson.hostTokenValid).toBe(false);

    // No token + playerId = hostId -> 403 host_token_required
    const sLost = await roomsPost(
      makeJsonReq({ action: 'session', code, playerId: hostId }),
    );
    expect(sLost.status).toBe(403);
    const sLostJson = (await sLost.json()) as { code?: string };
    expect(sLostJson.code).toBe('host_token_required');
  });

  it('session never depends on arabic error text', () => {
    const res1 = resolveHostSession({
      sessionStatus: 403,
      sessionCode: 'host_token_required',
      localPlayerId: 'p1',
      roomHostId: 'p1',
    });
    const res2 = resolveHostSession({
      sessionStatus: 403,
      sessionCode: 'host_token_required',
      localPlayerId: 'different-id',
      roomHostId: 'p1',
    });
    expect(res1.state).toBe('host_lost');
    expect(res2.state).toBe('host_lost');
  });

  it('resolveHostSession maps unreachable/timeout to unreachable, not guest', () => {
    expect(
      resolveHostSession({
        sessionStatus: null,
        sessionRole: null,
        sessionCode: null,
        localPlayerId: 'p1',
        roomHostId: 'p1',
      }).state,
    ).toBe('unreachable');

    expect(
      resolveHostSession({
        sessionStatus: 503,
        sessionRole: null,
        sessionCode: 'internal',
        localPlayerId: 'p2',
        roomHostId: 'p1',
      }).state,
    ).toBe('unreachable');
  });
});
