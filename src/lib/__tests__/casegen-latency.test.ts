import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generateRoute } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { planCaseGenBudget } from '@/lib/cases/case-budget';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

describe('F4 Batch 2: casegen latency telemetry & budget', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('budgetMs for 5-6 suspects is 24000 and targetMs is 20000', () => {
    const b5 = planCaseGenBudget(5);
    const b6 = planCaseGenBudget(6);
    expect(b5.deadlineMs).toBe(24_000);
    expect(b5.targetMs).toBe(20_000);
    expect(b6.deadlineMs).toBe(24_000);
    expect(b6.targetMs).toBe(20_000);
  });

  it('serverMeta exposes cacheMs, lockWaitMs, postMs, targetMs', async () => {
    const code = 'LATAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };

    const res = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'LAT-TELEM-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
          forceFallback: true,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      serverMeta: {
        targetMs?: number;
        budgetMs?: number;
        serverTimings: {
          cacheMs: number;
          lockWaitMs?: number;
          postMs?: number;
          totalMs: number;
        };
      };
    };
    expect(typeof json.serverMeta.serverTimings.cacheMs).toBe('number');
    expect(typeof json.serverMeta.serverTimings.lockWaitMs).toBe('number');
    expect(typeof json.serverMeta.serverTimings.postMs).toBe('number');
    expect(json.serverMeta.targetMs).toBe(20_000);
    expect(json.serverMeta.budgetMs).toBe(24_000);
  });

  it('slow store write is counted in postMs and cannot exceed budgetMs', async () => {
    const code = 'LATBBB';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };

    // Simulate a 40ms store delay via spy on room-store.setStoredRoom
    const roomStore = await import('@/lib/security/room-store');
    const origSet = roomStore.setStoredRoom;
    vi.spyOn(roomStore, 'setStoredRoom').mockImplementation(
      async (c, entry, now) => {
        await new Promise((r) => setTimeout(r, 40));
        return origSet(c, entry, now);
      },
    );

    const res = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'LAT-SLOW-STORE',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
          forceFallback: true,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      serverMeta: {
        budgetMs?: number;
        serverTimings: {
          postMs?: number;
          totalMs: number;
        };
      };
    };
    expect(json.serverMeta.serverTimings.postMs).toBeGreaterThanOrEqual(30);
    expect(json.serverMeta.serverTimings.totalMs).toBeLessThanOrEqual(
      json.serverMeta.budgetMs ?? 24_000,
    );
  });
});
