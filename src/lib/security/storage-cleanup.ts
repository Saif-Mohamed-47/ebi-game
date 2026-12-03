'use client';

export const CURRENT_CASE_CACHE_PREFIX = 'ebi_case_v4_';
export const CURRENT_ROOM_SNAPSHOT_PREFIX = 'ebi_room_snapshot_v2_';

const LEGACY_CASE_PREFIXES = ['ebi_case_v1_', 'ebi_case_v2_', 'ebi_case_v3_'];
const LEGACY_SNAPSHOT_PREFIXES = ['ebi_room_snapshot_v1_'];

function containsSpoilerFields(rawJson: string): boolean {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return false;

    const candidateCase =
      (parsed.caseData as Record<string, unknown> | undefined) ??
      (parsed.activeCase as Record<string, unknown> | undefined);

    if (!candidateCase || typeof candidateCase !== 'object') {
      return rawJson.includes('"isCulprit"');
    }

    const phase = typeof parsed.phase === 'string' ? parsed.phase : undefined;
    if (phase !== 'reveal' && 'solution' in candidateCase && candidateCase.solution != null) {
      return true;
    }

    const suspects = candidateCase.suspects;
    if (Array.isArray(suspects)) {
      for (const s of suspects) {
        if (s && typeof s === 'object' && ('isCulprit' in s || 'telltaleFlaw' in s)) {
          if (phase !== 'reveal') return true;
        }
      }
    }

    return false;
  } catch {
    return true;
  }
}

function sweepStorage(storage: Storage | undefined): number {
  if (!storage) return 0;
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k) keys.push(k);
    }

    for (const key of keys) {
      const isOldCase =
        LEGACY_CASE_PREFIXES.some((p) => key.startsWith(p)) ||
        (key.startsWith('ebi_case_') && !key.startsWith(CURRENT_CASE_CACHE_PREFIX));
      const isOldSnapshot =
        LEGACY_SNAPSHOT_PREFIXES.some((p) => key.startsWith(p)) ||
        (key.startsWith('ebi_room_snapshot_') &&
          !key.startsWith(CURRENT_ROOM_SNAPSHOT_PREFIX));

      if (isOldCase || isOldSnapshot) {
        storage.removeItem(key);
        removed += 1;
        continue;
      }

      if (
        key.startsWith(CURRENT_CASE_CACHE_PREFIX) ||
        key.startsWith(CURRENT_ROOM_SNAPSHOT_PREFIX)
      ) {
        const val = storage.getItem(key);
        if (val && containsSpoilerFields(val)) {
          storage.removeItem(key);
          removed += 1;
        }
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return removed;
}

/**
 * Removes legacy localStorage/sessionStorage keys (`ebi_case_v2_`, `ebi_room_snapshot_v1_`, etc.)
 * and any cached payload containing pre-reveal solution/isCulprit fields.
 */
export function purgeLegacyEbiStorage(): number {
  if (typeof window === 'undefined') return 0;
  return sweepStorage(window.localStorage) + sweepStorage(window.sessionStorage);
}
