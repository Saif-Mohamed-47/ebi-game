import { NextRequest, NextResponse } from 'next/server';
import { getCaseGenTally } from '@/lib/cases/casegen-tally';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const expected = process.env.EBI_STATS_TOKEN?.trim();
  const presented = req.headers.get('x-ebi-stats-token')?.trim();
  if (!expected || !presented || presented !== expected) {
    return NextResponse.json(
      { ok: false, error: 'Not found.' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      buckets: getCaseGenTally(),
      generatedAt: Date.now(),
      note: 'Per-instance in-memory tally (last 200 requests per mode key).',
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
