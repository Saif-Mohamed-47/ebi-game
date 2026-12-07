import type {
  CaseContradiction,
  CaseGenerationMeta,
  CaseGenerationMode,
  GeneratedCase,
  PublicCaseGenerationMeta,
  PublicCaseMode,
} from '@/types/cases';

export type CaseStatusKind =
  | 'verified_ai'
  | 'unverified_ai'
  | 'historical_direct'
  | 'offline_fallback';

export interface CaseStatusBadge {
  kind: CaseStatusKind;
  label: string;
  color: string;
  verified: boolean;
  reasonAr?: string;
}

/**
 * Translates internal verifier/generation failure codes into player-safe Arabic
 * without ever exposing internal identifiers like `wrong_culprit` or `verifier`.
 */
export function formatFailureReasonForPlayer(failureReason?: string): string {
  switch (failureReason?.trim()) {
    case 'wrong_culprit':
      return 'الأدلة المبدئية محتاجة تدقيق في الاستجواب عشان تحددوا الجاني بثقة.';
    case 'ambiguous_case':
      return 'القضية فيها أكتر من خيط متشابك، ركزوا في كشف التناقضات.';
    case 'logical_hole':
      return 'فيه تفصيلة في التسلسل المنطقي ما اتراجعتش بالكامل.';
    case 'invalid_contradiction':
      return 'بعض التناقضات محتاجة تأكيد مباشر أثناء استجواب المشتبهين.';
    case 'structural':
      return 'بعض تفاصيل الملف اتبسطت تلقائياً، تقدروا تلعبوها أو تولدوا غيرها.';
    default:
      return 'المراجع المنطقي ما لحقش يكمل فحص كل التفاصيل في الوقت المحدد.';
  }
}

/**
 * Single source of truth for displaying a case's verification status in the UI.
 * Never grants a verified "✓" badge unless `verifiedByAi === true` (or historical archive).
 */
export function deriveCaseStatusLabel(
  meta: Pick<PublicCaseGenerationMeta | CaseGenerationMeta, 'verifiedByAi' | 'failureReason'> & {
    mode: PublicCaseMode | CaseGenerationMode;
  },
): CaseStatusBadge {
  if (meta.mode === 'historical_direct' || meta.mode === 'historical') {
    return {
      kind: 'historical_direct',
      label: 'أرشيف القضايا الحقيقية الموثّق ✓',
      color: 'border-sky-500/40 bg-sky-500/15 text-sky-200',
      verified: true,
    };
  }
  if (meta.mode === 'offline_fallback' || meta.mode === 'fallback') {
    return {
      kind: 'offline_fallback',
      label: 'الوضع المبسط (بدون ذكاء اصطناعي)',
      color: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
      verified: false,
    };
  }
  if (meta.verifiedByAi === true) {
    return {
      kind: 'verified_ai',
      label: 'تحقيق ذكي + تحقق منطقي ✓',
      color: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
      verified: true,
    };
  }
  return {
    kind: 'unverified_ai',
    label: 'قضية مولّدة، التحقق المنطقي ما اكتملش',
    color: 'border-amber-400/50 bg-amber-500/15 text-amber-100',
    verified: false,
    reasonAr: formatFailureReasonForPlayer(meta.failureReason),
  };
}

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
