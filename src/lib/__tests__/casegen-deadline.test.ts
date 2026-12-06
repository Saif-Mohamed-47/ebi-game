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

function makeValidPayload() {
  return {
    title: 'لغز المقهى القديم في وسط البلد',
    victim: 'الحاج محمود الشهاوي',
    settingLabel: 'قهوة بلدي في وسط البلد',
    incidentSummary:
      'تم العثور على الحاج محمود الشهاوي فاقداً للوعي خلف المكتب الداخلي للمقهى بعد انقطاع الكهرباء.',
    trickName: 'تبديل الفاتورة',
    suspects: [
      { id: 's1', name: 'عادل السيوفي', role: 'محاسب', personality: 'متوتر', alibi: 'في الصالة.', motive: 'عجز مالي.', isCulprit: true, telltaleFlaw: 'توقيت.', secret: 'أخفى الدفتر.' },
      { id: 's2', name: 'طارق المنشاوي', role: 'مورد', personality: 'هادئ', alibi: 'عند الباب.', motive: 'تأخر صرف.', isCulprit: false, telltaleFlaw: 'ارتباك.', secret: 'مفاوضات.' },
      { id: 's3', name: 'سمير الدايم', role: 'صنايعي', personality: 'عصبي', alibi: 'عند النصبة.', motive: 'خصم راتب.', isCulprit: false, telltaleFlaw: 'صوت عالي.', secret: 'كسر فنجان.' },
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
  };
}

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
