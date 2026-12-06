import type {
  CaseClueReveal,
  CaseForensic,
  CaseRevealPayload,
  CaseSuspectReveal,
  ClientCaseData,
  GeneratedCase,
  PublicCaseClue,
  PublicCaseData,
  PublicCaseSuspect,
  PublicForensicData,
} from '@/types/cases';

/**
 * Strips private forensic truth, findingMeta, test results, and decoy flags
 * so browsers only receive the baseline examiner report and available test menu.
 */
export function toPublicForensic(
  forensic?: CaseForensic | PublicForensicData | null,
): PublicForensicData | undefined {
  if (!forensic) return undefined;
  return {
    baseline: {
      examinerName: forensic.baseline.examinerName,
      causeOfDeath: forensic.baseline.causeOfDeath,
      timeOfDeath: forensic.baseline.timeOfDeath,
      injuries: forensic.baseline.injuries,
      labNotes: forensic.baseline.labNotes,
      limitations: forensic.baseline.limitations,
    },
    tests: forensic.tests.map((t) => ({
      id: t.id,
      kind: t.kind,
      titleAr: t.titleAr,
      descriptionAr: t.descriptionAr,
      questionCost: t.questionCost,
    })),
  };
}

/**
 * Strips all solution fields, culprit flags, secrets, flaws, contradictions,
 * clue connections, and historical spoiler links before sending a case to any browser.
 */
export function sanitizeCaseForClient(fullCase: GeneratedCase): PublicCaseData {
  const suspects: PublicCaseSuspect[] = fullCase.suspects.map((s) => ({
    id: s.id,
    name: s.name,
    role: s.role,
    personality: s.personality,
    alibi: s.alibi,
    motive: s.motive,
    avatar: s.avatar,
  }));

  const clues: PublicCaseClue[] = fullCase.clues.map((c) => ({
    id: c.id,
    round: c.round,
    title: c.title,
    description: c.description,
  }));

  return {
    id: fullCase.id,
    seed: fullCase.seed,
    category: fullCase.category,
    bannerText: fullCase.bannerText,
    settingLabel: fullCase.settingLabel,
    title: fullCase.title,
    victim: fullCase.victim,
    incidentSummary: fullCase.incidentSummary,
    suspectCount: fullCase.suspectCount,
    difficulty: fullCase.difficulty,
    ...(fullCase.difficultyTag ? { difficultyTag: fullCase.difficultyTag } : {}),
    ...(fullCase.forensic ? { forensic: toPublicForensic(fullCase.forensic) } : {}),
    suspects,
    clues,
    discussionPrompts: fullCase.discussionPrompts,
    generationMeta: {
      mode: fullCase.generationMeta.mode,
      verifiedByAi: fullCase.generationMeta.verifiedByAi,
      verifierConclusion: fullCase.generationMeta.verifiedByAi
        ? 'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.'
        : '',
      attempts: fullCase.generationMeta.attempts,
      cached: fullCase.generationMeta.cached,
      fallbackReason: fullCase.generationMeta.fallbackReason,
      ...(fullCase.generationMeta.failureReason
        ? { failureReason: fullCase.generationMeta.failureReason }
        : {}),
      ...(fullCase.generationMeta.diagnostics
        ? { diagnostics: fullCase.generationMeta.diagnostics }
        : {}),
      generatedAt: fullCase.generationMeta.generatedAt,
    },
  };
}

/**
 * Builds the reveal payload unlocked ONLY after voting finishes.
 */
export function buildRevealPayload(fullCase: GeneratedCase): CaseRevealPayload {
  const suspectsReveal: CaseSuspectReveal[] = fullCase.suspects.map((s) => ({
    id: s.id,
    isCulprit: s.isCulprit,
    telltaleFlaw: s.telltaleFlaw,
    secret: s.secret,
  }));

  const cluesReveal: CaseClueReveal[] = fullCase.clues.map((c) => ({
    id: c.id,
    isRedHerring: c.isRedHerring,
    innocentExplanation: c.innocentExplanation,
    culpritConnection: c.culpritConnection,
  }));

  return {
    caseId: fullCase.id,
    solution: fullCase.solution,
    trickId: fullCase.trickId,
    trickName: fullCase.trickName,
    contradictions: fullCase.contradictions,
    keyClueId: fullCase.keyClueId,
    ...(fullCase.forensic ? { forensic: fullCase.forensic } : {}),
    historicalMeta: fullCase.historicalMeta,
    verifierConclusion: fullCase.generationMeta.verifierConclusion,
    suspectsReveal,
    cluesReveal,
  };
}

/**
 * Rehydrates the client's sanitized case into a complete `GeneratedCase` when
 * the server authorizes the final reveal phase.
 */
export function mergeRevealIntoCase(
  publicCase: ClientCaseData,
  reveal: CaseRevealPayload,
): GeneratedCase {
  const suspectMap = new Map(reveal.suspectsReveal.map((s) => [s.id, s]));
  const clueMap = new Map(reveal.cluesReveal.map((c) => [c.id, c]));

  return {
    id: publicCase.id,
    seed: publicCase.seed,
    category: publicCase.category,
    bannerText: publicCase.bannerText,
    settingLabel: publicCase.settingLabel,
    title: publicCase.title,
    victim: publicCase.victim,
    incidentSummary: publicCase.incidentSummary,
    trickId: reveal.trickId,
    trickName: reveal.trickName,
    suspectCount: publicCase.suspectCount,
    difficulty: publicCase.difficulty,
    suspects: publicCase.suspects.map((s) => {
      const extra = suspectMap.get(s.id);
      return {
        ...s,
        isCulprit: Boolean(extra?.isCulprit),
        telltaleFlaw: extra?.telltaleFlaw ?? '',
        secret: extra?.secret ?? '',
      };
    }),
    clues: publicCase.clues.map((c) => {
      const extra = clueMap.get(c.id);
      return {
        ...c,
        isRedHerring: Boolean(extra?.isRedHerring),
        innocentExplanation: extra?.innocentExplanation ?? '',
        culpritConnection: extra?.culpritConnection ?? '',
      };
    }),
    contradictions: reveal.contradictions,
    keyClueId: reveal.keyClueId,
    ...(reveal.forensic ? { forensic: reveal.forensic } : {}),
    discussionPrompts: publicCase.discussionPrompts,
    solution: reveal.solution,
    historicalMeta: reveal.historicalMeta,
    generationMeta: {
      ...publicCase.generationMeta,
      verifierConclusion: reveal.verifierConclusion,
    },
  };
}
