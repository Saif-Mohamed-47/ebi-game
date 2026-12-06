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
});
