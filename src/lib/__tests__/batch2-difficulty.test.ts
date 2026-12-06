import { describe, expect, it, vi } from 'vitest';
import { OFFLINE_FALLBACK_CASES, buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { buildCaseCacheKey } from '@/lib/cache/case-cache';
import { generateOrLoadCase } from '@/lib/cases/case-engine';
import {
  buildFictionalCasePrompt,
  buildVerificationUserPrompt,
  EBI_VERIFIER_SYSTEM_PROMPT,
} from '@/lib/cases/case-prompts';
import { buildRevealPayload, sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { CASE_SCHEMA_VERSION, normalizeCaseShape } from '@/lib/cases/case-shape';
import { validateGeneratedCaseStructure } from '@/lib/cases/case-validator';
import { computeDifficultyProfile, computeInterrogationBudget } from '@/lib/difficulty';
import { buildOfflineHintText, HINT_TIER_META } from '@/lib/hints/hint-engine';
import { interrogateSuspect, resetInterrogationRuntimeCaches } from '@/lib/interrogation/interrogation-engine';
import { buildInterrogationSystemPrompt } from '@/lib/interrogation/interrogation-prompts';
import { generateOfflineSuspectReply } from '@/lib/interrogation/offline-responder';
import {
  computeClueUnlock,
  createInitialInterrogationState,
  createInitialRoomState,
  getInterrogationBudgetStatus,
} from '@/lib/room-state';
import { detectProbeMatch } from '@/lib/text/arabic-normalize';
import type { GeneratedCase } from '@/types/cases';

function makeStructuredCaseFixture(): GeneratedCase {
  const base = buildFallbackCase({
    seed: 'STRUCT-FIX-1',
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 5,
  });
  const culprit = base.suspects.find((s) => s.isCulprit)!;
  const innocent = base.suspects.find((s) => !s.isCulprit)!;

  return {
    ...base,
    difficultyTag: 'interrogation_required',
    keyClueId: 'c5',
    clues: [
      { ...base.clues[0], id: 'c1', round: 1, isRedHerring: true, decisive: false, misleadsSuspectId: innocent.id },
      { ...base.clues[1], id: 'c2', round: 1, isRedHerring: false, decisive: false },
      { ...base.clues[2], id: 'c3', round: 2, isRedHerring: false, decisive: false },
      { ...base.clues[3], id: 'c4', round: 2, isRedHerring: false, decisive: false },
      { ...base.clues[4], id: 'c5', round: 3, isRedHerring: false, decisive: true },
    ],
    contradictions: [
      {
        id: 'x1',
        suspectId: culprit.id,
        claimKey: 'time',
        claimA: 'كنت في المحل من 9 لـ 11',
        claimB: 'قفلت المحل الساعة 10 عشان مشوار سريع',
        probeQuestionA: 'كنت فين بين 9 و10 بالظبط؟',
        probeQuestionB: 'ومين شافك في المحل الساعة 10؟',
        refutingClueId: 'c5',
      },
      {
        id: 'x2',
        suspectId: innocent.id,
        claimKey: 'place',
        claimA: 'كنت على الرصيف',
        claimB: 'دخلت الشارع الجانبي دقيقة',
        probeQuestionA: 'وقفت فين قدام القهوة؟',
        probeQuestionB: 'ليه دخلت الشارع الجانبي؟',
        refutingClueId: 'c3',
      },
      {
        id: 'x3',
        suspectId: innocent.id,
        claimKey: 'object',
        claimA: 'ما مسكتش المفتاح',
        claimB: 'حطيت المفتاح على الترابيزة',
        probeQuestionA: 'شفت المفتاح فين؟',
        probeQuestionB: 'مين حط المفتاح على الترابيزة؟',
        refutingClueId: 'c4',
      },
    ],
    generationMeta: {
      ...base.generationMeta,
      mode: 'ai_gemini',
      verifiedByAi: true,
    },
  };
}

describe('Batch 2: Difficulty, Structured Contradictions, Sanitization & Pacing', () => {
  it('case-prompts: includes structured contradiction, keyClueId, and verifier interrogation fields', () => {
    const diff = computeDifficultyProfile(5);
    const prompt = buildFictionalCasePrompt({
      seed: 'PRMPT-1',
      setting: 'ahwa',
      difficulty: diff,
      trick: { id: 't1', name: 'حيلة', desc: 'وصف' },
    });
    expect(prompt).toContain('probeQuestionA');
    expect(prompt).toContain('probeQuestionB');
    expect(prompt).toContain('refutingClueId');
    expect(prompt).toContain('keyClueId');

    expect(EBI_VERIFIER_SYSTEM_PROMPT).toContain('requiresInterrogation');
    expect(EBI_VERIFIER_SYSTEM_PROMPT).toContain('logicalHoles');
    expect(EBI_VERIFIER_SYSTEM_PROMPT).toContain('evidenceClueIds');

    const verifierUser = buildVerificationUserPrompt(makeStructuredCaseFixture());
    expect(verifierUser).toContain('probeQuestionA');
    expect(verifierUser).toContain('requiresInterrogation');
  });

  it('case-validator: rejects decisive in round 1 (>=5 suspects), identical probes, missing round 1 red herring, and accepts legacy', () => {
    const valid = makeStructuredCaseFixture();
    expect(validateGeneratedCaseStructure(valid, 5).valid).toBe(true);

    const badRound1 = {
      ...valid,
      clues: valid.clues.map((c, i) => (i === 0 ? { ...c, decisive: true, round: 1 as const } : c)),
    };
    expect(validateGeneratedCaseStructure(badRound1, 5).valid).toBe(false);

    const badProbes = {
      ...valid,
      contradictions: [
        { ...valid.contradictions[0], probeQuestionB: valid.contradictions[0].probeQuestionA },
        valid.contradictions[1],
      ],
    };
    expect(validateGeneratedCaseStructure(badProbes, 5).valid).toBe(false);

    const noRedHerring = {
      ...valid,
      clues: valid.clues.map((c) => ({ ...c, isRedHerring: false })),
    };
    expect(validateGeneratedCaseStructure(noRedHerring, 5).valid).toBe(false);

    // Legacy fallback passes cleanly
    const legacy = buildFallbackCase({
      seed: 'LEG-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    expect(validateGeneratedCaseStructure(legacy, 5).valid).toBe(true);
  });

  it('interrogation-engine & offline-responder: no slip on repeat, single slip on linked probes, round-gated prompt, and secret nervousness', async () => {
    resetInterrogationRuntimeCaches();
    const caseData = makeStructuredCaseFixture();
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;
    const innocent = caseData.suspects.find((s) => !s.isCulprit)!;

    // Round 1 system prompt must NOT include Round 3 clue title
    const r3Clue = caseData.clues.find((c) => c.round === 3)!;
    const r1Prompt = buildInterrogationSystemPrompt({
      caseData,
      suspect: innocent,
      historyForSuspect: [],
      unlockedClueRound: 1,
    });
    expect(r1Prompt).not.toContain(r3Clue.title);

    // detectProbeMatch accepts paraphrase and rejects unrelated
    expect(detectProbeMatch('كنت فين بين الساعة 9 و10؟', 'كنت فين بين 9 و10 بالظبط؟')).toBe(true);
    expect(detectProbeMatch('إيه علاقتك بالضحية؟', 'كنت فين بين 9 و10 بالظبط؟')).toBe(false);

    // Repeat question without probeA+probeB does NOT make culprit nervous
    const repeatRes = await interrogateSuspect({
      caseData,
      suspectId: culprit.id,
      playerName: 'سيف',
      question: 'كنت فين وقت الحادثة؟',
      historyForSuspect: [],
      forceOffline: true,
    });
    expect(repeatRes.expression).not.toBe('nervous');
    expect(repeatRes.slipped).toBeUndefined();

    // Linked probeA in ledger + probeB now -> triggers single slip with contradictionId
    const slipRes = await interrogateSuspect({
      caseData,
      suspectId: culprit.id,
      playerName: 'سيف',
      question: 'ومين شافك في المحل الساعة 10؟',
      historyForSuspect: [],
      statementLedger: [
        {
          suspectId: culprit.id,
          turnNumber: 1,
          question: 'كنت فين بين 9 و10 بالظبط؟',
          answer: 'كنت في المحل.',
        },
      ],
      foundContradictionIds: [],
      forceOffline: true,
    });
    expect(slipRes.slipped).toBe(true);
    expect(slipRes.contradictionId).toBe('x1');
    expect(slipRes.expression).toBe('nervous');

    // Asking probeB again when x1 is already in foundContradictionIds does NOT slip twice
    const secondSlip = generateOfflineSuspectReply({
      caseData,
      suspect: culprit,
      question: 'ومين شافك في المحل الساعة 10؟',
      historyForSuspect: [],
      statementLedger: [
        {
          suspectId: culprit.id,
          turnNumber: 1,
          question: 'كنت فين بين 9 و10 بالظبط؟',
          answer: 'كنت في المحل.',
        },
      ],
      foundContradictionIds: ['x1'],
    });
    expect(secondSlip.slipped).toBeUndefined();
  });

  it('hint-engine: tier 1/2/3 never leak culprit name, role, telltaleFlaw, or red herring title', () => {
    const caseData = makeStructuredCaseFixture();
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;
    const redHerring = caseData.clues.find((c) => c.isRedHerring)!;

    const h1 = buildOfflineHintText(caseData, 1);
    const h2 = buildOfflineHintText(caseData, 2);
    const h3 = buildOfflineHintText(caseData, 3);

    expect(h1).not.toContain(redHerring.title);
    expect(h2).not.toContain(culprit.name);
    expect(h3).not.toContain(culprit.name);
    expect(h3).not.toContain(culprit.role);
    expect(h3).not.toContain(culprit.telltaleFlaw);
    expect(HINT_TIER_META[3].subtitleAr).toBe('شرح الحيلة بدون اسم الجاني');
  });

  it('case-sanitizer: PublicCaseData leaks zero secret values', () => {
    const full = makeStructuredCaseFixture();
    const pub = sanitizeCaseForClient(full);
    const serialized = JSON.stringify(pub);

    expect(serialized).not.toContain(full.solution.howItWasDone);
    expect(serialized).not.toContain(full.contradictions[0].claimB);
    expect(serialized).not.toContain(full.contradictions[0].probeQuestionA);
    expect(serialized).not.toContain('keyClueId');
    expect(serialized).not.toContain('decisive');

    const reveal = buildRevealPayload(full);
    expect(reveal.contradictions).toHaveLength(3);
    expect(reveal.keyClueId).toBe('c5');
  });

  it('room-state & case-engine: budget calculation, clue unlock, relaxation ladder, and schema cache key', async () => {
    expect(computeInterrogationBudget({ playerCount: 1, suspectCount: 5 })).toBe(6);
    expect(computeInterrogationBudget({ playerCount: 4, suspectCount: 8 })).toBe(16);
    expect(computeInterrogationBudget({ playerCount: 12, suspectCount: 10 })).toBe(40);

    expect(computeClueUnlock({ questionsUsed: 1, questionBudget: 10, foundContradictions: 0 })).toBe(1);
    expect(computeClueUnlock({ questionsUsed: 5, questionBudget: 10, foundContradictions: 0 })).toBe(2);
    expect(computeClueUnlock({ questionsUsed: 2, questionBudget: 10, foundContradictions: 1 })).toBe(2);
    expect(computeClueUnlock({ questionsUsed: 8, questionBudget: 10, foundContradictions: 0 })).toBe(3);

    const room = createInitialRoomState({
      code: 'BUDGET',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const status = getInterrogationBudgetStatus({
      ...room,
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1']),
    });
    expect(status.budget).toBe(6);
    expect(status.canAskMore).toBe(true);

    const cacheKey = buildCaseCacheKey({
      seed: 'ABC',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    expect(cacheKey.startsWith(`v${CASE_SCHEMA_VERSION}::`)).toBe(true);

    // Relaxation ladder: attempt 2 returns clue_deducible instead of fallback when only requiresInterrogation is false
    const valid = makeStructuredCaseFixture();
    const ladderCaller = vi.fn(async (opts: { systemPrompt: string }) => {
      if (opts.systemPrompt.includes('Logic Verifier')) {
        return {
          provider: 'gemini' as const,
          data: {
            culpritId: valid.solution.culpritId,
            evidenceClueIds: ['c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: false,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'واضحة من الكروت.',
          } as never,
        };
      }
      return {
        provider: 'gemini' as const,
        data: valid as never,
      };
    });

    const res = await generateOrLoadCase({
      seed: 'LADDER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: ladderCaller,
    });
    expect(res.generationMeta.mode).toBe('ai_gemini');
    expect(res.difficultyTag).toBe('clue_deducible');
  });

  it('solvability: all 24 fallback cases pass normalizeCaseShape and validator', () => {
    for (const tpl of OFFLINE_FALLBACK_CASES) {
      const excluded = OFFLINE_FALLBACK_CASES.filter((c) => c.id !== tpl.id).map((c) => c.id);
      const built = normalizeCaseShape(
        buildFallbackCase({
          seed: `SOLV-${tpl.id}`,
          category: 'fictional',
          egyptianSetting: tpl.setting,
          suspectCount: 5,
          excludeCaseIds: excluded,
        }),
      );
      expect(validateGeneratedCaseStructure(built, 5).valid).toBe(true);
      expect(built.clues.some((c) => !c.isRedHerring && c.round === 3)).toBe(true);
    }
  });
});
