import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import {
  issueRoomSessionToken,
  resetServerVaultForTests,
} from '@/lib/security/server-vault';

describe('/api/rooms unified error contract { ok, code, messageAr, requestId, retryable }', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('includes code, messageAr, requestId, and retryable on 400, 403, and 404 responses', async () => {
    // 400 bad room code
    const r400 = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync', code: '12' }),
      }),
    );
    expect(r400.status).toBe(400);
    const j400 = (await r400.json()) as Record<string, unknown>;
    expect(j400.ok).toBe(false);
    expect(typeof j400.code).toBe('string');
    expect(typeof j400.messageAr).toBe('string');
    expect(typeof j400.requestId).toBe('string');
    expect(typeof j400.retryable).toBe('boolean');

    // 403 missing/invalid token
    const r403 = await roomsGet(
      new NextRequest('http://localhost/api/rooms?code=ERRABC'),
    );
    expect(r403.status).toBe(403);
    const j403 = (await r403.json()) as Record<string, unknown>;
    expect(j403.ok).toBe(false);
    expect(typeof j403.code).toBe('string');
    expect(typeof j403.messageAr).toBe('string');
    expect(typeof j403.requestId).toBe('string');
    expect(typeof j403.retryable).toBe('boolean');

    // 404 room not found
    const tok = issueRoomSessionToken({
      roomCode: 'ERRABC',
      playerId: 'host-1',
      isHost: true,
    });
    const r404 = await roomsGet(
      new NextRequest('http://localhost/api/rooms?code=ERRABC', {
        headers: { 'x-ebi-room-token': tok },
      }),
    );
    expect(r404.status).toBe(404);
    const j404 = (await r404.json()) as Record<string, unknown>;
    expect(j404.ok).toBe(false);
    expect(j404.code).toBe('not_found');
    expect(typeof j404.messageAr).toBe('string');
    expect(typeof j404.requestId).toBe('string');
    expect(j404.retryable).toBe(false);

    // 404 on POST action=join with non-existent room code
    const rJoin404 = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          code: 'NOPEAB',
          player: { id: 'p-1', name: 'سيف' },
        }),
      }),
    );
    expect(rJoin404.status).toBe(404);
    const jJoin404 = (await rJoin404.json()) as Record<string, unknown>;
    expect(jJoin404.ok).toBe(false);
    expect(jJoin404.code).toBe('not_found');
    expect(jJoin404.retryable).toBe(false);
    expect(typeof jJoin404.requestId).toBe('string');
    expect(typeof jJoin404.messageAr).toBe('string');

    // 403 on POST action=join impersonating host without token
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          code: 'ERRHST',
          room: {
            code: 'ERRHST',
            hostId: 'host-err-1',
            players: [{ id: 'host-err-1', name: 'سيف', isHost: true }],
            settings: { mode: 'online' },
          },
        }),
      }),
    );
    expect(cr.status).toBe(200);

    const rHost403 = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          code: 'ERRHST',
          player: { id: 'host-err-1', name: 'سيف' },
        }),
      }),
    );
    expect(rHost403.status).toBe(403);
    const jHost403 = (await rHost403.json()) as Record<string, unknown>;
    expect(jHost403.ok).toBe(false);
    expect(typeof jHost403.code).toBe('string');
    expect(typeof jHost403.messageAr).toBe('string');
    expect(typeof jHost403.requestId).toBe('string');
    expect(jHost403.retryable).toBe(false);
  });
});
