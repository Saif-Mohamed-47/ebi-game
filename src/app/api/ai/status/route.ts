import { NextRequest, NextResponse } from 'next/server';
import { checkAiReadiness } from '@/lib/llm/provider';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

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

    if (health.ready) {
      console.info(
        `[EBI /api/ai/status] ready provider=${health.activeProvider} model=${health.activeModel ?? '-'} status=${health.status}`,
      );
    } else {
      console.warn(
        `[EBI /api/ai/status] unavailable reason=${health.failureReason ?? 'unknown'}`,
      );
    }

    // Never expose internal model names, quota errors, or diagnostic payloads publicly
    return NextResponse.json(
      {
        ok: true,
        ready: health.ready,
        status: health.status,
        activeProvider: health.activeProvider,
        messageAr: health.messageAr,
        checkedAt: health.checkedAt,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    console.error('[EBI /api/ai/status] Readiness check threw:', err);
    return NextResponse.json(
      {
        ok: true,
        ready: false,
        status: 'unavailable',
        activeProvider: null,
        messageAr:
          'سيرفر الذكاء الاصطناعي مشغول حالياً. تقدروا تستنوا شوية أو تكملوا بقضية احتياطية فوراً.',
        checkedAt: Date.now(),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
