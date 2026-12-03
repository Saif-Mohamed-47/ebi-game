import { NextRequest, NextResponse } from 'next/server';
import { checkAiReadiness } from '@/lib/llm/provider';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  const clientKey = getClientIpKey(req);
  const rl = checkApiRateLimit('ai_status', clientKey, {
    maxRequests: 30,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const forceRefresh = req.nextUrl.searchParams.get('refresh') === '1';
    const health = await checkAiReadiness({ forceRefresh });
    return NextResponse.json({
      ok: true,
      ...health,
    });
  } catch (err) {
    console.error('[EBI /api/ai/status] Readiness check threw:', err);
    return NextResponse.json({
      ok: true,
      ready: false,
      status: 'unavailable',
      activeProvider: null,
      messageAr:
        'سيرفر الذكاء الاصطناعي مشغول حالياً. تقدروا تستنوا شوية أو تكملوا بقضية احتياطية فوراً.',
      checkedAt: Date.now(),
    });
  }
}
