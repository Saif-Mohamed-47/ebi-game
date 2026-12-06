import type { GeneratedCase } from '@/types/cases';

export interface CaseVerifierVerdict {
  culpritId: string | null;
  evidenceClueIds: string[];
  logicalHoles: Array<{ where: string; what: string }>;
  invalidContradictionIds: string[];
  equallyImplicatedInnocentIds: string[];
  requiresInterrogation: boolean;
  forensicNarrowsToSingleSuspect: boolean;
  forensicConsistent: boolean;
  reasoning: string;
}

export interface CaseAcceptanceInput {
  verdict: CaseVerifierVerdict;
  candidate: Pick<
    GeneratedCase,
    'suspectCount' | 'solution' | 'keyClueId' | 'difficultyTag'
  > & {
    suspects?: Array<{ id: string }>;
  };
  attempt: number;
}

export interface CaseAcceptanceResult {
  accepted: boolean;
  salvaged: boolean;
  difficultyTag: 'interrogation_required' | 'clue_deducible';
  hardFailures: string[];
  softWarnings: string[];
}

/**
 * Pure, synchronous acceptance decision for an AI-generated case based on the
 * independent verifier's structured verdict.
 */
export function decideCaseAcceptance(
  input: CaseAcceptanceInput,
): CaseAcceptanceResult {
  const { verdict, candidate } = input;
  const hardFailures: string[] = [];
  const softWarnings: string[] = [];

  const culpritId = verdict.culpritId?.trim() || null;
  if (!culpritId) {
    hardFailures.push('ambiguous_case');
  } else if (
    candidate.suspects &&
    candidate.suspects.length > 0 &&
    !candidate.suspects.some((s) => s.id === culpritId)
  ) {
    hardFailures.push('verifier_empty');
  } else if (culpritId !== candidate.solution.culpritId) {
    hardFailures.push('wrong_culprit');
  }

  if (verdict.logicalHoles.length >= 2) {
    hardFailures.push('logical_hole');
  } else if (verdict.logicalHoles.length === 1) {
    const hole = verdict.logicalHoles[0]!;
    const holeText = `${hole.where} ${hole.what}`.toLowerCase();
    const keyClueIdLower = (candidate.keyClueId ?? '').trim().toLowerCase();
    const culpritIdLower = candidate.solution.culpritId.trim().toLowerCase();
    const culpritTokens = candidate.solution.culpritName
      .split(/\s+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 3);
    const touchesCore =
      (keyClueIdLower && holeText.includes(keyClueIdLower)) ||
      (culpritIdLower && holeText.includes(culpritIdLower)) ||
      culpritTokens.some((tok) => holeText.includes(tok));
    if (touchesCore) {
      hardFailures.push('logical_hole');
    } else {
      softWarnings.push('single_minor_hole');
    }
  }

  if (verdict.invalidContradictionIds.length > 0) {
    softWarnings.push(
      `dropped_contradictions:${verdict.invalidContradictionIds.length}`,
    );
  }

  if (verdict.equallyImplicatedInnocentIds.length > 0) {
    softWarnings.push('innocent_flagged');
  }

  let difficultyTag: 'interrogation_required' | 'clue_deducible' =
    candidate.difficultyTag === 'clue_deducible'
      ? 'clue_deducible'
      : 'interrogation_required';
  let salvaged = false;

  if (candidate.suspectCount >= 5 && verdict.requiresInterrogation === false) {
    softWarnings.push('no_interrogation_needed');
    difficultyTag = 'clue_deducible';
    if (hardFailures.length === 0) {
      salvaged = true;
    }
  }

  const keyClueId = candidate.keyClueId?.trim();
  if (keyClueId && !verdict.evidenceClueIds.includes(keyClueId)) {
    softWarnings.push('key_clue_not_cited');
  }

  if (verdict.forensicNarrowsToSingleSuspect || !verdict.forensicConsistent) {
    softWarnings.push('forensic_flag');
  }

  return {
    accepted: hardFailures.length === 0,
    salvaged,
    difficultyTag,
    hardFailures,
    softWarnings,
  };
}
