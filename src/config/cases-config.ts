import type { HistoricalCaseRecord } from '@/types/cases';

/**
 * Policy flags for historical cases in `data/cases.json`.
 * Any case containing a `caveat` field has conflicting or unverified source details
 * and MUST remain disabled from the "real_old" (حقيقية قديمة) playable mode until manually reviewed.
 */
export const CAVEAT_CASE_POLICY = {
  disableCaveatCasesInRealOld: true,
  /**
   * Explicit list of case IDs that have been manually reviewed and approved
   * even if they carry a caveat note. Leave empty until reviewed.
   */
  reviewedApprovedCaveatIds: [] as readonly string[],
} as const;

/**
 * Determines whether a case from `data/cases.json` is enabled for the "حقيقية قديمة" mode.
 */
export function isCaseEnabledForRealOld(record: HistoricalCaseRecord): boolean {
  if (!record.caveat) {
    return true;
  }
  if (!CAVEAT_CASE_POLICY.disableCaveatCasesInRealOld) {
    return true;
  }
  return CAVEAT_CASE_POLICY.reviewedApprovedCaveatIds.includes(record.id);
}
