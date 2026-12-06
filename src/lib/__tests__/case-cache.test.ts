import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCaseCacheKey,
  clearCaseCache,
  getCachedCase,
  getSharedCachedCase,
  setCachedCase,
  setSharedCachedCase,
} from '@/lib/cache/case-cache';
import { buildFallbackCase } from '@/data/fallback-cases';
import type { GeneratedCase } from '@/types/cases';

function makeSampleCase(idOverride?: string): GeneratedCase {
  const fb = buildFallbackCase({
    seed: 'CACHE-TEST',
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 3,
  });
  return {
    ...fb,
    id: idOverride ?? fb.id,
    generationMeta: {
      ...fb.generationMeta,
      mode: 'ai_gemini',
      verifiedByAi: true,
      cached: false,
      diagnostics: [
        {
          attempt: 1,
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          durationMs: 1200,
          hardFailures: [],
          softWarnings: [],
        },
      ],
    },
  };
}

describe('case-cache diagnostics stripping, shared key, and Upstash L2', () => {
  const prevUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    clearCaseCache();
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

  it('strips diagnostics when storing and retrieving from cache and sets cached=true', () => {
    const key = buildCaseCacheKey({
      seed: 'DIAG-STRIP',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    setCachedCase(key, makeSampleCase());
    const hit = getCachedCase(key);
    expect(hit).not.toBeNull();
    expect(hit!.generationMeta.cached).toBe(true);
    expect(hit!.generationMeta.diagnostics).toBeUndefined();
    expect(JSON.stringify(hit)).not.toContain('gemini-3.5-flash-lite');
  });

  it('produces identical key regardless of excludeCaseIds and filters excluded cases post-lookup', async () => {
    const key = buildCaseCacheKey({
      seed: 'SHARED-KEY',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const sample = makeSampleCase('AI-FICTIONAL-SHARED-KEY');
    await setSharedCachedCase(key, sample);

    const included = await getSharedCachedCase(key, ['OTHER-ID']);
    expect(included).not.toBeNull();
    expect(included!.generationMeta.cached).toBe(true);
    expect(included!.generationMeta.diagnostics).toBeUndefined();

    const excluded = await getSharedCachedCase(key, ['AI-FICTIONAL-SHARED-KEY']);
    expect(excluded).toBeNull();
  });

  it('reads from Upstash L2 on L1 miss, strips diagnostics, and populates L1', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://upstash.example.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'secret-token';

    const key = buildCaseCacheKey({
      seed: 'L2-HIT',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const stored = makeSampleCase('AI-FICTIONAL-L2');

    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ result: JSON.stringify(stored) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const hit = await getSharedCachedCase(key);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(hit).not.toBeNull();
    expect(hit!.id).toBe('AI-FICTIONAL-L2');
    expect(hit!.generationMeta.cached).toBe(true);
    expect(hit!.generationMeta.diagnostics).toBeUndefined();

    // Second call hits L1 without calling fetch again
    const l1Hit = await getSharedCachedCase(key);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(l1Hit?.id).toBe('AI-FICTIONAL-L2');
  });

  it('includes caseNonce in buildCaseCacheKey when provided and separates nonces', () => {
    const k0 = buildCaseCacheKey({
      seed: 'SAME-SEED',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      caseNonce: 0,
    });
    const k1 = buildCaseCacheKey({
      seed: 'SAME-SEED',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      caseNonce: 1,
    });
    expect(k0).toContain('::n0');
    expect(k1).toContain('::n1');
    expect(k0).not.toBe(k1);
  });
});
