import type { GeneratedCase } from '@/types/cases';
import { isCaseExcluded } from '@/lib/cache/case-cache';

export interface CaseLedger {
  caseIds: string[];
  seeds: string[];
}

export const MAX_LEDGER_ENTRIES = 60;

export { isCaseExcluded };

function defaultSeedGenerator(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (len: number) =>
    Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `EBI-${part(4)}-${part(4)}`;
}

/**
 * Ensures a room never re-uses a seed already recorded in its server `caseLedger`.
 */
export function resolveEffectiveSeed(
  requestedSeed: string,
  ledger?: CaseLedger | null,
  generateSeed: () => string = defaultSeedGenerator,
): { effectiveSeed: string; rotated: boolean } {
  const normalized = requestedSeed.trim().toUpperCase().slice(0, 24) || 'EBI-DEFAULT';
  const usedSeeds = new Set(
    (ledger?.seeds ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
  if (!usedSeeds.has(normalized)) {
    return { effectiveSeed: normalized, rotated: false };
  }
  for (let i = 0; i < 12; i += 1) {
    const candidate = generateSeed().trim().toUpperCase().slice(0, 24);
    if (candidate && !usedSeeds.has(candidate)) {
      return { effectiveSeed: candidate, rotated: true };
    }
  }
  const fallback = `EBI-${Date.now().toString(36).toUpperCase().slice(-8)}`;
  return { effectiveSeed: fallback, rotated: true };
}

/**
 * Merges a newly served caseId and seed into the room's bounded ledger (max 60 items).
 */
export function mergeLedger(
  existing: CaseLedger | null | undefined,
  entry: { caseId?: string | null; seed?: string | null },
): CaseLedger {
  const caseIds = [...(existing?.caseIds ?? [])];
  const seeds = [...(existing?.seeds ?? [])];

  const cid = entry.caseId?.trim();
  if (cid && !caseIds.includes(cid)) {
    caseIds.push(cid);
  }
  const seed = entry.seed?.trim().toUpperCase().slice(0, 24);
  if (seed && !seeds.includes(seed)) {
    seeds.push(seed);
  }

  return {
    caseIds: caseIds.slice(-MAX_LEDGER_ENTRIES),
    seeds: seeds.slice(-MAX_LEDGER_ENTRIES),
  };
}

/**
 * Checks if a generated case is excluded by either explicit IDs or the room's ledger.
 */
export function isCaseExcludedByLedger(
  caseData: GeneratedCase,
  ledger?: CaseLedger | null,
  extraExcluded?: string[],
): boolean {
  const combined = [
    ...(ledger?.caseIds ?? []),
    ...(extraExcluded ?? []),
  ];
  return isCaseExcluded(caseData, combined);
}
