import { beforeEach, describe, expect, it } from 'vitest';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import {
  repairAiCandidate,
  validateCaseForensic,
  validateGeneratedCaseStructureTiered,
} from '@/lib/cases/case-validator';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import type { LlmJsonCallOptions, LlmJsonCallResult } from '@/lib/llm/provider';

function makeSoftFlawedAiPayload() {
  return {
    title: 'لغز المقهى القديم في وسط البلد',
    victim: 'الحاج محمود الشهاوي',
    settingLabel: 'قهوة بلدي في وسط البلد',
    incidentSummary:
      'تم العثور على الحاج محمود الشهاوي فاقداً للوعي خلف المكتب الداخلي للمقهى بعد انقطاع الكهرباء لعدة دقائق أثناء المطر.',
    trickName: 'تبديل الفاتورة وتوقيت انقطاع النور',
    suspects: [
      {
        id: 's1',
        name: 'عادل السيوفي',
        role: 'محاسب المقهى',
        personality: 'متوتر وسريع الكلام',
        alibi: 'كنت براجع الدفاتر في الصالة الخارجية وقت النور ما قطع.',
        motive: 'خلاف مالي بسبب عجز في الحسابات.',
        isCulprit: true,
        telltaleFlaw: 'ادّعى إنه راجع الدفاتر في الضلمة.',
        secret: 'أخفى دفتر الجرد الحقيقي.',
      },
      {
        id: 's2',
        name: 'طارق المنشاوي',
        role: 'مورد البن',
        personality: 'هادئ ومتزن',
        alibi: 'كنت واقف عند الباب مستني المطر يهدى.',
        motive: 'تأخر صرف مستحقاته الشهرية.',
        isCulprit: false,
        telltaleFlaw: 'اتلخبط في وقت وصوله.',
        secret: 'كان بيتفاوض مع مقهى منافس.',
      },
      {
        id: 's3',
        name: 'سمير عبد الدايم',
        role: 'صنايعي القهوة',
        personality: 'مندفع وعصبي',
        alibi: 'كنت عند النصبة بغلي الشاي.',
        motive: 'خصم أسبوع من مرتبه.',
        isCulprit: false,
        telltaleFlaw: 'كان صوته عالي قبل الحادث.',
        secret: 'كسر طقم فناجين جديد الصبح.',
      },
      {
        id: 's4',
        name: 'نادر الحلواني',
        role: 'شريك قديم',
        personality: 'غامض وقليل الكلام',
        alibi: 'كنت بتكلم في التليفون عند الرصيف.',
        motive: 'رغبته في فض الشراكة.',
        isCulprit: false,
        telltaleFlaw: 'مسح سجل المكالمات.',
        secret: 'كان بيبيع حصته من وراهم.',
      },
      {
        id: 's5',
        name: 'ممدوح العطار',
        role: 'جار المقهى',
        personality: 'فضولي وثرثار',
        alibi: 'كنت في المحل بتاعي قدام القهوة.',
        motive: 'خلاف على مساحة الرصيف.',
        isCulprit: false,
        telltaleFlaw: 'سمع صوت خبطة وما بلغش.',
        secret: 'كان بيراقب المحل بكاميرا مكسورة.',
      },
    ],
    clues: [
      {
        id: 'c1',
        round: 1,
        title: 'إيصال استلام قديم',
        description: 'إيصال ممضي بتاريخ الأسبوع اللي فات على الترابيزة.',
        isRedHerring: false, // Missing round-1 red herring!
        innocentExplanation: 'مجرد ورقة قديمة متسابه.',
        culpritConnection: 'تضليل عن الديون.',
        decisive: false,
      },
      {
        id: 'c2',
        round: 1,
        title: 'فنجان قهوة مكسور',
        description: 'بقايا فنجان جنب الباب الداخلي.',
        isRedHerring: false,
        innocentExplanation: 'وقع وقت الزحمة.',
        culpritConnection: 'حصل أثناء الارتباك.',
        decisive: false,
      },
      {
        id: 'c3',
        round: 2,
        title: 'كشاف الطوارئ',
        description: 'الكشاف كان مقفول من جوه المكتب مش من اللوحة.',
        isRedHerring: false,
        innocentExplanation: 'عطل كهرباء عادي.',
        culpritConnection: 'الجاني فصله بنفسه.',
        decisive: false,
      },
      {
        id: 'c4',
        round: 2,
        title: 'شهادة عامل الدليفري',
        description: 'شاف ظل بيتحرك ناحية الخزنة قبل النور ما يرجع.',
        isRedHerring: false,
        innocentExplanation: 'حد كان بيدور على ولاعة.',
        culpritConnection: 'عادل دخل المكتب.',
        decisive: false,
      },
      {
        id: 'c5',
        round: 3,
        title: 'حبر طازة على دفتر الجرد',
        description: 'تاريخ التعديل مكتوب بحبر لسه ما نشفش وقت انقطاع النور.',
        isRedHerring: false,
        innocentExplanation: 'اتكتب بدري.',
        culpritConnection: 'عادل عدل الدفتر في المكتب وقت الحادث.',
        decisive: false, // Missing decisive: true & keyClueId omitted!
      },
    ],
    // Soft flaw: only 1 contradiction (fewer than contradictionsCount) and missing keyClueId
    contradictions: [
      {
        id: 'con-1',
        suspectId: 's1',
        claimKey: 'place',
        claimA: 'كنت في الصالة الخارجية.',
        claimB: 'دفتر الجرد اتعدل جوه المكتب.',
        probeQuestionA: 'كنت فين بالضبط وقت النور ما قطع؟',
        probeQuestionB: 'ازاي الدفتر اتعدل في الضلمة؟',
        refutingClueId: 'c5',
      },
    ],
    discussionPrompts: ['مين كان له مصلحة في تعديل الدفتر؟'],
    solution: {
      culpritId: 's1',
      culpritName: 'عادل السيوفي',
      timeline: ['فصل الكشاف', 'عدل الدفتر', 'خرج للصالة'],
      howItWasDone: 'عادل فصل النور ودخل المكتب عدل الدفتر وضرب الحاج محمود.',
      keyCluesUsed: ['c5'],
      commonMistakes: 'التركيز على الديون القديمة.',
      trickExplanation: 'استغل انقطاع الكهرباء لتزوير الجرد.',
    },
  };
}

