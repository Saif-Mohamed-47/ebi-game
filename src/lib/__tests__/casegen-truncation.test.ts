import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import { callLlmJson, type LlmJsonCallOptions } from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import type { CaseGenTelemetry } from '@/types/cases';
import {
  makeAcceptingVerdict,
  makeValidPayload,
} from './fixtures/casegen-payload';

describe('truncated_output handling (R3.3)', () => {
  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
  });

  it('provider does NOT retry MAX_TOKENS with the same maxOutputTokens', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.GROQ_API_KEY;

    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            { finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"a":' }] } },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    await expect(
      callLlmJson({
        systemPrompt: 'sys',
        userPrompt: 'usr',
        maxRetries: 2,
        maxModelFallbacks: 0,
        sleepFn: async () => {},
      }),
    ).rejects.toThrow(/MAX_TOKENS/);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
    process.env.GEMINI_API_KEY = prevKey;
    if (prevGroq) process.env.GROQ_API_KEY = prevGroq;
  });

  it('retries truncated_output once with 1.5x maxTokens and stops immediately if truncated twice', async () => {
    const seenMaxTokens: number[] = [];
    const truncTwiceCaller: LlmCaller = async (opts: LlmJsonCallOptions) => {
      seenMaxTokens.push(opts.maxTokens ?? 0);
      opts.diagnosticsOut?.push({
        provider: 'gemini',
        model: 'gemini-test',
        attempt: 1,
        statusCode: 200,
        failureKind: 'truncated_output',
        durationMs: 100,
        outputChars: 200,
      });
      throw new Error('Gemini output truncated at MAX_TOKENS');
    };

    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };
    const res = await generateOrLoadCase({
      seed: 'TRUNC-TWICE',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: truncTwiceCaller,
      telemetry,
    });

    expect(res.generationMeta.mode).toBe('offline_fallback');
    expect(seenMaxTokens).toEqual([16_384, 24_576]);
    expect(telemetry.attemptKinds?.some((k) => k.kind === 'provider_error:truncated_output')).toBe(
      true,
    );

    // Single truncation followed by valid generation succeeds cleanly
    let callNum = 0;
    const truncThenOk: LlmCaller = async <T,>(opts: LlmJsonCallOptions) => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: makeAcceptingVerdict() as unknown as T,
        };
      }
      callNum += 1;
      if (callNum === 1) {
        throw new Error('Gemini output truncated at MAX_TOKENS');
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeValidPayload() as unknown as T,
      };
    };
    const okRes = await generateOrLoadCase({
      seed: 'TRUNC-RECOVER',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      bypassCache: true,
      llmCaller: truncThenOk,
    });
    expect(okRes.generationMeta.verifiedByAi).toBe(true);
  });
});
