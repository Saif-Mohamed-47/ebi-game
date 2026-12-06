import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OFFLINE_FALLBACK_CASES,
  buildFallbackCase,
} from '@/data/fallback-cases';
import {
  checkAndConsumeAiQuota,
  clearCaseCache,
  resetAiQuotaCounters,
} from '@/lib/cache/case-cache';
import { loadCasesDatabase } from '@/lib/cases-loader';
import {
  generateOrLoadCase,
  type LlmCaller,
} from '@/lib/cases/case-engine';
import { validateGeneratedCaseStructure } from '@/lib/cases/case-validator';
import {
  interrogateSuspect,
  resetInterrogationRuntimeCaches,
} from '@/lib/interrogation/interrogation-engine';
import { extractJsonFromText } from '@/lib/llm/provider';
import {
  containsCorruptedAiText,
  containsMidWordDot,
  containsMixedArabicLatinWord,
} from '@/lib/security/text-sanitize';

describe('24+ handcrafted offline fallback cases', () => {
  it('includes at least 24 distinct cases across all Egyptian settings and validates across 3, 5, 10, 12 suspects', () => {
    expect(OFFLINE_FALLBACK_CASES.length).toBeGreaterThanOrEqual(24);

    for (const template of OFFLINE_FALLBACK_CASES) {
      const excludeOthers = OFFLINE_FALLBACK_CASES.filter(
        (c) => c.id !== template.id,
      ).map((c) => c.id);
      for (const suspectCount of [3, 5, 10, 12]) {
        const built = buildFallbackCase({
          seed: `TEST-${template.id}-${suspectCount}`,
          category: 'fictional',
          egyptianSetting: template.setting,
          suspectCount,
          excludeCaseIds: excludeOthers,
        });
        const report = validateGeneratedCaseStructure(built, suspectCount);
        expect(report.valid, `${template.id}: ${report.errors.join('; ')}`).toBe(true);
        expect(built.suspects).toHaveLength(suspectCount);
        expect(built.suspects.filter((s) => s.isCulprit)).toHaveLength(1);
      }
    }
  });

  it('produces identical suspect order and selection for the same seed', () => {
    const a = buildFallbackCase({
      seed: 'EBI-9911',
      category: 'fictional',
      egyptianSetting: 'random',
      suspectCount: 6,
    });
    const b = buildFallbackCase({
      seed: 'EBI-9911',
      category: 'fictional',
      egyptianSetting: 'random',
      suspectCount: 6,
    });

    expect(a.title).toBe(b.title);
    expect(a.suspects.map((s) => s.id)).toEqual(b.suspects.map((s) => s.id));
  });
});

