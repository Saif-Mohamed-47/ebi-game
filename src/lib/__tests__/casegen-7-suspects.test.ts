import { beforeEach, describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import {
  CASE_GEN_DEADLINE_MS,
  generateOrLoadCase,
  getCaseGenDeadlineMs,
  type LlmCaller,
} from '@/lib/cases/case-engine';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import type { LlmJsonCallOptions } from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import type { CaseGenTelemetry } from '@/types/cases';

function make7SuspectPayload() {
  const fb = buildFallbackCase({
    seed: 'SEVEN-SUSPECTS',
    category: 'fictional',
    egyptianSetting: 'yacht_marina',
    suspectCount: 7,
  });
  return {
    title: fb.title,
    victim: fb.victim,
    settingLabel: fb.settingLabel,
    incidentSummary: fb.incidentSummary,
    trickName: fb.trickName,
    suspects: fb.suspects.map((s) => ({
      id: s.id,
      name: s.name,
      role: s.role,
      personality: s.personality,
      alibi: s.alibi,
      motive: s.motive,
      secret: s.secret,
      isCulprit: s.isCulprit,
      telltaleFlaw: s.telltaleFlaw,
    })),
    clues: fb.clues.map((c) => ({
      id: c.id,
      round: c.round,
      title: c.title,
      description: c.description,
      isRedHerring: c.isRedHerring,
      decisive: c.decisive,
      misleadsSuspectId: c.misleadsSuspectId,
      innocentExplanation: c.innocentExplanation,
      culpritConnection: c.culpritConnection,
    })),
    keyClueId: fb.keyClueId,
    contradictions: fb.contradictions,
    discussionPrompts: fb.discussionPrompts,
    solution: fb.solution,
  };
}

describe('7-suspects case generation path', () => {
  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
  });

  it('allocates +5s deadline for 7 suspects and returns a valid 7-suspect case within budget', async () => {
    expect(getCaseGenDeadlineMs(5)).toBe(CASE_GEN_DEADLINE_MS);
    expect(getCaseGenDeadlineMs(7)).toBe(CASE_GEN_DEADLINE_MS + 5_000);

    const payload = make7SuspectPayload();
    const culpritId = payload.solution.culpritId;
    const timeouts: number[] = [];

    const caller: LlmCaller = async <T,>(opts: LlmJsonCallOptions) => {
      timeouts.push(opts.timeoutMs ?? 0);
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId,
            evidenceClueIds: [payload.keyClueId ?? 'c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الأدلة تحصر الجاني.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: payload as unknown as T,
      };
    };

    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };

    const res = await generateOrLoadCase({
      seed: 'SEVEN-TEST-1',
      category: 'fictional',
      egyptianSetting: 'yacht_marina',
      suspectCount: 7,
      bypassCache: true,
      llmCaller: caller,
      telemetry,
    });

    expect(telemetry.deadlineMs).toBe(43_000);
    expect(timeouts[0]).toBe(26_000);
    expect(res.suspects).toHaveLength(7);
    expect(res.generationMeta.verifiedByAi).toBe(true);
    expect(telemetry.servedFrom).toBe('generated');
  });

  it('retries truncated_output on 7 suspects as an infra retry without burning content attempts and delivers verified/unverified case', async () => {
    const payload = make7SuspectPayload();
    const culpritId = payload.solution.culpritId;
    let genCalls = 0;
    let secondPrompt = '';
    let maxTokensSeen = 0;

    const caller: LlmCaller = async <T,>(opts: LlmJsonCallOptions) => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId,
            evidenceClueIds: [payload.keyClueId ?? 'c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الأدلة تحصر الجاني.',
          } as unknown as T,
        };
      }
      genCalls += 1;
      maxTokensSeen = opts.maxTokens ?? 0;
      if (genCalls === 1) {
        opts.diagnosticsOut?.push({
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          attempt: 1,
          statusCode: 200,
          failureKind: 'truncated_output',
          durationMs: 4200,
          outputChars: 4000,
          error: 'Gemini output truncated at MAX_TOKENS',
        });
        throw new Error('Gemini output truncated at MAX_TOKENS');
      }
      secondPrompt = opts.userPrompt;
      return {
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        data: payload as unknown as T,
      };
    };

    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };
    const diagnostics: import('@/types/cases').CaseGenDiagnostic[] = [];

    const res = await generateOrLoadCase({
      seed: 'SEVEN-TRUNC-1',
      category: 'fictional',
      egyptianSetting: 'yacht_marina',
      suspectCount: 7,
      bypassCache: true,
      llmCaller: caller,
      telemetry,
      diagnostics,
    });

    expect(maxTokensSeen).toBe(16_384);
    expect(genCalls).toBe(2);
    expect(res.suspects).toHaveLength(7);
    expect(res.generationMeta.verifiedByAi).toBe(true);
    expect(telemetry.infraRetries).toBe(1);
    expect(diagnostics[0]?.failureKind).toBe('truncated_output');
    expect(diagnostics[0]?.hardFailures).toEqual(['provider_error:truncated_output']);
    expect(secondPrompt).toContain('truncated_output');
  });
});
