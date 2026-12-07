import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import * as recentServed from '@/lib/cache/recent-served';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.41',
    },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(body: unknown, token: string): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.41',
      'x-ebi-room-token': token,
    },
    body: JSON.stringify(body),
  });
}

describe('F8 Batch 2: server-authoritative case attach & non-consuming prefetch', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POST /api/cases/generate attaches sanitized activeCase and caseSeal on room without sync', async () => {
    const code = 'ATCAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);
    const { roomToken } = (await cr.json()) as { roomToken: string };

    const genRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'ATTACH-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 4,
          forceFallback: true,
        },
        roomToken,
      ),
    );
    expect(genRes.status).toBe(200);
    const genJson = (await genRes.json()) as {
      ok: boolean;
      caseData: { id: string };
      caseSeal: string;
      serverMeta: { caseSeq: number };
    };
    expect(genJson.ok).toBe(true);
    expect(genJson.serverMeta.caseSeq).toBe(1);

    const stored = await getStoredRoom(code, Date.now());
    expect(stored?.room.activeCase?.id).toBe(genJson.caseData.id);
    expect(stored?.room.caseSeal).toBe(genJson.caseSeal);
    expect(stored?.room.caseGenCaseSeq).toBe(1);
    expect(typeof stored?.room.caseGenAttachedAt).toBe('number');

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': roomToken },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      room: {
        activeCase?: Record<string, unknown>;
      };
    };
    expect(getJson.room.activeCase?.id).toBe(genJson.caseData.id);
    expect('solution' in (getJson.room.activeCase ?? {})).toBe(false);
    expect('diagnostics' in (getJson.room.activeCase ?? {})).toBe(false);
    const serialized = JSON.stringify(getJson.room.activeCase);
    expect(serialized).not.toMatch(/ai_gemini|ai_groq|gemini|groq/i);
  });

  it('prefetch: true does not mutate caseLedger, caseGenWindow, activeCase, or call recordServedCase', async () => {
    const code = 'ATCBBB';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);
    const { roomToken } = (await cr.json()) as { roomToken: string };

    // First real generation -> caseSeq = 1
    const firstRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'PREFETCH-BASE',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 4,
          forceFallback: true,
        },
        roomToken,
      ),
    );
    expect(firstRes.status).toBe(200);

    const beforeStored = await getStoredRoom(code, Date.now());
    const recordSpy = vi.spyOn(recentServed, 'recordServedCase');

    const prefetchRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'PREFETCH-NEXT',
          category: 'fictional',
          egyptianSetting: 'farah',
          suspectCount: 4,
          forceFallback: true,
          prefetch: true,
        },
        roomToken,
      ),
    );
    expect(prefetchRes.status).toBe(200);
    const prefetchJson = (await prefetchRes.json()) as {
      ok: boolean;
      caseData: { id: string };
      caseSeal: string;
      serverMeta: { caseSeq: number };
    };
    expect(prefetchJson.ok).toBe(true);
    expect(prefetchJson.caseData.id).toBeTruthy();
    expect(prefetchJson.caseSeal).toBeTruthy();
    expect(recordSpy).not.toHaveBeenCalled();

    const afterStored = await getStoredRoom(code, Date.now());
    expect(afterStored?.room.caseLedger).toEqual(beforeStored?.room.caseLedger);
    expect(afterStored?.room.caseGenWindow).toEqual(
      beforeStored?.room.caseGenWindow,
    );
    expect(afterStored?.room.activeCase?.id).toBe(
      beforeStored?.room.activeCase?.id,
    );
    expect(afterStored?.room.caseGenCaseSeq).toBe(1);
  });
});
