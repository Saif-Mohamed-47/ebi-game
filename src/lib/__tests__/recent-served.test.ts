import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RECENT_SERVE_WINDOW_MS,
  clearRecentServedForTests,
  getRecentServedExclusions,
  recordServedCase,
} from '@/lib/cache/recent-served';

describe('F5 Batch 3: recent-served cross-room guard', () => {
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    clearRecentServedForTests();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (prevTok !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  it('excludes cases served to other rooms, not the same room, and expires after 10 minutes', async () => {
    const t0 = 10_000_000;
    recordServedCase({
      caseId: 'CASE-R1',
      seed: 'EBI-8BNA',
      roomCode: 'UMCLDS',
      at: t0,
    });

    // Other room sees exclusion
    const other = await getRecentServedExclusions({
      roomCode: 'QVLWQD',
      now: t0 + 5_000,
    });
    expect(other.ok).toBe(true);
    expect(other.ids).toContain('CASE-R1');
    expect(other.seeds).toContain('EBI-8BNA');

    // Same room does NOT get excluded by cross-room guard
    const same = await getRecentServedExclusions({
      roomCode: 'UMCLDS',
      now: t0 + 5_000,
    });
    expect(same.ids).not.toContain('CASE-R1');

    // After 10m window -> pruned
    const expired = await getRecentServedExclusions({
      roomCode: 'QVLWQD',
      now: t0 + RECENT_SERVE_WINDOW_MS + 1,
    });
    expect(expired.ids).toHaveLength(0);
  });

  it('prunes L1 map to max 200 entries', async () => {
    const t0 = 20_000_000;
    for (let i = 0; i < 220; i += 1) {
      recordServedCase({
        caseId: `CASE-${i}`,
        seed: `SEED-${i}`,
        roomCode: `RM${String(i).padStart(4, 'A')}`,
        at: t0 + i,
      });
    }
    const res = await getRecentServedExclusions({
      roomCode: 'ZZZZZZ',
      now: t0 + 500,
    });
    expect(res.ids.length).toBeLessThanOrEqual(200);
    expect(res.ids).not.toContain('CASE-0');
    expect(res.ids).toContain('CASE-219');
  });

  it('fails open with guard=timeout when Upstash fails or times out', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://upstash.example.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'secret';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Unavailable', { status: 503 })),
    );

    const res = await getRecentServedExclusions({
      roomCode: 'FAILOP',
      now: Date.now(),
    });
    expect(res.ok).toBe(false);
    expect(res.guard).toBe('timeout');
    expect(Array.isArray(res.ids)).toBe(true);
  });
});
