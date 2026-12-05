import type { CaseContradiction, GeneratedCase } from '@/types/cases';

export const CASE_SCHEMA_VERSION = 3;

export function formatContradictionText(c: CaseContradiction): string {
  if (c.legacyText && c.legacyText.trim()) {
    return c.legacyText.trim();
  }
  if (c.claimA && c.claimB) {
    return `${c.claimA} — لكن: ${c.claimB}`;
  }
  return c.claimA || c.claimB || '';
}

export function isStructuredContradiction(c: CaseContradiction): boolean {
  return Boolean(
    c.probeQuestionA?.trim() &&
      c.probeQuestionB?.trim() &&
      c.refutingClueId?.trim() &&
      c.probeQuestionA.trim() !== c.probeQuestionB.trim(),
  );
}

/**
 * Normalizes legacy cases (string[] contradictions, missing keyClueId/difficultyTag)
 * into the structured v2 GeneratedCase shape without breaking fallback or historical cases.
 */
export function normalizeCaseShape(raw: GeneratedCase): GeneratedCase {
  const culpritId =
    raw.solution?.culpritId ||
    raw.suspects.find((s) => s.isCulprit)?.id ||
    raw.suspects[0]?.id ||
    's1';

  const rawContradictions = (raw.contradictions ?? []) as unknown as Array<
    string | Partial<CaseContradiction>
  >;

  const contradictions: CaseContradiction[] = rawContradictions
    .map((item, idx): CaseContradiction | null => {
      if (typeof item === 'string') {
        const text = item.trim();
        if (!text) return null;
        return {
          id: `x${idx + 1}`,
          suspectId: culpritId,
          claimKey: 'time',
          claimA: text,
          claimB: '',
          probeQuestionA: '',
          probeQuestionB: '',
          refutingClueId: '',
          legacyText: text,
        };
      }
      if (item && typeof item === 'object') {
        const legacy = item.legacyText?.trim();
        const claimA = item.claimA?.trim() || legacy || '';
        const claimB = item.claimB?.trim() || '';
        if (!claimA && !claimB && !legacy) return null;
        const validKey =
          item.claimKey === 'place' ||
          item.claimKey === 'object' ||
          item.claimKey === 'person'
            ? item.claimKey
            : 'time';
        return {
          id: item.id?.trim() || `x${idx + 1}`,
          suspectId: item.suspectId?.trim() || culpritId,
          claimKey: validKey,
          claimA,
          claimB,
          probeQuestionA: item.probeQuestionA?.trim() || '',
          probeQuestionB: item.probeQuestionB?.trim() || '',
          refutingClueId: item.refutingClueId?.trim() || '',
          ...(legacy ? { legacyText: legacy } : {}),
        };
      }
      return null;
    })
    .filter((x): x is CaseContradiction => x !== null);

  let keyClueId = raw.keyClueId?.trim();
  if (!keyClueId && raw.clues.length > 0) {
    const round3 = raw.clues.filter((c) => c.round === 3 && !c.isRedHerring);
    const nonRed = raw.clues.filter((c) => !c.isRedHerring);
    keyClueId =
      round3[round3.length - 1]?.id ??
      nonRed[nonRed.length - 1]?.id ??
      raw.clues[raw.clues.length - 1].id;
  }

  const hasStructured = contradictions.some((c) => isStructuredContradiction(c));
  const difficultyTag =
    raw.difficultyTag ?? (hasStructured ? 'interrogation_required' : 'clue_deducible');

  return {
    ...raw,
    contradictions,
    keyClueId,
    difficultyTag,
  };
}
