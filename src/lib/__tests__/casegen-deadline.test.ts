import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import {
  callLlmJson,
  type AiAttemptDiagnostic,
  type LlmJsonCallOptions,
} from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { makeValidPayload } from './fixtures/casegen-payload';

describe('casegen deadline & provider budget', () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevGroqKey = process.env.GROQ_API_KEY;
  const prevProvider = process.env.LLM_PROVIDER;

  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.env.GEMINI_API_KEY = prevGeminiKey;
    process.env.GROQ_API_KEY = prevGroqKey;
    process.env.LLM_PROVIDER = prevProvider;
  });

  it('skips new llmCaller calls when remaining deadline < 6s and shrinks timeoutMs across calls', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    const timeouts: number[] = [];
    let callIdx = 0;

    const timedCaller: LlmCaller = async <T>(opts: LlmJsonCallOptions) => {
      timeouts.push(opts.timeoutMs ?? 0);
      callIdx += 1;
      if (callIdx === 1) {
        // Generator 1 takes 18s -> remaining = 24s (> 6s), verifier runs
        vi.advanceTimersByTime(18_000);
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: makeValidPayload() as unknown as T,
        };
      }
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        // Verifier 1 takes 19s -> remaining = 5s (< 6s) -> next attempt MUST NOT call llmCaller
        vi.advanceTimersByTime(19_000);
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's2',
            evidenceClueIds: [],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'خطأ.',
          } as unknown as T,
        };
      }
      throw new Error('Should not be called after deadline < 6s');
    };

    const res = await generateOrLoadCase({
      seed: 'DEADLINE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      bypassCache: true,
      llmCaller: timedCaller,
    });

    expect(callIdx).toBe(2);
    expect(timeouts[0]).toBe(22_000);
    expect(timeouts[1]).toBe(10_000);
    expect(res.generationMeta.mode).toBe('ai_gemini');
    expect(res.generationMeta.verifiedByAi).toBe(false);
  });

  it('limits Gemini models when maxModelFallbacks=1 and classifies MAX_TOKENS as truncated_output', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    delete process.env.GROQ_API_KEY;
    process.env.LLM_PROVIDER = 'gemini';

    const calledUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calledUrls.push(String(url));
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'MAX_TOKENS',
                content: { parts: [{ text: '{"title":"مبتور' }] },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const diagnostics: AiAttemptDiagnostic[] = [];
    await expect(
      callLlmJson({
        systemPrompt: 'sys',
        userPrompt: 'usr',
        maxRetries: 0,
        maxModelFallbacks: 1,
        diagnosticsOut: diagnostics,
        sleepFn: async () => {},
      }),
    ).rejects.toThrow();

    expect(calledUrls).toHaveLength(2);
    expect(diagnostics.every((d) => d.failureKind === 'truncated_output')).toBe(
      true,
    );
    expect(diagnostics.every((d) => d.outputChars === '{"title":"مبتور'.length)).toBe(
      true,
    );
  });

  it('aborts and returns fallback/unverified before 31s when fake llmCaller sleeps 30s per attempt with +30s deadlineAt', async () => {
    vi.useFakeTimers();
    const t0 = 2_000_000;
    vi.setSystemTime(t0);

    let callCount = 0;
    const sleepingCaller: LlmCaller = () => {
      callCount += 1;
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            provider: 'gemini',
            model: 'gemini-test',
            data: makeValidPayload() as never,
          });
        }, 30_000);
      });
    };

    const promise = generateOrLoadCase({
      seed: 'DEADLINE-SLEEP-30S',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      bypassCache: true,
      deadlineAt: t0 + 30_000,
      llmCaller: sleepingCaller,
    });

    await vi.advanceTimersByTimeAsync(30_050);
    const res = await promise;
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(31_000);
    expect(callCount).toBeLessThanOrEqual(2);
    expect(res.generationMeta.verifiedByAi).toBe(false);
    expect(res.id).toBeTruthy();
  });

  it('skips Groq failover completely when remaining deadline < 5s after Gemini sleeps', async () => {
    vi.useFakeTimers();
    const t0 = 3_000_000;
    vi.setSystemTime(t0);
    process.env.GEMINI_API_KEY = 'test-gemini';
    process.env.GROQ_API_KEY = 'test-groq';
    process.env.LLM_PROVIDER = 'gemini';

    const groqUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (String(url).includes('groq.com')) {
          groqUrls.push(String(url));
        }
        return new Promise<Response>((_resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error('late'));
          }, 25_000);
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
      }),
    );

    const callPromise = callLlmJson({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxRetries: 0,
      maxModelFallbacks: 0,
      deadlineAt: t0 + 20_000,
    }).catch((err: unknown) => err);

    await vi.advanceTimersByTimeAsync(20_000);
    const err = await callPromise;
    expect(err).toBeInstanceOf(Error);
    expect(groqUrls).toHaveLength(0);
  });

  it('returns immediately from retry loop when deadlineAt has already passed without calling sleepFn', async () => {
    vi.useFakeTimers();
    const t0 = 4_000_000;
    vi.setSystemTime(t0);
    process.env.GEMINI_API_KEY = 'test-gemini';
    delete process.env.GROQ_API_KEY;
    process.env.LLM_PROVIDER = 'gemini';

    const sleepFn = vi.fn(async () => {});
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    await expect(
      callLlmJson({
        systemPrompt: 'sys',
        userPrompt: 'usr',
        maxRetries: 2,
        maxModelFallbacks: 0,
        deadlineAt: t0 - 100,
        sleepFn,
      }),
    ).rejects.toThrow(/deadline|timed out/i);

    expect(sleepFn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
