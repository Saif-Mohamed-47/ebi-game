import { NextRequest, NextResponse } from 'next/server';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';

export async function GET(req: NextRequest) {
  const ip = getClientIpKey(req);
  const rl = checkApiRateLimit('cases_historical', ip, {
    maxRequests: 40,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const db = loadCasesDatabase();
    const enabled = getEnabledRealOldCases(db);

    return NextResponse.json({
      ok: true,
      totalInFile: db.cases.length,
      enabledRealOldCount: enabled.length,
      caveatDisabledCount: db.cases.length - enabled.length,
      taxonomy: db.taxonomy,
      enabledCases: enabled.map((c) => ({
        id: c.id,
        year: c.year,
        country: c.country,
        region: c.region,
        category: c.category,
        trick_ar: c.trick_ar,
        difficulty_guess: c.difficulty_guess,
      })),
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'تعذر قراءة أرشيف القضايا حالياً.' },
      { status: 500 },
    );
  }
}
