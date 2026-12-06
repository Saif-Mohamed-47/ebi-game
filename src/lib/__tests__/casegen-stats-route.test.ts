import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET as statsRoute } from '@/app/api/cases/stats/route';
import {
  recordCaseGenOutcome,
  resetCaseGenTallyForTests,
} from '@/lib/cases/casegen-tally';

describe('GET /api/cases/stats', () => {
  const prevToken = process.env.EBI_STATS_TOKEN;

  beforeEach(() => {
    resetCaseGenTallyForTests();
  });

  afterEach(() => {
    if (prevToken !== undefined) process.env.EBI_STATS_TOKEN = prevToken;
    else delete process.env.EBI_STATS_TOKEN;
  });

  it('returns 404 when EBI_STATS_TOKEN is unset or header is missing/wrong, and 200 with valid token', async () => {
    delete process.env.EBI_STATS_TOKEN;
    const resUnset = await statsRoute(
      new NextRequest('http://localhost/api/cases/stats'),
    );
    expect(resUnset.status).toBe(404);

    process.env.EBI_STATS_TOKEN = 'super-stats-secret';
    const resBad = await statsRoute(
      new NextRequest('http://localhost/api/cases/stats', {
        headers: { 'x-ebi-stats-token': 'wrong' },
      }),
    );
    expect(resBad.status).toBe(404);

    recordCaseGenOutcome({
      modeKey: 's7',
      servedFrom: 'generated',
      totalMs: 19_000,
      attempts: 1,
    });

    const resOk = await statsRoute(
      new NextRequest('http://localhost/api/cases/stats', {
        headers: { 'x-ebi-stats-token': 'super-stats-secret' },
      }),
    );
    expect(resOk.status).toBe(200);
    const json = (await resOk.json()) as {
      ok: boolean;
      buckets: Record<string, { generated: number }>;
    };
    expect(json.ok).toBe(true);
    expect(json.buckets.s7?.generated).toBe(1);
  });
});
