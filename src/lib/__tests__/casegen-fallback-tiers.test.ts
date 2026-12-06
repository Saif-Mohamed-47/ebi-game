import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearCaseCache,
  clearWarmPool,
  takeFromWarmPool,
} from '@/lib/cache/case-cache';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import type { LlmJsonCallOptions, LlmJsonCallResult } from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';

function makeValidBasePayload(overrides: Record<string, unknown> = {}) {
  return {
    title: 'لغز المقهى القديم في وسط البلد',
    victim: 'الحاج محمود الشهاوي',
    settingLabel: 'قهوة بلدي في وسط البلد',
    incidentSummary:
      'تم العثور على الحاج محمود الشهاوي فاقداً للوعي خلف المكتب الداخلي للمقهى بعد انقطاع الكهرباء لعدة دقائق.',
    trickName: 'تبديل الفاتورة وتوقيت انقطاع النور',
    suspects: [
      { id: 's1', name: 'عادل السيوفي', role: 'محاسب', personality: 'متوتر', alibi: 'في الصالة.', motive: 'عجز مالي.', isCulprit: true, telltaleFlaw: 'توقيت.', secret: 'أخفى الدفتر.' },
      { id: 's2', name: 'طارق المنشاوي', role: 'مورد', personality: 'هادئ', alibi: 'عند الباب.', motive: 'تأخر صرف.', isCulprit: false, telltaleFlaw: 'ارتباك.', secret: 'مفاوضات.' },
      { id: 's3', name: 'سمير الدايم', role: 'صنايعي', personality: 'عصبي', alibi: 'عند النصبة.', motive: 'خصم راتب.', isCulprit: false, telltaleFlaw: 'صوت عالي.', secret: 'كسر فنجان.' },
      { id: 's4', name: 'نادر الحلواني', role: 'شريك', personality: 'غامض', alibi: 'على الرصيف.', motive: 'فض شراكة.', isCulprit: false, telltaleFlaw: 'مسح سجل.', secret: 'بيع حصة.' },
      { id: 's5', name: 'ممدوح العطار', role: 'جار', personality: 'فضولي', alibi: 'في محله.', motive: 'خلاف رصيف.', isCulprit: false, telltaleFlaw: 'سمع صوت.', secret: 'كاميرا.' },
    ],
    clues: [
      { id: 'c1', round: 1, title: 'إيصال قديم', description: 'إيصال على الترابيزة.', isRedHerring: true, misleadsSuspectId: 's2', innocentExplanation: 'ورقة قديمة.', culpritConnection: 'تضليل.', decisive: false },
      { id: 'c2', round: 1, title: 'فنجان مكسور', description: 'فنجان جنب الباب.', isRedHerring: false, innocentExplanation: 'زحمة.', culpritConnection: 'ارتباك.', decisive: false },
      { id: 'c3', round: 2, title: 'كشاف الطوارئ', description: 'مقفول من المكتب.', isRedHerring: false, innocentExplanation: 'عطل.', culpritConnection: 'فصل النور.', decisive: false },
      { id: 'c4', round: 2, title: 'شهادة الدليفري', description: 'ظل عند الخزنة.', isRedHerring: false, innocentExplanation: 'عابر.', culpritConnection: 'دخل المكتب.', decisive: false },
      { id: 'c5', round: 3, title: 'حبر طازة', description: 'تعديل في الدفتر.', isRedHerring: false, innocentExplanation: 'بدري.', culpritConnection: 'عدل الدفتر.', decisive: true },
    ],
    keyClueId: 'c5',
    contradictions: [
      { id: 'con-1', suspectId: 's1', claimKey: 'place', claimA: 'في الصالة.', claimB: 'في المكتب.', probeQuestionA: 'كنت فين؟', probeQuestionB: 'ومين عدل الدفتر؟', refutingClueId: 'c5' },
      { id: 'con-2', suspectId: 's2', claimKey: 'time', claimA: 'وصلت متأخر.', claimB: 'شوفتك بدري.', probeQuestionA: 'وصلت امتى؟', probeQuestionB: 'ليه اتشفت بدري؟', refutingClueId: 'c3' },
      { id: 'con-3', suspectId: 's3', claimKey: 'object', claimA: 'ما قربتش.', claimB: 'بصمتك هناك.', probeQuestionA: 'لمست الكشاف؟', probeQuestionB: 'ليه بصمتك عليه؟', refutingClueId: 'c4' },
    ],
    discussionPrompts: ['مين كان له مصلحة؟'],
    solution: {
      culpritId: 's1',
      culpritName: 'عادل السيوفي',
      timeline: ['فصل الكشاف', 'عدل الدفتر'],
      howItWasDone: 'عادل فصل النور ودخل المكتب.',
      keyCluesUsed: ['c5'],
      commonMistakes: 'التركيز على الديون.',
      trickExplanation: 'استغلال انقطاع النور.',
    },
    ...overrides,
  };
}

