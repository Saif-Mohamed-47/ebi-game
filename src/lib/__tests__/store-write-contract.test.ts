import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import * as roomStore from '@/lib/security/room-store';
import {
  clearMemoryRoomStoreForTests,
  StoreWriteError,
} from '@/lib/security/room-store';
import {
  resetServerVaultForTests,
  sealCaseForServer,
} from '@/lib/security/server-vault';

function makeRoomsReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.51',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(body: unknown, token: string): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.51',
      'x-ebi-room-token': token,
    },
    body: JSON.stringify(body),
  });
}

describe('F8 Batch 4: store_write_failed contract & clientMutationId deduplication', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POST and GET /api/rooms return 503 store_write_failed with exact USER_MESSAGES text on StoreWriteError', async () => {
    const code = 'STWAAA';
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

    vi.spyOn(roomStore, 'setStoredRoom').mockRejectedValue(
      new StoreWriteError('upstash failed'),
    );

    const postRes = await roomsPost(
      makeRoomsReq(
        {
          action: 'sync',
          code,
          room: { ...hostRoom, updatedAt: Date.now() + 10 },
        },
        roomToken,
      ),
    );
    expect(postRes.status).toBe(503);
    const postJson = (await postRes.json()) as {
      ok: boolean;
      code: string;
      retryable: boolean;
      error: string;
    };
    expect(postJson.ok).toBe(false);
    expect(postJson.code).toBe('store_write_failed');
    expect(postJson.retryable).toBe(true);
    expect(postJson.error).toBe(USER_MESSAGES.store_write_failed);

    vi.restoreAllMocks();
    vi.spyOn(roomStore, 'getStoredRoom').mockRejectedValue(
      new StoreWriteError('upstash read/write failed'),
    );
    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': roomToken },
      }),
    );
    expect(getRes.status).toBe(503);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      code: string;
      retryable: boolean;
      error: string;
    };
    expect(getJson.ok).toBe(false);
    expect(getJson.code).toBe('store_write_failed');
    expect(getJson.retryable).toBe(true);
    expect(getJson.error).toBe(USER_MESSAGES.store_write_failed);
  });

  it('POST /api/cases/generate returns 503 store_write_failed (not 500 provider) when setStoredRoom throws StoreWriteError', async () => {
    const code = 'STWBBB';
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

    vi.spyOn(roomStore, 'setStoredRoom').mockRejectedValue(
      new StoreWriteError('supabase write failed'),
    );

    const genRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'STW-GEN-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 4,
          forceFallback: true,
        },
        roomToken,
      ),
    );
    expect(genRes.status).toBe(503);
    const genJson = (await genRes.json()) as {
      ok: boolean;
      code: string;
      retryable: boolean;
      error: string;
    };
    expect(genJson.ok).toBe(false);
    expect(genJson.code).toBe('store_write_failed');
    expect(genJson.retryable).toBe(true);
    expect(genJson.error).toBe(USER_MESSAGES.store_write_failed);
  });

  it('duplicate clientMutationId within 60s returns 200 without applying record_exchange twice', async () => {
    const code = 'STWCCC';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
    );
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };

    await roomsPost(
      makeRoomsReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );

    const fb = buildFallbackCase({
      seed: 'DEDUPE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const pubCase = sanitizeCaseForClient(fb);
    const caseSeal = sealCaseForServer(fb, code);

    const stored = await roomStore.getStoredRoom(code, Date.now());
    await roomStore.setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          activeCase: pubCase,
          caseSeal,
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    const advRes = await roomsPost(
      makeRoomsReq(
        { action: 'advance_phase', code, phase: 'interrogation' },
        hostTok,
      ),
    );
    expect(advRes.status).toBe(200);

    const mutId = 'mut-dedupe-123';
    const exchangeBody = {
      action: 'record_exchange',
      code,
      clientMutationId: mutId,
      exchange: {
        suspectId: pubCase.suspects[0]!.id,
        suspectName: pubCase.suspects[0]!.name,
        question: 'كنت فين وقت الجريمة؟',
        answer: 'كنت في القهوة.',
        mode: 'scripted',
      },
    };

    const first = await roomsPost(makeRoomsReq(exchangeBody, hostTok));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as {
      ok: boolean;
      room: { interrogation?: { questionsUsed: number } };
    };
    expect(firstJson.room.interrogation?.questionsUsed).toBe(1);

    const second = await roomsPost(makeRoomsReq(exchangeBody, hostTok));
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as {
      ok: boolean;
      deduplicated?: boolean;
      room: { interrogation?: { questionsUsed: number } };
    };
    expect(secondJson.deduplicated).toBe(true);
    expect(secondJson.room.interrogation?.questionsUsed).toBe(1);
  });
});
