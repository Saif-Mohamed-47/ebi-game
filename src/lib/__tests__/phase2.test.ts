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
import { extractJsonFromText } from '@/lib/llm/provider';
import type { EgyptianSetting } from '@/types/game';

describe('12+ handcrafted offline fallback cases', () => {
  it('includes at least 12 distinct cases across all Egyptian settings and validates across 3, 5, 10, 12 suspects', () => {
    expect(OFFLINE_FALLBACK_CASES.length).toBeGreaterThanOrEqual(12);

    const settings: Exclude<EgyptianSetting, 'random'>[] = [
      'ahwa',
      'farah',
      'yacht_marina',
      'ezba_saeid',
      'wust_elbalad',
    ];

    for (const setting of settings) {
      for (const suspectCount of [3, 5, 10, 12]) {
        const built = buildFallbackCase({
          seed: `TEST-${setting}-${suspectCount}`,
          category: 'fictional',
          egyptianSetting: setting,
          suspectCount,
        });
        const report = validateGeneratedCaseStructure(built, suspectCount);
        expect(report.valid, report.errors.join('; ')).toBe(true);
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
            hasContradiction: false,
            multiplePossibleCulprits: true,
            reasoning: 'الأدلة لا تحسم بين s1 و s2.',
          } as never,
        };
      }

      // Attempt 2 passes verification cleanly
      return {
        provider: 'gemini' as const,
        data: {
          culpritId: 's1',
          hasContradiction: false,
          multiplePossibleCulprits: false,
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
            hasContradiction: true,
            multiplePossibleCulprits: true,
            reasoning: 'تناقض واضح في التوقيت.',
          } as never,
        };
      }
      return {
        provider: 'groq' as const,
        data: {
          title: 'قضية غير متسقة',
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

  it('rejects 10-suspect AI payloads with duplicate motives or personalities and explains clearly if falling back offline', async () => {
    let calls = 0;
    const duplicateAiCaller: LlmCaller = vi.fn(async () => {
      calls += 1;
      return {
        provider: 'gemini' as const,
        data: {
          settingLabel: 'فندق قديم في وسط البلد',
          title: 'سرقة جوهرة المعرض',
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
            culpritId: 's1',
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
});
