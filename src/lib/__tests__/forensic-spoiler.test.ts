import { describe, expect, it } from 'vitest';
import { OFFLINE_FALLBACK_CASES, buildFallbackCase } from '@/data/fallback-cases';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import { validateCaseForensic } from '@/lib/cases/case-validator';
import { buildOfflineForensic } from '@/lib/cases/forensic-builder';
import type { LlmJsonCallOptions, LlmJsonCallResult } from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';

describe('forensic spoiler prevention', () => {
  it('offline forensic never contains any suspect name token or culprit role', () => {
    const c = buildFallbackCase({
      seed: 'SPOILER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 7,
    });
    const f = buildOfflineForensic(c);
    const culprit = c.suspects.find((s) => s.isCulprit)!;
    const allText = [
      f.baseline.examinerName,
      f.baseline.causeOfDeath,
      f.baseline.timeOfDeath.basis,
      f.baseline.limitations,
      ...f.baseline.injuries.flatMap((i) => [i.location, i.description]),
      ...f.baseline.labNotes.flatMap((l) => [l.sample, l.finding, l.limitation]),
      ...f.tests.flatMap((t) => [t.titleAr, t.descriptionAr, t.resultAr]),
      f.truth.trueCause,
      f.truth.fitNote,
    ].join(' ');

    for (const s of c.suspects) {
      const tokens = s.name
        .replace(/["«»]/g, '')
        .split(/\s+/)
        .filter((tok) => tok.length >= 3);
      for (const tok of tokens) {
        expect(allText).not.toContain(tok);
      }
    }
    if (culprit.role.trim().length >= 4) {
      expect(allText).not.toContain(culprit.role.trim());
    }
  });

  it('offline forensic passes validateCaseForensic for 3, 5, 7 suspects and all OFFLINE_FALLBACK_CASES', () => {
    for (const n of [3, 5, 7]) {
      const c = buildFallbackCase({
        seed: `SPOILER-N-${n}`,
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: n,
      });
      expect(validateCaseForensic(c, { requireForensic: true }).errors).toEqual([]);
    }

    const excluded: string[] = [];
    for (let i = 0; i < OFFLINE_FALLBACK_CASES.length; i += 1) {
      const c = buildFallbackCase({
        seed: `SPOILER-FB-${i}`,
        category: 'fictional',
        egyptianSetting: 'random',
        suspectCount: 5,
        excludeCaseIds: excluded,
      });
      excluded.push(c.id.split('-SPOILER-')[0]!);
      expect(validateCaseForensic(c, { requireForensic: true }).errors).toEqual([]);
    }
  });

  it('AI forensic that names a suspect in resultAr is rejected and replaced, not shown', async () => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();

    const leakyCaller: LlmCaller = async <T>(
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
            reasoning: 'سليم.',
          } as unknown as T,
        };
      }
      return {
        provider: 'gemini',
        model: 'gemini-test',
        data: {
          title: 'لغز المقهى القديم في وسط البلد',
          victim: 'الحاج محمود الشهاوي',
          settingLabel: 'قهوة بلدي في وسط البلد',
          incidentSummary: 'تم العثور على الحاج محمود الشهاوي فاقداً للوعي خلف المكتب الداخلي.',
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
          forensic: {
            baseline: {
              examinerName: 'د. حاتم',
              causeOfDeath: 'صدمة حادة',
              timeOfDeath: { from: '20:30', to: '22:45', confidence: 'medium', basis: 'حرارة الجسم' },
              injuries: [{ id: 'inj-1', location: 'الرأس', description: 'كدمة' }],
              labNotes: [{ id: 'lab-1', sample: 'مسحة', finding: 'غبار', limitation: 'حركة' }],
              limitations: 'غير حاسم',
              findingMeta: [
                { findingId: 'inj-1', consistentSuspectIds: ['s1', 's2'], misleading: false },
                { findingId: 'lab-1', consistentSuspectIds: ['s2', 's3'], misleading: true },
              ],
            },
            tests: [
              { id: 't1', kind: 'deep_autopsy', titleAr: 'تشريح', descriptionAr: 'فحص', questionCost: 2, resultAr: 'الضربة تتطابق مع عادل السيوفي.', consistentSuspectIds: ['s1'], isDecoy: false },
              { id: 't2', kind: 'toxicology', titleAr: 'سموم', descriptionAr: 'فحص', questionCost: 2, resultAr: 'سلبي.', consistentSuspectIds: ['s2'], isDecoy: true },
              { id: 't3', kind: 'trace_evidence', titleAr: 'ألياف', descriptionAr: 'فحص', questionCost: 2, resultAr: 'ألياف.', consistentSuspectIds: ['s1'], isDecoy: false },
              { id: 't4', kind: 'tod_refine', titleAr: 'توقيت', descriptionAr: 'فحص', questionCost: 2, resultAr: '21:20.', consistentSuspectIds: ['s1'], isDecoy: false },
            ],
            truth: { trueCause: 'صدمة', trueTimeOfDeath: '21:20', fitNote: 'متطابق.' },
          },
          discussionPrompts: ['مين؟'],
          solution: {
            culpritId: 's1',
            culpritName: 'عادل السيوفي',
            timeline: ['فصل الكشاف'],
            howItWasDone: 'ضربة سريعة',
            keyCluesUsed: ['c5'],
            commonMistakes: 'لا شيء',
            trickExplanation: 'حيلة',
          },
        } as unknown as T,
      };
    };

    const res = await generateOrLoadCase({
      seed: 'SPOILER-AI-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      bypassCache: true,
      llmCaller: leakyCaller,
    });

    expect(res.generationMeta.mode).toBe('ai_gemini');
    expect(res.forensic).toBeDefined();
    expect(validateCaseForensic(res, { requireForensic: true }).valid).toBe(true);
    const resultsJoined = res.forensic!.tests.map((t) => t.resultAr).join(' ');
    expect(resultsJoined).not.toContain('عادل');
    expect(resultsJoined).not.toContain('السيوفي');
  });

  it('rejects any non-decoy test with consistentSuspectIds.length === 1 and ensures all offline + generated cases have >= 2 or isDecoy', async () => {
    const c = buildFallbackCase({
      seed: 'SINGLE-SUSPECT-TEST',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const culprit = c.suspects.find((s) => s.isCulprit)!;
    const tampered = {
      ...c,
      forensic: {
        ...c.forensic!,
        tests: c.forensic!.tests.map((t, idx) =>
          idx === 0 ? { ...t, isDecoy: false, consistentSuspectIds: [culprit.id] } : t,
        ),
      },
    };
    const report = validateCaseForensic(tampered, { requireForensic: true });
    expect(report.valid).toBe(false);
    expect(report.errors.some((e) => e.includes('fewer than 2 suspects'))).toBe(true);

    // Every offline fallback case across all templates passes with zero single-suspect tests & zero name/role leaks
    const seen = new Set<string>();
    for (let i = 0; i < OFFLINE_FALLBACK_CASES.length; i += 1) {
      const fb = buildFallbackCase({
        seed: `ALL-FB-${i}`,
        category: 'fictional',
        egyptianSetting: 'random',
        suspectCount: i % 3 === 0 ? 7 : 5,
        excludeCaseIds: Array.from(seen),
      });
      seen.add(fb.id.split('-ALL-FB-')[0]!);
      const fbCulprit = fb.suspects.find((s) => s.isCulprit)!;
      for (const test of fb.forensic!.tests) {
        expect(test.consistentSuspectIds.length >= 2 || test.isDecoy === true).toBe(
          true,
        );
        for (const s of fb.suspects) {
          for (const tok of s.name.split(/\s+/).filter((w) => w.length >= 3)) {
            expect(test.resultAr).not.toContain(tok);
          }
        }
        if (fbCulprit.role.trim().length >= 4) {
          expect(test.resultAr).not.toContain(fbCulprit.role.trim());
        }
      }
    }

    // 10 generated cases (with single-suspect tests in raw AI payload) get hardened before delivery
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
    for (let g = 0; g < 10; g += 1) {
      const seed = `GEN-HARDEN-${g}`;
      const base = buildFallbackCase({
        seed,
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 3,
      });
      const caller: LlmCaller = async <T,>(
        opts: LlmJsonCallOptions,
      ): Promise<LlmJsonCallResult<T>> => {
        if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
          return {
            provider: 'gemini',
            model: 'gemini-test',
            data: {
              culpritId: base.solution.culpritId,
              evidenceClueIds: [base.keyClueId ?? 'c5'],
              logicalHoles: [],
              invalidContradictionIds: [],
              equallyImplicatedInnocentIds: [],
              requiresInterrogation: true,
              forensicNarrowsToSingleSuspect: false,
              forensicConsistent: true,
              reasoning: 'متسق.',
            } as unknown as T,
          };
        }
        return {
          provider: 'gemini',
          model: 'gemini-test',
          data: {
            ...base,
            forensic: {
              ...base.forensic!,
              tests: base.forensic!.tests.map((t, idx) =>
                idx === 0
                  ? { ...t, isDecoy: false, consistentSuspectIds: [base.solution.culpritId] }
                  : t,
              ),
            },
          } as unknown as T,
        };
      };

      const generated = await generateOrLoadCase({
        seed,
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 3,
        bypassCache: true,
        llmCaller: caller,
      });
      for (const test of generated.forensic!.tests) {
        expect(test.consistentSuspectIds.length >= 2 || test.isDecoy === true).toBe(
          true,
        );
      }
    }
  });
});