describe('casegen fallback tiers', () => {
  const originalFlag = process.env.EBI_UNVERIFIED_AI_FALLBACK;

  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
    delete process.env.EBI_UNVERIFIED_AI_FALLBACK;
  });

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.EBI_UNVERIFIED_AI_FALLBACK;
    } else {
      process.env.EBI_UNVERIFIED_AI_FALLBACK = originalFlag;
    }
  });

  it('returns unverified AI case instead of offline fallback when all verifier attempts reject', async () => {
    const rejectingCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's2',
            evidenceClueIds: ['c1'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'اشتباه في s2.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeValidBasePayload() as unknown as T,
      };
    };

    const res = await generateOrLoadCase({
      seed: 'TIER-UNVER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: rejectingCaller,
    });

    expect(res.generationMeta.mode).toBe('ai_gemini');
    expect(res.generationMeta.verifiedByAi).toBe(false);
    expect(res.generationMeta.fallbackReason).toContain('wrong_culprit');
  });

  it('never stores unverified cases in the warm pool', async () => {
    const rejectingCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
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
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeValidBasePayload() as unknown as T,
      };
    };

    await generateOrLoadCase({
      seed: 'TIER-NOWARM-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: rejectingCaller,
    });

    expect(takeFromWarmPool({ category: 'fictional', suspectCount: 5 })).toBeNull();
  });

  it('keeps offline fallback when EBI_UNVERIFIED_AI_FALLBACK is off', async () => {
    process.env.EBI_UNVERIFIED_AI_FALLBACK = 'off';
    const rejectingCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's2',
            evidenceClueIds: [],
            logicalHoles: [{ where: 'timeline', what: 'خلل' }],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'خلل.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeValidBasePayload() as unknown as T,
      };
    };

    const res = await generateOrLoadCase({
      seed: 'TIER-OFF-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: rejectingCaller,
    });

    expect(res.generationMeta.mode).toBe('offline_fallback');
  });

  it('prefers the candidate with the fewest soft warnings when several exist', async () => {
    let genAttempt = 0;
    const mixedSoftCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: null,
            evidenceClueIds: [],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'غامضة.',
          } as unknown as T,
        };
      }
      genAttempt += 1;
      if (genAttempt === 1) {
        // 1 soft warning (only 1 contradiction instead of 3)
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: makeValidBasePayload({
            title: 'قضية محاولة أولى أنظف',
            contradictions: [
              { id: 'con-1', suspectId: 's1', claimKey: 'place', claimA: 'أ', claimB: 'ب', probeQuestionA: 'س1', probeQuestionB: 'س2', refutingClueId: 'c5' },
            ],
          }) as unknown as T,
        };
      }
      // Subsequent attempts: 0 soft warnings (clean!)
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeValidBasePayload({
          title: 'قضية محاولة تانية بدون أي تحذير',
        }) as unknown as T,
      };
    };

    const res = await generateOrLoadCase({
      seed: 'TIER-FEWEST-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: mixedSoftCaller,
    });

    expect(res.generationMeta.mode).toBe('ai_gemini');
    expect(res.title).toBe('قضية محاولة تانية بدون أي تحذير');
  });

  it('reports the hard failure code in fallbackReason', async () => {
    const holeCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c5'],
            logicalHoles: [
              { where: 'c2 vs c3', what: 'تناقض في المكان' },
              { where: 'c5', what: 'ثغرة في الدليل الحاسم' },
            ],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'ثغرة منطقية.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeValidBasePayload() as unknown as T,
      };
    };

    const res = await generateOrLoadCase({
      seed: 'TIER-CODE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: holeCaller,
    });

    expect(res.generationMeta.fallbackReason).toContain('logical_hole');
  });

  it('repairs corrupted mixed Arabic/Latin text and mid-word dots on attempt 1 without falling back', async () => {
    const corruptedBase = makeValidBasePayload({
      title: 'لغز د.أحمد في الس.وهاجي',
    });
    corruptedBase.suspects[1] = {
      ...corruptedBase.suspects[1]!,
      name: 'الشamy',
    };

    const repairedCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الأدلة تشير لعادل.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: corruptedBase as unknown as T,
      };
    };

    const res = await generateOrLoadCase({
      seed: 'TIER-REPAIR-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: repairedCaller,
    });

    expect(res.generationMeta.mode).toBe('ai_gemini');
    expect(res.generationMeta.verifiedByAi).toBe(true);
    expect(res.generationMeta.attempts).toBe(1);
    expect(res.title).toContain('د. أحمد');
    expect(res.title).not.toContain('الس.وهاجي');
    expect(res.suspects[1]!.name).not.toContain('amy');
  });

  it('classifies provider_error with failureKind in diagnostics instead of bare provider_error', async () => {
    const diagnostics: import('@/types/cases').CaseGenDiagnostic[] = [];
    const truncCaller: LlmCaller = async (opts) => {
      opts.diagnosticsOut?.push({
        provider: 'gemini',
        model: 'gemini-test',
        attempt: 1,
        statusCode: 200,
        failureKind: 'truncated_output',
        durationMs: 120,
        outputChars: 99,
      });
      throw new Error('Gemini output truncated at MAX_TOKENS');
    };

    const res = await generateOrLoadCase({
      seed: 'TIER-DIAG-KIND',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      bypassCache: true,
      llmCaller: truncCaller,
      diagnostics,
    });

    expect(res.generationMeta.mode).toBe('offline_fallback');
    expect(diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(diagnostics[0]!.failureKind).toBe('truncated_output');
    expect(diagnostics[0]!.hardFailures).toEqual(['provider_error:truncated_output']);
    expect(diagnostics[0]!.hardFailures).not.toEqual(['provider_error']);
  });
});
