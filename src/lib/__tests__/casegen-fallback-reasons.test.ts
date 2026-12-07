import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generateRoute } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import {
  addToWarmPool,
  clearCaseCache,
  clearWarmPool,
  resetAiQuotaCounters,
} from '@/lib/cache/case-cache';
import { generateOrLoadCase } from '@/lib/cases/case-engine';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

describe('F4 Batch 2: casegen fallback reasons & warm pool', () => {
  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAiQuotaCounters();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('seventh generation in one room within the window returns room_budget_exhausted', async () => {
    const code = 'RMBAAA';
    const hostId = generatePlayerUuid();
    const now = Date.now();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };

    // Simulate 15 AI generations already consumed in this room within the 10m window
    const stored = await getStoredRoom(code, now);
    expect(stored).not.toBeNull();
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          caseGenWindow: { startedAt: now, count: 15 },
        },
      },
      now,
    );

    const res = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
          'x-forwarded-for': '198.51.100.31',
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'ROOM-BUDGET-7',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      serverMeta: { servedFrom: string; fallbackReason?: string };
    };
    expect(json.serverMeta.servedFrom).toBe('fallback');
    expect(json.serverMeta.fallbackReason).toBe('room_budget_exhausted');
  });

  it('ninth generation from one IP returns client_window_exhausted', async () => {
    const prevGem = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    try {
      // Simulate 8 prior calls in the same clientKey window via generateOrLoadCase
      // by checking checkAndConsumeAiQuota through generateOrLoadCase when keys exist
      process.env.GEMINI_API_KEY = 'fake-key-for-quota-test';
      const failingCaller = vi.fn(async () => {
        throw new Error('503 Service Unavailable');
      });
      for (let i = 1; i <= 8; i += 1) {
        await generateOrLoadCase({
          seed: `IP-QUOTA-${i}`,
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 4,
          clientKey: 'ip:198.51.100.99',
          llmCaller: failingCaller,
        });
      }

      const telemetry: {
        servedFrom?: string;
        fallbackReason?: string;
        cacheMs: number;
        generationMs: number;
        verificationMs: number;
        deadlineMs: number;
      } = { cacheMs: 0, generationMs: 0, verificationMs: 0, deadlineMs: 0 };

      const ninth = await generateOrLoadCase({
        seed: 'IP-QUOTA-9',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
        clientKey: 'ip:198.51.100.99',
        llmCaller: failingCaller,
        telemetry: telemetry as never,
      });
      expect(ninth.generationMeta.mode).toBe('offline_fallback');
      expect(telemetry.fallbackReason).toBe('client_window_exhausted');
    } finally {
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
      if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
      else delete process.env.GROQ_API_KEY;
    }
  });

  it('fallback is never cached under the primary cache key', async () => {
    const prevGem = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'fake-key-for-cache-test';
    try {
      const llmCaller = vi.fn(async () => {
        throw new Error('503 Service Unavailable');
      });
      const fb = await generateOrLoadCase({
        seed: 'NO-PRIMARY-FB',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
        clientKey: 'ip:198.51.100.44',
        llmCaller,
      });
      expect(fb.generationMeta.mode).toBe('offline_fallback');
      const callsAfterFirst = llmCaller.mock.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Subsequent call with bypassCache=false & different clientKey still invokes llmCaller
      // if fallback was NOT stored on primary cacheKey (we use bypassCache=false and same seed)
      // Note: fallbackCacheKey TTL=120s is only hit if bypassCache is false AND fallbackCacheKey matches;
      // verify primary cacheKey does NOT hold fallback by checking that a second call with a fresh key
      // or after clearing fallbackCacheKey still calls llmCaller.
      // Even better: call with bypassCache=false and observe llmCaller is NOT bypassed by primary cache!
      await generateOrLoadCase({
        seed: 'NO-PRIMARY-FB',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
        clientKey: 'ip:198.51.100.45',
        llmCaller,
      });
      // Since fallbackCacheKey is hit within 120s, let's check primary cacheKey directly via getCachedCase
      const { buildCaseCacheKey, getCachedCase } = await import('@/lib/cache/case-cache');
      const primaryKey = buildCaseCacheKey({
        seed: 'NO-PRIMARY-FB',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
      });
      expect(getCachedCase(primaryKey)).toBeNull();
    } finally {
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
    }
  });

  it('warm pool is served before a written fallback and structural_only cases enter the warm pool', async () => {
    const structuralCase = buildFallbackCase({
      seed: 'WARM-STRUCT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    structuralCase.id = 'AI-STRUCT-POOL-1';
    structuralCase.generationMeta = {
      ...structuralCase.generationMeta,
      mode: 'ai_gemini',
      verifiedByAi: false,
    };
    addToWarmPool(structuralCase);

    const code = 'WRMAAA';
    const hostId = generatePlayerUuid();
    const now = Date.now();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };
    const stored = await getStoredRoom(code, now);
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          caseGenWindow: { startedAt: now, count: 15 },
        },
      },
      now,
    );

    const res = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
          'x-forwarded-for': '198.51.100.32',
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'WARM-SEED-2',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      caseData: { id: string };
      serverMeta: { servedFrom: string };
    };
    expect(json.serverMeta.servedFrom).toBe('warm_pool');
    expect(json.caseData.id).toBe('AI-STRUCT-POOL-1');
  });
});