describe('Post-Playtest C2: Tiered Validation, Repair, and Relaxation Ladder', () => {
  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
  });

  it('repairs and accepts a playable AI case with soft structural omissions instead of falling back to offline', async () => {
    let callCount = 0;
    const llmCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      callCount += 1;
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT || opts.systemPrompt.includes('محقق') || opts.systemPrompt.includes('مدقق')) {
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: false,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الجاني هو s1 بناءً على الأدلة.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeSoftFlawedAiPayload() as unknown as T,
      };
    };

    const result = await generateOrLoadCase({
      seed: 'C2-REPRO-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller,
    });

    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(result.generationMeta.mode).toBe('ai_gemini');
    expect(result.difficultyTag).toBe('clue_deducible');
    expect(result.forensic).toBeDefined();
    expect(validateCaseForensic(result).valid).toBe(true);
  });

  it('never relaxes hard safety/sanitization errors (e.g. unrecoverable foreign script)', async () => {
    const llmCaller: LlmCaller = async <T>(): Promise<LlmJsonCallResult<T>> => {
      const flawed = makeSoftFlawedAiPayload();
      flawed.title = '漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字';
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: flawed as unknown as T,
      };
    };

    const result = await generateOrLoadCase({
      seed: 'C2-HARD-REJECT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller,
    });

    expect(result.generationMeta.mode).toBe('offline_fallback');
    expect(result.forensic).toBeDefined();
  });

  it('separates hard vs soft errors in validateGeneratedCaseStructureTiered and repairs omissions in repairAiCandidate', () => {
    const raw = makeSoftFlawedAiPayload();
    const candidate = {
      id: 'TEST-1',
      seed: 'TEST-1',
      category: 'fictional' as const,
      bannerText: 'قضية خيالية',
      settingLabel: raw.settingLabel,
      title: raw.title,
      victim: raw.victim,
      incidentSummary: raw.incidentSummary,
      trickId: 'trick-1',
      trickName: raw.trickName,
      suspectCount: 5,
      difficulty: {
        suspectCount: 5,
        cluesCount: 5,
        contradictionsCount: 3,
        maxQuestions: 10,
        labelAr: 'متوسط',
        tier: 'medium' as const,
      },
      suspects: raw.suspects.map((s) => ({ ...s, avatar: { hairStyle: 'short', hairColor: '#111', skinTone: '#e0b088', facialHair: 'none', glasses: 'none', outfit: 'casual', outfitColor: '#333', accessory: 'none' } })),
      clues: raw.clues,
      contradictions: raw.contradictions,
      discussionPrompts: raw.discussionPrompts,
      solution: raw.solution,
      generationMeta: {
        mode: 'ai_gemini' as const,
        verifiedByAi: false,
        verifierConclusion: '',
        attempts: 1,
        cached: false,
        generatedAt: Date.now(),
      },
    };

    const beforeTiered = validateGeneratedCaseStructureTiered(
      candidate as unknown as Parameters<typeof validateGeneratedCaseStructureTiered>[0],
      5,
    );
    expect(beforeTiered.valid).toBe(true);
    expect(beforeTiered.hard).toEqual([]);
    expect(beforeTiered.soft.length).toBeGreaterThan(0);

    const repaired = repairAiCandidate(
      candidate as unknown as Parameters<typeof repairAiCandidate>[0],
    );
    expect(repaired.keyClueId).toBe('c5');
    expect(repaired.clues.find((c) => c.id === 'c5')?.decisive).toBe(true);
    expect(repaired.clues.some((c) => c.round === 1 && c.isRedHerring)).toBe(true);
  });

  it('calls verifier on attempt 1 even with soft warnings, recovers on attempt 2, and salvages requiresInterrogation=false on attempt 1', async () => {
    // 1) Soft warnings on attempt 1 -> verifier MUST be called on attempt 1 (no burned attempt)
    let verifierCalls = 0;
    const salvageAttempt1Caller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        verifierCalls += 1;
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: false,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'واضحة من الأدلة.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeSoftFlawedAiPayload() as unknown as T,
      };
    };

    const salvaged = await generateOrLoadCase({
      seed: 'D5-SALVAGE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: salvageAttempt1Caller,
    });
    expect(verifierCalls).toBe(1);
    expect(salvaged.generationMeta.attempts).toBe(1);
    expect(salvaged.difficultyTag).toBe('clue_deducible');
    expect(salvaged.generationMeta.verifiedByAi).toBe(true);
    expect(salvaged.generationMeta.mode).toBe('ai_gemini');

    // 2) Verifier fails once then succeeds on attempt 2 -> attempts = 2
    let genCalls = 0;
    let verCalls = 0;
    const retryPassCaller: LlmCaller = async <T>(
      opts: LlmJsonCallOptions,
    ): Promise<LlmJsonCallResult<T>> => {
      if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
        verCalls += 1;
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c5'],
            logicalHoles:
              verCalls === 1
                ? [
                    { where: 'timeline', what: 'محتاج توضيح إضافي.' },
                    { where: 'c5', what: 'ثغرة في الدليل الحاسم.' },
                  ]
                : [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: verCalls === 1 ? 'محتاج توضيح إضافي.' : 'متسقة تماماً.',
          } as unknown as T,
        };
      }
      genCalls += 1;
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeSoftFlawedAiPayload() as unknown as T,
      };
    };

    const retried = await generateOrLoadCase({
      seed: 'D5-RETRY-2',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: retryPassCaller,
    });
    expect(genCalls).toBe(2);
    expect(verCalls).toBe(2);
    expect(retried.generationMeta.attempts).toBe(2);
    expect(retried.generationMeta.mode).toBe('ai_gemini');
    expect(retried.generationMeta.verifiedByAi).toBe(true);
  });

  it('serves warm-pool AI case when subsequent generation fails (respecting excludeCaseIds) and reports attempt count + reason on total fallback', async () => {
    const passCaller: LlmCaller = async <T>(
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
            reasoning: 'متسقة تماماً.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: makeSoftFlawedAiPayload() as unknown as T,
      };
    };

    const first = await generateOrLoadCase({
      seed: 'D5-WARM-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: passCaller,
    });
    expect(first.generationMeta.mode).toBe('ai_gemini');

    const failCaller: LlmCaller = async () => {
      throw new Error('503 Service Unavailable');
    };

    // Without excluding first.id -> warm pool returns AI case
    const fromWarm = await generateOrLoadCase({
      seed: 'D5-WARM-2',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: failCaller,
    });
    expect(fromWarm.generationMeta.mode).toBe('ai_gemini');
    expect(fromWarm.forensic).toBeDefined();

    // Excluding first.id -> cannot reuse first.id, falls back with attempts=4 & clear reason
    const totalFail = await generateOrLoadCase({
      seed: 'D5-WARM-3',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      excludeCaseIds: [first.id],
      bypassCache: true,
      llmCaller: failCaller,
    });
    expect(totalFail.id).not.toBe(first.id);
    expect(totalFail.generationMeta.mode).toBe('offline_fallback');
    expect(totalFail.generationMeta.attempts).toBe(2);
    expect(totalFail.generationMeta.failureReason).toBe('provider_error');
    expect(totalFail.generationMeta.fallbackReason).toContain('2 محاولات');
    expect(totalFail.forensic).toBeDefined();
    expect(validateCaseForensic(totalFail, { requireForensic: true }).valid).toBe(true);
  });
});
