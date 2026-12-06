import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import {
  applyVerificationMeta,
  shouldRunVerifier,
} from '@/lib/cases/case-budget';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import type { CaseGenTelemetry } from '@/types/cases';

describe('F4 Batch 3: verifier truthfulness & sampling', () => {
  it('shouldRunVerifier: hard failures always skip', () => {
    expect(
      shouldRunVerifier({
        hard: ['missing_culprit'],
        soft: ['dup_contradiction'],
        hasCustomCaller: true,
        samplingDue: true,
      }),
    ).toBe(false);
  });

  it('shouldRunVerifier: any soft warning runs the verifier', () => {
    expect(
      shouldRunVerifier({
        hard: [],
        soft: ['dup_contradiction'],
        hasCustomCaller: false,
        samplingDue: false,
      }),
    ).toBe(true);
  });

  it('shouldRunVerifier: clean gate skips unless sampling is due', () => {
    expect(
      shouldRunVerifier({
        hard: [],
        soft: [],
        hasCustomCaller: false,
        samplingDue: false,
      }),
    ).toBe(false);

    expect(
      shouldRunVerifier({
        hard: [],
        soft: [],
        hasCustomCaller: false,
        samplingDue: true,
      }),
    ).toBe(true);
  });

  it('applyVerificationMeta marks structural_only with verificationMs=0', () => {
    const fb = buildFallbackCase({
      seed: 'VER-META-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const marked = applyVerificationMeta(fb, {
      verifierRan: false,
      verificationMs: 0,
    });
    expect(marked.generationMeta.verifiedByAi).toBe(false);
    expect(marked.generationMeta.verifierRan).toBe(false);
    expect(marked.generationMeta.verification).toBe('structural_only');
    expect(marked.generationMeta.verifierConclusion).not.toContain('الكامل');
  });

  it('generateOrLoadCase with a custom llmCaller always sets verification=ai', async () => {
    const fb = buildFallbackCase({
      seed: 'VER-CALLER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const rawPayload = {
      title: fb.title,
      victim: fb.victim,
      incidentSummary: fb.incidentSummary,
      suspects: fb.suspects.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        personality: s.personality,
        alibi: s.alibi,
        motive: s.motive,
        isCulprit: s.id === fb.solution.culpritId,
        secret: s.secret,
      })),
      contradictions: fb.contradictions,
      clues: fb.clues,
      discussionPrompts: fb.discussionPrompts,
      solution: fb.solution,
    };

    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };

    let callIdx = 0;
    const llmCaller: LlmCaller = async <T>() => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          data: rawPayload as unknown as T,
          rawText: JSON.stringify(rawPayload),
          provider: 'gemini' as const,
          model: 'gemini-test',
        };
      }
      const verdictData = {
        culpritId: fb.solution.culpritId,
        logicalHoles: [],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'تمام',
      };
      return {
        data: verdictData as unknown as T,
        rawText: JSON.stringify(verdictData),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const prevGem = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'fake-test-key';
    try {
      const c = await generateOrLoadCase({
        seed: 'VER-CUSTOM-CALLER',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
        bypassCache: true,
        llmCaller,
        telemetry,
      });
      expect(c.generationMeta.verifiedByAi).toBe(true);
      expect(telemetry.verifierRan).toBe(true);
      expect(telemetry.verification).toBe('ai');
      expect(telemetry.verificationMs).toBeGreaterThan(0);
    } finally {
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
    }
  });

  it('sanitized client payload never claims verified for structural_only', () => {
    const fb = buildFallbackCase({
      seed: 'VER-SAN-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const structural = applyVerificationMeta(
      {
        ...fb,
        generationMeta: {
          ...fb.generationMeta,
          mode: 'ai_gemini',
        },
      },
      { verifierRan: false, verificationMs: 0 },
    );
    const sanitized = sanitizeCaseForClient(structural);
    expect(sanitized.generationMeta.verifiedByAi).toBe(false);
    expect(sanitized.generationMeta.verifierConclusion).toBe('');
  });
});
