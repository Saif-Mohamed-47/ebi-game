import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as aiStatusRoute } from '@/app/api/ai/status/route';
import {
  callLlmJson,
  checkAiReadiness,
  computeBackoffDelayMs,
  DEFAULT_ATTEMPT_TIMEOUT_MS,
  resetAiHealthCacheForTests,
} from '@/lib/llm/provider';
import { toFriendlyArabicAiError } from '@/lib/security/error-messages';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';

describe('Fix 3 AI Stability: retries, exponential backoff, Groq fallback, readiness, and friendly Arabic errors', () => {
  const origEnv = { ...process.env };
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    resetAiHealthCacheForTests();
    process.env.LLM_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.GEMINI_MODEL = 'gemini-3-flash-preview';
    process.env.GROQ_API_KEY = 'test-groq-key';
  });

  afterEach(() => {
    process.env = { ...origEnv };
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('uses 20s default attempt timeout and exponential backoff schedule', () => {
    expect(DEFAULT_ATTEMPT_TIMEOUT_MS).toBe(20_000);
    expect(computeBackoffDelayMs(0, 700)).toBe(700);
    expect(computeBackoffDelayMs(1, 700)).toBe(1400);
    expect(computeBackoffDelayMs(2, 700)).toBe(2800);
  });

  it('retries Gemini 503 with exponential backoff and succeeds once Gemini recovers', async () => {
    const sleepCalls: number[] = [];
    let callNum = 0;

    globalThis.fetch = vi.fn(async () => {
      callNum += 1;
      if (callNum <= 2) {
        return new Response(
          JSON.stringify({ error: { message: 'Service Unavailable' } }),
          { status: 503 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: JSON.stringify({ ok: true, attempt: callNum }) }] } },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const res = await callLlmJson<{ ok: boolean; attempt: number }>({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      baseBackoffMs: 10,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    expect(res.provider).toBe('gemini');
    expect(res.data.ok).toBe(true);
    expect(sleepCalls).toEqual([10, 20]);
  });

  it('automatically fails over to Groq when Gemini repeatedly returns 503', async () => {
    const urlsCalled: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urlsCalled.push(url);

      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('overloaded', { status: 503 });
      }
      if (url.includes('api.groq.com')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ via: 'groq' }) } }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as typeof fetch;

    const res = await callLlmJson<{ via: string }>({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxRetries: 1,
      baseBackoffMs: 1,
      sleepFn: async () => {},
    });

    expect(res.provider).toBe('groq');
    expect(res.data.via).toBe('groq');
    expect(urlsCalled.some((u) => u.includes('generativelanguage.googleapis.com'))).toBe(true);
    expect(urlsCalled.some((u) => u.includes('api.groq.com'))).toBe(true);
  });

  it('reports friendly Arabic readiness status quickly when all AI providers fail with 503', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response('{"error":"high demand 503"}', { status: 503 });
    }) as typeof fetch;

    const health = await checkAiReadiness({ forceRefresh: true, timeoutMs: 2000 });
    expect(health.ready).toBe(false);
    expect(health.status).toBe('unavailable');
    expect(health.messageAr).not.toContain('HTTP 503');
    expect(health.messageAr).not.toContain('high demand');
    expect(health.messageAr).toContain('مشغول');
  });

  it('maps raw technical error strings to simple Egyptian Arabic messages', () => {
    const m503 = toFriendlyArabicAiError(new Error('Gemini HTTP 503: {"code":503}'));
    expect(m503).not.toContain('503');
    expect(m503).not.toContain('Gemini HTTP');
    expect(m503).toContain('مشغول');

    const mTimeout = toFriendlyArabicAiError(new Error('The operation was aborted due to timeout'));
    expect(mTimeout).not.toContain('aborted');
    expect(mTimeout).toContain('وقت أطول');
  });

  it('fails over cleanly to gemini-3.5-flash-lite when gemini-3-flash-preview quota (429) is exhausted', async () => {
    const modelsTried: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      modelsTried.push(url);
      if (url.includes('gemini-3-flash-preview')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: 'You exceeded your current quota generate_content_free_tier_requests limit: 20',
            },
          }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: JSON.stringify({ ok: true }) }] } },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const res = await callLlmJson<{ ok: boolean }>({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxRetries: 0,
      timeoutMs: 2000,
    });
    expect(res.data.ok).toBe(true);
    expect(res.provider).toBe('gemini');
    expect(modelsTried.some((u) => u.includes('gemini-3.5-flash-lite'))).toBe(true);
  });

  it('populates exact failureReason and per-attempt diagnostics on /api/ai/status readiness failure and skips repeating timeouts', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        const abortErr = new Error('The operation was aborted due to timeout');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (url.includes('api.groq.com')) {
        return new Response('rate limit exceeded', { status: 429 });
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as typeof fetch;

    const health = await checkAiReadiness({ forceRefresh: true, timeoutMs: 100 });
    expect(health.ready).toBe(false);
    expect(health.status).toBe('unavailable');
    expect(health.failureReason).toContain('gemini:');
    expect(health.failureReason).toContain('groq:');
    expect(health.diagnostics?.some((d) => d.failureKind === 'timeout')).toBe(true);
    expect(health.diagnostics?.some((d) => d.failureKind === '429_rate_limit')).toBe(true);

    // Timeout on callLlmJson fails over cleanly to Groq without retrying stalled model
    calledUrls.length = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        const abortErr = new Error('timeout');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ rescuedByGroq: true }) } }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const llmRes = await callLlmJson<{ rescuedByGroq: boolean }>({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxRetries: 2,
      baseBackoffMs: 1,
      sleepFn: async () => {},
    });
    expect(llmRes.provider).toBe('groq');
    expect(llmRes.data.rescuedByGroq).toBe(true);
    const primaryCalls = calledUrls.filter((u) => u.includes('gemini-3-flash-preview'));
    expect(primaryCalls).toHaveLength(1);
  });

  it('caps checkAiReadiness to 1 model and <= 3.5s when provider sleeps 5s per model', async () => {
    vi.useFakeTimers();
    const t0 = 5_000_000;
    vi.setSystemTime(t0);

    const fetchSpy = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('slept 5s')), 5_000);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
      });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const promise = checkAiReadiness({ forceRefresh: true });
    await vi.advanceTimersByTimeAsync(3_100);
    const health = await promise;
    const elapsed = Date.now() - t0;

    vi.useRealTimers();
    expect(elapsed).toBeLessThanOrEqual(3_500);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(health.ready).toBe(false);
  });

  it('/api/ai/status?refresh=1 serves fresh 90s cache without any network fetch', async () => {
    resetAllApiRateLimits();
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: JSON.stringify({ ok: true }) }] } },
          ],
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    // Warm the cache once
    const first = await aiStatusRoute(
      new NextRequest('http://localhost/api/ai/status', {
        headers: { 'x-forwarded-for': '203.0.113.88' },
      }),
    );
    expect(first.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Even with ?refresh=1, fresh cache (< 90s) makes 0 network calls
    const second = await aiStatusRoute(
      new NextRequest('http://localhost/api/ai/status?refresh=1', {
        headers: { 'x-forwarded-for': '203.0.113.88' },
      }),
    );
    expect(second.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('skips remaining Gemini models and calls Groq exactly once on 429 hard project quota (limit: 0)', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: 'Quota exceeded for quota metric, limit: 0',
            },
          }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ rescuedByGroq: true }) } }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const res = await callLlmJson<{ rescuedByGroq: boolean }>({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxRetries: 1,
      maxModelFallbacks: 2,
      sleepFn: async () => {},
    });

    expect(res.provider).toBe('groq');
    expect(res.data.rescuedByGroq).toBe(true);
    expect(calledUrls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(1);
    expect(calledUrls.filter((u) => u.includes('api.groq.com'))).toHaveLength(1);
  });
});
