import { NextResponse, type NextRequest } from 'next/server';

export interface ApiRateLimitOptions {
  maxRequests: number;
  windowMs: number;
}

export interface ApiRateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const globalForRateLimit = globalThis as unknown as {
  __ebiApiRateLimitMap?: Map<string, number[]>;
};

const rateLimitMap =
  globalForRateLimit.__ebiApiRateLimitMap ?? new Map<string, number[]>();
globalForRateLimit.__ebiApiRateLimitMap = rateLimitMap;

export function getClientIpKey(req: NextRequest): string {
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);
  return 'local';
}

export function checkApiRateLimit(
  bucket: string,
  clientKey: string,
  options: ApiRateLimitOptions,
  now: number = Date.now(),
): ApiRateLimitResult {
  const compositeKey = `${bucket}:${clientKey || 'local'}`;
  const existing = rateLimitMap.get(compositeKey) ?? [];
  const active = existing.filter((ts) => now - ts < options.windowMs);

  if (active.length >= options.maxRequests) {
    rateLimitMap.set(compositeKey, active);
    const oldest = active[0] ?? now;
    const retryAfterMs = Math.max(1000, options.windowMs - (now - oldest));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  active.push(now);
  rateLimitMap.set(compositeKey, active);

  // Prevent unbounded growth across long-lived warm runtimes
  if (rateLimitMap.size > 5000) {
    for (const [k, list] of rateLimitMap.entries()) {
      if (list.every((ts) => now - ts >= options.windowMs)) {
        rateLimitMap.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, options.maxRequests - active.length),
    retryAfterSeconds: 0,
  };
}

export function createRateLimitErrorResponse(retryAfterSeconds: number): NextResponse {
  const cleanSeconds = Math.max(1, retryAfterSeconds);
  return NextResponse.json(
    {
      ok: false,
      retryAfterSeconds: cleanSeconds,
      error: `طلبات كتير في وقت قصير. استنّى ${cleanSeconds} ثانية وجرب تاني، أو كمّل بقضية احتياطية فوراً.`,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(cleanSeconds),
      },
    },
  );
}

export function resetAllApiRateLimits(): void {
  rateLimitMap.clear();
}
