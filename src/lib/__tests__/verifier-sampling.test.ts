import { beforeEach, describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import {
  buildCaseCacheKey,
  clearCaseCache,
  setSharedCachedCase,
} from '@/lib/cache/case-cache';
import {
  applyVerificationMeta,
  decideCacheRecheck,
  resolveCacheRecheckDecision,
  resolveDeterministicSampling,
} from '@/lib/cases/case-budget';
import {
  generateOrLoadCase,
  recheckServedCase,
  type LlmCaller,
} from '@/lib/cases/case-engine';
import type { CaseGenTelemetry } from '@/types/cases';

describe('F5 Batch 4: deterministic verifier sampling', () => {
  beforeEach(() => {
    clearCaseCache();
  });

  it('resolveDeterministicSampling enforces caseSeq 1,4,7 due, 2,3,5,6 not due, consecutiveStructural>=2 override, and missing store fail-safe', () => {
    const seqExpectations = [
      { servedBefore: 0, caseSeq: 1, due: true },
      { servedBefore: 1, caseSeq: 2, due: false },
      { servedBefore: 2, caseSeq: 3, due: false },
      { servedBefore: 3, caseSeq: 4, due: true },
      { servedBefore: 4, caseSeq: 5, due: false },
      { servedBefore: 5, caseSeq: 6, due: false },
      { servedBefore: 6, caseSeq: 7, due: true },
    ];

    for (const item of seqExpectations) {
      const res = resolveDeterministicSampling({
        servedBefore: item.servedBefore,
        consecutiveStructural: 0,
        hasStoredRoom: true,
      });
      expect(res.caseSeq).toBe(item.caseSeq);
      expect(res.samplingDue).toBe(item.due);
    }

    // consecutiveStructural >= 2 forces samplingDue even when caseSeq=2
    const forced = resolveDeterministicSampling({
      servedBefore: 1,
      consecutiveStructural: 2,
      hasStoredRoom: true,
    });
    expect(forced.caseSeq).toBe(2);
    expect(forced.samplingDue).toBe(true);

    // Missing stored room -> fails safe to caseSeq=1 (due)
    const noStore = resolveDeterministicSampling({
      servedBefore: 5,
      consecutiveStructural: 0,
      hasStoredRoom: false,
    });
    expect(noStore.caseSeq).toBe(1);
    expect(noStore.samplingDue).toBe(true);
  });

  it('re-checks unverified cached AI case when samplingDue is true and marks verificationSource=cache_recheck', async () => {
    const seed = 'CACHE-RECHECK-1';
    const fb = buildFallbackCase({
      seed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedCached = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-CACHED-STRUCT-1',
        generationMeta: {
          ...fb.generationMeta,
          mode: 'ai_gemini',
        },
      },
      { verifierRan: false, verificationMs: 0 },
    );

    const cacheKey = buildCaseCacheKey({
      seed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    await setSharedCachedCase(cacheKey, unverifiedCached);

    let verifierCalls = 0;
    const llmCaller: LlmCaller = async <T>() => {
      verifierCalls += 1;
      const verdictData = {
        culpritId: fb.solution.culpritId,
        logicalHoles: [],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'تم التحقق من الكاش',
      };
      return {
        data: verdictData as unknown as T,
        rawText: JSON.stringify(verdictData),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };

    const prevGem = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'fake-test-key';
    try {
      const result = await generateOrLoadCase({
        seed,
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
        samplingDue: true,
        llmCaller,
        telemetry,
      });
      expect(verifierCalls).toBe(1);
      expect(result.generationMeta.verifiedByAi).toBe(true);
      expect(telemetry.verifierRan).toBe(true);
      expect(telemetry.verification).toBe('ai');
      expect(telemetry.verificationSource).toBe('cache_recheck');
      expect(telemetry.verificationMs).toBeGreaterThan(0);
    } finally {
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
    }
  });

  it('decideCacheRecheck evaluates samplingDue, cachedVerified, canVerify, and remainingMs', () => {
    expect(
      decideCacheRecheck({
        samplingDue: true,
        cachedVerified: false,
        canVerify: true,
        remainingMs: 5_000,
        minVerifierMs: 4_000,
      }),
    ).toBe(true);
    expect(
      decideCacheRecheck({
        samplingDue: false,
        cachedVerified: false,
        canVerify: true,
        remainingMs: 5_000,
        minVerifierMs: 4_000,
      }),
    ).toBe(false);
    expect(
      decideCacheRecheck({
        samplingDue: true,
        cachedVerified: true,
        canVerify: true,
        remainingMs: 5_000,
        minVerifierMs: 4_000,
      }),
    ).toBe(false);
    expect(
      decideCacheRecheck({
        samplingDue: true,
        cachedVerified: false,
        canVerify: true,
        remainingMs: 3_000,
        minVerifierMs: 4_000,
      }),
    ).toBe(false);
  });

  it('samplingDue triggers cache_recheck on unverified cache hit and skips verified cache hit (already_verified)', async () => {
    const seed = 'RECHECK-SAMPLING-1';
    const fb = buildFallbackCase({
      seed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedCached = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-RECHECK-1',
        generationMeta: { ...fb.generationMeta, mode: 'ai_gemini' },
      },
      { verifierRan: false, verificationMs: 0 },
    );
    const cacheKey = buildCaseCacheKey({
      seed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    await setSharedCachedCase(cacheKey, unverifiedCached);

    let calls = 0;
    const llmCaller: LlmCaller = async <T>() => {
      calls += 1;
      const verdictData = {
        culpritId: fb.solution.culpritId,
        logicalHoles: [],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'ok',
      };
      return {
        data: verdictData as unknown as T,
        rawText: JSON.stringify(verdictData),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const telemetry1: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };
    const r1 = await generateOrLoadCase({
      seed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
      samplingDue: true,
      llmCaller,
      telemetry: telemetry1,
    });
    expect(calls).toBe(1);
    expect(telemetry1.verificationSource).toBe('cache_recheck');
    expect(r1.generationMeta.verifiedByAi).toBe(true);

    // Second call: cached case is now verified -> already_verified and 0 verifier calls
    const telemetry2: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };
    const r2 = await generateOrLoadCase({
      seed,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
      samplingDue: true,
      llmCaller,
      telemetry: telemetry2,
    });
    expect(calls).toBe(1);
    expect(telemetry2.verificationSource).toBe('already_verified');
    expect(r2.generationMeta.verifiedByAi).toBe(true);

    expect(
      resolveCacheRecheckDecision({
        samplingDue: true,
        cachedVerified: true,
        canVerify: true,
        remainingMs: 10_000,
        minVerifierMs: 4_000,
      }),
    ).toEqual({ recheck: false, reason: 'already_verified' });

    const directRecheck = await recheckServedCase({
      caseData: unverifiedCached,
      llmCaller,
    });
    expect(calls).toBe(2);
    expect(directRecheck.status).toBe('rechecked');
    expect(directRecheck.verificationSource).toBe('cache_recheck');
    expect(directRecheck.verifiedByAi).toBe(true);
  });
});