describe('Phase 2 case engine: real_old, AI generation, verification, caching, and quota', () => {
  beforeEach(() => {
    clearCaseCache();
    resetAiQuotaCounters();
  });

  it('excludes caveat cases in real_old mode and preserves sources & facts from cases.json', async () => {
    const db = loadCasesDatabase();
    const caveatIds = db.cases.filter((c) => Boolean(c.caveat)).map((c) => c.id);
    expect(caveatIds.length).toBeGreaterThan(0);

    // Even if someone tries to pass a caveat case ID, the engine must NOT serve it
    const loaded = await generateOrLoadCase({
      seed: 'EBI-HIST-1',
      category: 'real_old',
      egyptianSetting: 'random',
      suspectCount: 5,
      preferredHistoricalCaseId: caveatIds[0],
      forceFallback: true,
    });

    expect(loaded.bannerText).toBe('مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة');
    expect(caveatIds).not.toContain(loaded.historicalMeta?.sourceCaseId);
    expect(loaded.historicalMeta?.sources?.length).toBeGreaterThan(0);

    const sourceRecord = db.cases.find(
      (c) => c.id === loaded.historicalMeta?.sourceCaseId,
    );
    expect(sourceRecord).toBeDefined();
    expect(sourceRecord?.caveat).toBeUndefined();
    expect(loaded.solution.howItWasDone).toBe(sourceRecord?.resolution_ar);
  });

  it('retries AI generation when verifier detects ambiguity/mismatch, then succeeds and caches', async () => {
    let genCount = 0;
    const capturedVerifierPrompts: string[] = [];

    const mockCaller: LlmCaller = vi.fn(async (options) => {
      const isVerifier = options.systemPrompt.includes('Logic Verifier');

      if (!isVerifier) {
        genCount += 1;
        return {
          provider: 'gemini' as const,
          data: {
            settingLabel: 'قهوة بلدي في السيدة',
            title: `قضية المحاولة ${genCount}`,
            victim: 'الحاج سعيد القهوجي',
            incidentSummary:
              'انقطع النور في القهوة لمدة دقيقتين واختفت ساعة أثرية من جيب صاحب المكان.',
            trickName: 'حجة غياب مزيفة',
            suspects: [
              {
                id: 's1',
                name: 'طارق',
                role: 'صاحب المحل المجاور',
                personality: 'هادئ',
                alibi: 'كنت بره في الشارع',
                motive: 'دين قديم',
                secret: 'معاه نسخة مفتاح',
                isCulprit: true,
                telltaleFlaw: 'كدب في توقيت قطع النور',
              },
              {
                id: 's2',
                name: 'كريم',
                role: 'زبون',
                personality: 'سريع الكلام',
                alibi: 'كنت جنب الباب',
                motive: 'خلاف بسيط',
                secret: 'موبايله فصل شحن',
                isCulprit: false,
                telltaleFlaw: 'متوتر',
              },
              {
                id: 's3',
                name: 'سالم',
                role: 'صبي القهوة',
                personality: 'بسيط',
                alibi: 'عند الفحم',
                motive: 'خصم يومية',
                secret: 'بيدخن في الممر',
                isCulprit: false,
                telltaleFlaw: 'إيده عليها فحم',
              },
              {
                id: 's4',
                name: 'نبيل',
                role: 'محاسب',
                personality: 'رسمي',
                alibi: 'بيتكلم في الموبايل',
                motive: 'طمع',
                secret: 'حضر اجتماع سري',
                isCulprit: false,
                telltaleFlaw: 'اتأخر',
              },
            ],
            clues: [
              {
                id: 'c1',
                round: 1,
                title: 'لمبة الشارع',
                description: 'لمبة الشارع فضلت منورة وقت ما طارق قال الشارع كله ضلم.',
                isRedHerring: false,
                innocentExplanation: 'ممكن افتكرها طفت',
                culpritConnection: 'بيثبت كدبة طارق',
              },
              {
                id: 'c2',
                round: 2,
                title: 'فحم عند الباب',
                description: 'آثار فحم جنب باب الحمام.',
                isRedHerring: true,
                innocentExplanation: 'سالم بيعدي من هناك',
                culpritConnection: 'دليل مضلل',
              },
              {
                id: 'c3',
                round: 3,
                title: 'سلك مفصول',
                description: 'السلك اتفصل من لوحة محل طارق.',
                isRedHerring: false,
                innocentExplanation: 'تماس كهربائي',
                culpritConnection: 'يربط طارق مباشرة',
              },
              {
                id: 'c4',
                round: 1,
                title: 'شهادة بواب العمارة',
                description: 'البواب شاف نور محل طارق مطفي وقت انقطاع القهوة.',
                isRedHerring: false,
                innocentExplanation: 'كان بره دقيقة',
                culpritConnection: 'بيأكد خروج طارق وقت الحادثة',
              },
              {
                id: 'c5',
                round: 2,
                title: 'بصمة كف على اللوحة',
                description: 'آثار حديثة على غطا لوحة الكهرباء الداخلية.',
                isRedHerring: false,
                innocentExplanation: 'من صيانة الأسبوع اللي فات',
                culpritConnection: 'تطابق توقيت فصل السلك',
              },
            ],
            contradictions: ['طارق قال الشارع ضلم عكس الواقع'],
            discussionPrompts: ['مين كدب في حالة النور؟'],
            solution: {
              culpritId: 's1',
              culpritName: 'طارق',
              timeline: ['فصل السلك', 'سرق الساعة'],
              howItWasDone: 'فصل السلك من لوحته',
              keyCluesUsed: ['لمبة الشارع', 'سلك مفصول'],
              commonMistakes: 'الشك في سالم',
              trickExplanation: 'حجة غياب مزيفة',
            },
          } as never,
        };
      }

      // Verifier call
      capturedVerifierPrompts.push(options.userPrompt);
      if (genCount === 1) {
        // Attempt 1 fails verification (ambiguous culprit)
        return {
          provider: 'gemini' as const,
          data: {
            culpritId: 's2',
            evidenceClueIds: [],
            logicalHoles: [{ where: 'timeline', what: 'غير حاسم بين s1 و s2' }],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: ['s2'],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الأدلة لا تحسم بين s1 و s2.',
          } as never,
        };
      }

      // Attempt 2 passes verification cleanly
      return {
        provider: 'gemini' as const,
        data: {
          culpritId: 's1',
          evidenceClueIds: ['c1'],
          logicalHoles: [],
          invalidContradictionIds: [],
          equallyImplicatedInnocentIds: [],
          requiresInterrogation: true,
          forensicNarrowsToSingleSuspect: false,
          forensicConsistent: true,
          reasoning: 'الأدلة بتثبت إن s1 هو الجاني الوحيد.',
        } as never,
      };
    });

    const first = await generateOrLoadCase({
      seed: 'EBI-AI-1',
      category: 'inspired_by_real',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
      llmCaller: mockCaller,
    });

    expect(first.generationMeta.mode).toBe('ai_gemini');
    expect(first.generationMeta.verifiedByAi).toBe(true);
    expect(first.generationMeta.attempts).toBe(2);
    expect(first.generationMeta.cached).toBe(false);
    expect(first.bannerText).toBe('مستوحاة من حقيقية');
    expect(first.historicalMeta?.trickOriginNote).toBeTruthy();

    // Ensure verifier NEVER saw spoiler fields like isCulprit or solution
    for (const prompt of capturedVerifierPrompts) {
      expect(prompt).not.toContain('isCulprit');
      expect(prompt).not.toContain('howItWasDone');
    }

    // Second call with identical parameters must serve from cache without calling LLM
    const callCountAfterFirst = (mockCaller as ReturnType<typeof vi.fn>).mock.calls.length;
    const second = await generateOrLoadCase({
      seed: 'EBI-AI-1',
      category: 'inspired_by_real',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
      llmCaller: mockCaller,
    });

    expect(second.generationMeta.cached).toBe(true);
    expect((mockCaller as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      callCountAfterFirst,
    );
  });

  it('falls back to offline case if AI verification repeatedly fails', async () => {
    const failingVerifierCaller: LlmCaller = vi.fn(async (options) => {
      if (options.systemPrompt.includes('Logic Verifier')) {
        return {
          provider: 'groq' as const,
          data: {
            culpritId: 's_wrong',
            evidenceClueIds: [],
            logicalHoles: [{ where: 'timeline', what: 'تناقض واضح في التوقيت.' }],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'تناقض واضح في التوقيت.',
          } as never,
        };
      }
      return {
        provider: 'groq' as const,
        data: {
          title: 'قضية غير متسقة',
          victim: 'الأستاذ كريم السالم',
          incidentSummary: 'سرقة حصلت في مكان ما بالليل والمشتبهين كتير.',
          suspects: [
            { id: 's1', name: 'أ', role: 'شريك', alibi: 'في البيت', isCulprit: true },
            { id: 's2', name: 'ب', role: 'جارة', alibi: 'في الشارع', isCulprit: false },
            { id: 's3', name: 'ج', role: 'حارس', alibi: 'على الباب', isCulprit: false },
          ],
          clues: [
            { id: 'c1', round: 1, title: 'دليل 1', description: 'وصف الدليل الأول', innocentExplanation: 'عادي' },
            { id: 'c2', round: 2, title: 'دليل 2', description: 'وصف الدليل الثاني', innocentExplanation: 'عادي' },
            { id: 'c3', round: 3, title: 'دليل 3', description: 'وصف الدليل الثالث', innocentExplanation: 'عادي' },
          ],
          solution: {
            culpritId: 's1',
            culpritName: 'أ',
            howItWasDone: 'تسلل بالليل',
            trickExplanation: 'حجة غياب',
          },
        } as never,
      };
    });

    const result = await generateOrLoadCase({
      seed: 'EBI-FAIL-VERIFY',
      category: 'fictional',
      egyptianSetting: 'yacht_marina',
      suspectCount: 3,
      llmCaller: failingVerifierCaller,
    });

    expect(result.generationMeta.mode).toBe('offline_fallback');
    expect(result.generationMeta.fallbackReason).toContain('للوضع الاحتياطي');
  });

  it('enforces per-client AI rate limits and parses JSON inside markdown fences', () => {
    for (let i = 0; i < 8; i += 1) {
      expect(checkAndConsumeAiQuota('room_ip_1', 10000 + i).allowed).toBe(true);
    }
    const blocked = checkAndConsumeAiQuota('room_ip_1', 10020);
    expect(blocked.allowed).toBe(false);

    const parsed = extractJsonFromText<{ ok: boolean; n: number }>(
      '```json\n{ "ok": true, "n": 42 }\n```',
    );
    expect(parsed).toEqual({ ok: true, n: 42 });
  });

  it('rejects 10-suspect AI payloads with hard structural errors across 2 attempts and explains clearly when falling back offline', async () => {
    let calls = 0;
    const duplicateAiCaller: LlmCaller = vi.fn(async () => {
      calls += 1;
      return {
        provider: 'gemini' as const,
        data: {
          settingLabel: 'فندق قديم في وسط البلد',
          title: 'سرقة جوهرة المعرض',
          victim: 'الكونتيسة نادية رفعت',
          incidentSummary: 'اختفت جوهرة من القاعة الرئيسية أثناء انقطاع النور لمدة دقيقتين.',
          trickName: 'تشتيت انتباه',
          suspects: Array.from({ length: 10 }, (_, idx) => ({
            id: `s${idx + 1}`,
            name: `مشتبه ${idx + 1}`,
            role: `دور رقم ${idx + 1}`,
            personality: 'متحفظ وحذر في الكلام.',
            alibi: `كنت في الموقع ${idx + 1} وقت الواقعة.`,
            motive: 'خلاف قديم على حسابات ومصالح مؤجلة.',
            secret: `سر رقم ${idx + 1}`,
            isCulprit: idx === 0,
            telltaleFlaw: 'ارتباك بسيط',
          })),
          clues: Array.from({ length: 8 }, (_, idx) => ({
            id: `c${idx + 1}`,
            round: idx < 3 ? 1 : idx < 6 ? 2 : 3,
            title: `دليل ${idx + 1}`,
            description: `تفصيل الدليل رقم ${idx + 1}`,
            innocentExplanation: 'احتمال صدفة',
            culpritConnection: 'يرتبط بالواقعة',
          })),
          solution: {
            culpritId: 'missing-culprit',
            culpritName: 'مشتبه 1',
            howItWasDone: 'استغلال انقطاع النور',
            trickExplanation: 'حيلة زمنية',
          },
        } as never,
      };
    });

    const res = await generateOrLoadCase({
      seed: 'EBI-DUP10-TEST',
      category: 'inspired_by_real',
      egyptianSetting: 'wust_elbalad',
      suspectCount: 10,
      llmCaller: duplicateAiCaller,
    });

    expect(calls).toBe(2);
    expect(res.generationMeta.mode).toBe('offline_fallback');
    expect(res.generationMeta.fallbackReason).toContain('10 مشتبه فيهم');
    expect(res.suspects).toHaveLength(10);
    expect(new Set(res.suspects.map((s) => s.motive)).size).toBe(10);
  });

  it('rejects CJK foreign characters ("بال邮") and placeholder victim names ("المجني عليه (شخصية رقم 1)") and regenerates cleanly', async () => {
    let genAttempt = 0;
    const cjkAndVictimCaller: LlmCaller = vi.fn(async (opts) => {
      if (opts.systemPrompt.includes('Logic Verifier')) {
        return {
          provider: 'gemini' as const,
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c1'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الأدلة بتشير لـ s1 فقط.',
          } as never,
        };
      }

      genAttempt += 1;
      const dirtySummary =
        genAttempt === 1
          ? 'اختفى المجني عليه (شخصية رقم 1) من مكتبه بال邮 السريع وسط شكوك الموجودين.'
          : 'اختفت ساعة التاجر الحاج فؤاد السويفي من مكتبه في التوفيقية أثناء العاصفة.';

      return {
        provider: 'gemini' as const,
        data: {
          settingLabel: 'شركة تجارية بالتوفيقية',
          title: 'اختفاء ساعة الحاج فؤاد',
          victim: 'الحاج فؤاد السويفي',
          incidentSummary: dirtySummary,
          trickName: 'تبديل مفتاح',
          suspects: [
            { id: 's1', name: 'تامر الساعي', role: 'ساعي المكتب', personality: 'متحفز وبيتكلم بسرعة', alibi: 'كنت في الدور التاني', motive: 'أزمة إيجار متأخر', secret: 'معاه نسخة احتياطي', isCulprit: true, telltaleFlaw: 'كدب في التوقيت' },
            { id: 's2', name: 'سهام المحاسبة', role: 'محاسبة الضحية', personality: 'هادية ومنظمة جداً', alibi: 'كنت على مكتبي قدام الكاميرا', motive: 'تهديد بخصم مكافأة', secret: 'شافت حركة في الممر', isCulprit: false, telltaleFlaw: 'نست تقفل الدرج' },
            { id: 's3', name: 'جلال البواب', role: 'حارس العمارة', personality: 'بسيط وبيحكي بتلقائية', alibi: 'كنت قدام البوابة الرئيسية', motive: 'خلاف على الإكرامية', secret: 'نام دقيقة قبل الضهر', isCulprit: false, telltaleFlaw: 'ارتبك من صوت المدير' },
            { id: 's4', name: 'وليد الشريك', role: 'شريك تجاري قديم', personality: 'واثق وصوته عالي', alibi: 'كنت في اجتماع عملاء بره', motive: 'نزاع شراكة قديم', secret: 'سأل على المفتاح الصبح', isCulprit: false, telltaleFlaw: 'رجع متأخر للمكتب' },
          ],
          clues: [
            { id: 'c1', round: 1, title: 'كاميرا المدخل', description: 'وليد رجع المكتب بعد السرقة بـ 10 دقايق.', isRedHerring: true, innocentExplanation: 'راجع بعد الاجتماع', culpritConnection: 'مضلل' },
            { id: 'c2', round: 1, title: 'ساعة الدور التاني', description: 'تامر ساب الدور التاني في الوقت الحرج.', isRedHerring: false, innocentExplanation: 'نزل يجيب طلب', culpritConnection: 'يربط تامر بمكان الحادثة' },
            { id: 'c3', round: 2, title: 'بصمة على درج الحاج فؤاد', description: 'أثر واضح على درج المكتب الداخلي.', isRedHerring: false, innocentExplanation: 'أثر قديم', culpritConnection: 'يطابق قفاز تامر' },
            { id: 'c4', round: 2, title: 'شهادة عامل الكافيه', description: 'سهام كانت قدام الكاميرا طول الفترة.', isRedHerring: false, innocentExplanation: 'ثبوت البراءة', culpritConnection: 'يستبعد سهام' },
            { id: 'c5', round: 3, title: 'شريط الشمع المرمي', description: 'بقايا شمع نسخ مفتاح في باسكت الساعي.', isRedHerring: false, innocentExplanation: 'ظرف بريد قديم', culpritConnection: 'يثبت استنساخ المفتاح' },
          ],
          contradictions: ['تامر قال ما نزلش من الدور التاني عكس الكاميرا.'],
          discussionPrompts: ['مين نسخ المفتاح؟'],
          solution: {
            culpritId: 's1',
            culpritName: 'تامر الساعي',
            timeline: ['أخد طبعة المفتاح', 'دخل المكتب وقت الهدوء'],
            howItWasDone: 'استغل وظيفته لنسخ المفتاح بالشمع ودخل المكتب.',
            keyCluesUsed: ['ساعة الدور التاني', 'شريط الشمع المرمي'],
            commonMistakes: 'الشك في وليد وجلال.',
            trickExplanation: 'استنساخ مفتاح بشمع الأظرف.',
          },
        } as never,
      };
    });

    const generated = await generateOrLoadCase({
      seed: 'EBI-CJK-VICTIM',
      category: 'inspired_by_real',
      egyptianSetting: 'wust_elbalad',
      suspectCount: 4,
      llmCaller: cjkAndVictimCaller,
    });

    expect(genAttempt).toBe(2);
    expect(generated.generationMeta.mode).toBe('ai_gemini');
    expect(generated.incidentSummary).not.toContain('邮');
    expect(generated.incidentSummary).not.toContain('شخصية رقم 1');
    expect(generated.incidentSummary).toContain('الحاج فؤاد');
  });

  it('rejects mixed Arabic+Latin tokens ("شoukry", "الشamy"), mid-word dots ("الس.وهاجي"), and Cyrillic/CJK while allowing whole-word Rolex & Mac', async () => {
    expect(containsMixedArabicLatinWord('شoukry')).toBe(true);
    expect(containsMixedArabicLatinWord('الشamy')).toBe(true);
    expect(containsMixedArabicLatinWord('ساعة Rolex ذهبية مع لابتوب Mac')).toBe(false);

    expect(containsMidWordDot('الس.وهاجي')).toBe(true);
    expect(containsMidWordDot('وصل الساعة 10.5 وخرج. بعدها نام.')).toBe(false);

    expect(containsCorruptedAiText('شخص روسي привет في التقرير')).toBe(true);
    expect(containsCorruptedAiText('كان لابس ساعة Rolex وماسك جهاز Mac في الشارع')).toBe(false);

    let attempt = 0;
    const mixedScriptCaller: LlmCaller = vi.fn(async (opts) => {
      if (opts.systemPrompt.includes('Logic Verifier')) {
        return {
          provider: 'gemini' as const,
          data: {
            culpritId: 's1',
            evidenceClueIds: ['c1'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'الأدلة تحسم تورط s1.',
          } as never,
        };
      }

      attempt += 1;
      const dirty = attempt === 1;
      return {
        provider: 'gemini' as const,
        data: {
          settingLabel: 'مكتب تحف في وسط البلد',
          title: 'سرقة ساعة Rolex وملف Mac',
          victim: 'الأستاذ ماجد الطوخي',
          incidentSummary:
            'اختفت ساعة Rolex الذهبية وجهاز Mac من مكتب الأستاذ ماجد الطوخي في وسط البلد وقت المطر.',
          trickName: 'نسخ البطاقة الممغنطة',
          suspects: [
            {
              id: 's1',
              name: dirty ? 'علاء شoukry' : 'علاء شكري',
              role: dirty ? 'مساعد الشamy المالي' : 'مساعد مالي',
              personality: 'هادئ وواثق وبيتكلم باختصار.',
              alibi: dirty ? 'كنت عند الس.وهاجي في الدور الأول' : 'كنت عند المحاسب السوهاجي في الدور الأول',
              motive: 'مديونية بنكية عاجلة',
              secret: 'نسخ كارت الدخول',
              isCulprit: true,
              telltaleFlaw: 'دخل الدور التاني الساعة 9 رغم إنكاره',
            },
            {
              id: 's2',
              name: 'دينا المنسي',
              role: 'سكرتيرة',
              personality: 'دقيقة ومرتبة وبتتكلم برسمية.',
              alibi: 'كنت على مكتب الاستقبال',
              motive: 'رفض زيادة المرتب',
              secret: 'سابت الدرج مفتوح دقيقة',
              isCulprit: false,
              telltaleFlaw: 'نسيت تقفل الخزنة',
            },
            {
              id: 's3',
              name: 'رامي جاد',
              role: 'حارس أمن',
              personality: 'مندفع وصوته عالي شوية.',
              alibi: 'كنت قدام المدخل الرئيسي',
              motive: 'خصم حافز الشهر',
              secret: 'كان بيسمع ماتش',
              isCulprit: false,
              telltaleFlaw: 'كاميرا الاستقبال فصلت عنده',
            },
            {
              id: 's4',
              name: 'ناهد سالم',
              role: 'مصممة ديكور',
              personality: 'مرحة وبتحكي بالتفصيل.',
              alibi: 'كنت في المعرض المجاور',
              motive: 'نزاع على عقد تصميم',
              secret: 'سألت على موديل Mac الجديد',
              isCulprit: false,
              telltaleFlaw: 'معاها كتالوج المكتب',
            },
          ],
          clues: [
            { id: 'c1', round: 1, title: 'كاميرا السلم', description: 'دينا فضلت في الاستقبال طول الوقت.', isRedHerring: false, innocentExplanation: 'شغل طبيعي', culpritConnection: 'يستبعد دينا' },
            { id: 'c2', round: 1, title: 'بصمة على جهاز Mac', description: 'أثر قديم لرامي على طرف مكتب لابتوب Mac.', isRedHerring: true, innocentExplanation: 'نقل الترابيزة الصبح', culpritConnection: 'دليل مضلل' },
            { id: 'c3', round: 2, title: 'سجل كارت الدخول', description: 'كارت الصيانة فتح باب مكتب ساعة Rolex الساعة 9:10.', isRedHerring: false, innocentExplanation: 'فحص إنذار', culpritConnection: 'يطابق وقت اختفاء علاء' },
            { id: 'c4', round: 2, title: 'شهادة السوهاجي', description: 'أكد إنه ما شافش علاء في الدور الأول وقتها.', isRedHerring: false, innocentExplanation: 'سوء تفاهم', culpritConnection: 'يكسر حجة غياب علاء' },
            { id: 'c5', round: 3, title: 'علبة الساعة الفاضية', description: 'لقوها في درج شغله بعد الجرد.', isRedHerring: false, innocentExplanation: 'تشابه علب', culpritConnection: 'يدين علاء شكري' },
          ],
          contradictions: ['علاء قال كان في الدور الأول عكس سجل الدخول.'],
          discussionPrompts: ['مين فتح الباب بالكارت المنسوخ؟'],
          solution: {
            culpritId: 's1',
            culpritName: 'علاء شكري',
            timeline: ['نسخ الكارت', 'دخل المكتب وقت المطر'],
            howItWasDone: 'استخدم بطاقة دخول منسوخة لفتح المكتب وأخد الساعة.',
            keyCluesUsed: ['سجل كارت الدخول', 'شهادة السوهاجي'],
            commonMistakes: 'الشك في رامي.',
            trickExplanation: 'استنساخ بطاقة الدخول.',
          },
        } as never,
      };
    });

    const cleanedCase = await generateOrLoadCase({
      seed: 'EBI-MIXED-BRANDS',
      category: 'fictional',
      egyptianSetting: 'wust_elbalad',
      suspectCount: 4,
      llmCaller: mixedScriptCaller,
    });

    expect(attempt).toBe(1);
    expect(cleanedCase.generationMeta.mode).toBe('ai_gemini');
    expect(cleanedCase.title).toContain('Rolex');
    expect(cleanedCase.title).toContain('Mac');
    expect(JSON.stringify(cleanedCase)).not.toContain('شoukry');
    expect(JSON.stringify(cleanedCase)).not.toContain('الشamy');
    expect(JSON.stringify(cleanedCase)).not.toContain('الس.وهاجي');
    expect(JSON.stringify(cleanedCase)).not.toContain('привет');

    // Interrogation sanitizer rejects mixed Arabic+Latin ("شoukry", "الشamy") and mid-word dot ("الس.وهاجي"), retries once cleanly
    resetInterrogationRuntimeCaches();
    let intAttempt = 0;
    const intMockCaller = vi.fn(async () => {
      intAttempt += 1;
      if (intAttempt === 1) {
        return {
          provider: 'gemini' as const,
          data: {
            answer: 'اسمي علاء شoukry من الشamy وكنت عند الس.وهاجي وقتها.',
            expression: 'nervous',
          } as never,
        };
      }
      return {
        provider: 'gemini' as const,
        data: {
          answer: 'أنا كنت في الدور الأول ومعايا ساعة Rolex بتاعتي ومش علاقاتي بسرقة الجهاز.',
          expression: 'confident',
        } as never,
      };
    });

    const intReply = await interrogateSuspect({
      caseData: cleanedCase,
      suspectId: 's1',
      playerName: 'سيف',
      question: 'كنت فين وقت اختفاء الساعة؟',
      historyForSuspect: [],
      llmCaller: intMockCaller,
    });

    expect(intAttempt).toBe(2);
    expect(intReply.mode).toBe('ai_gemini');
    expect(intReply.answer).toContain('Rolex');
    expect(intReply.answer).not.toContain('شoukry');
    expect(intReply.answer).not.toContain('الس.وهاجي');
  });

  it('omits fallbackReason banner when host explicitly selects forceFallback and removes "للغرفة" from quota wording', async () => {
    const manualFallback = await generateOrLoadCase({
      seed: 'EBI-MANUAL-FB',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      forceFallback: true,
    });

    expect(manualFallback.generationMeta.mode).toBe('offline_fallback');
    expect(manualFallback.generationMeta.fallbackReason).toBeUndefined();
    expect(manualFallback.generationMeta.verifiedByAi).toBe(false);
    expect(manualFallback.generationMeta.verifierConclusion).toBe('');

    for (let i = 0; i < 8; i += 1) {
      checkAndConsumeAiQuota('ip_msg_test', 20000 + i);
    }
    const blocked = checkAndConsumeAiQuota('ip_msg_test', 20050);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).not.toContain('للغرفة');
    expect(blocked.reason).toContain('قضية احتياطية');
  });
});
