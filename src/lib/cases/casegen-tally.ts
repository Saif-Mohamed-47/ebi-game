import type { CaseServedFrom } from '@/types/cases';

export type CaseGenModeKey = 'duel' | `s${number}`;

export interface CaseGenBucket {
  total: number;
  generated: number;
  unverified: number;
  fallback: number;
  cache: number;
  cacheFallback: number;
  warmPool: number;
  quotaHard: number;
  failures: Record<string, number>;
  attemptsHistogram: Record<string, number>;
  latencyMs: { p50: number | null; p95: number | null; max: number | null };
  lastOutputChars: number | null;
}

interface TallyRecord {
  servedFrom: CaseServedFrom;
  cachedCaseKind?: 'fallback' | 'generated';
  totalMs: number;
  attempts: number;
  failure?: string;
  quotaHard?: boolean;
  outputChars?: number;
}

const MAX_EVENTS_PER_BUCKET = 200;

const globalForTally = globalThis as unknown as {
  __ebiCaseGenTally?: Map<CaseGenModeKey, TallyRecord[]>;
};

function getTallyMap(): Map<CaseGenModeKey, TallyRecord[]> {
  if (!globalForTally.__ebiCaseGenTally) {
    globalForTally.__ebiCaseGenTally = new Map();
  }
  return globalForTally.__ebiCaseGenTally;
}

export function resolveCaseGenModeKey(params: {
  mode?: string;
  suspectCount: number;
}): CaseGenModeKey {
  if (params.mode === 'duel') return 'duel';
  if (
    params.mode === '3' ||
    params.mode === '5' ||
    params.mode === '6' ||
    params.mode === '7'
  ) {
    return `s${Number(params.mode)}`;
  }
  return `s${params.suspectCount}`;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? null;
}

export function recordCaseGenOutcome(input: {
  modeKey: CaseGenModeKey;
  servedFrom: CaseServedFrom;
  cachedCaseKind?: 'fallback' | 'generated';
  totalMs: number;
  attempts: number;
  failure?: string;
  quotaHard?: boolean;
  outputChars?: number;
}): void {
  const map = getTallyMap();
  const list = map.get(input.modeKey) ?? [];
  list.push({
    servedFrom: input.servedFrom,
    ...(input.cachedCaseKind ? { cachedCaseKind: input.cachedCaseKind } : {}),
    totalMs: input.totalMs,
    attempts: input.attempts,
    ...(input.failure ? { failure: input.failure } : {}),
    ...(input.quotaHard ? { quotaHard: true } : {}),
    ...(input.outputChars !== undefined ? { outputChars: input.outputChars } : {}),
  });
  if (list.length > MAX_EVENTS_PER_BUCKET) {
    list.splice(0, list.length - MAX_EVENTS_PER_BUCKET);
  }
  map.set(input.modeKey, list);
}

export function getCaseGenTally(): Record<CaseGenModeKey, CaseGenBucket> {
  const out = {} as Record<CaseGenModeKey, CaseGenBucket>;
  for (const [key, records] of getTallyMap().entries()) {
    const failures: Record<string, number> = {};
    const attemptsHistogram: Record<string, number> = {};
    const latencies: number[] = [];
    let generated = 0;
    let unverified = 0;
    let fallback = 0;
    let cache = 0;
    let cacheFallback = 0;
    let warmPool = 0;
    let quotaHard = 0;
    let lastOutputChars: number | null = null;

    for (const r of records) {
      latencies.push(r.totalMs);
      const attKey = String(r.attempts);
      attemptsHistogram[attKey] = (attemptsHistogram[attKey] ?? 0) + 1;
      if (r.outputChars !== undefined) lastOutputChars = r.outputChars;
      if (r.quotaHard) quotaHard += 1;
      if (r.failure) {
        failures[r.failure] = (failures[r.failure] ?? 0) + 1;
      }
      switch (r.servedFrom) {
        case 'generated':
          generated += 1;
          break;
        case 'unverified_ai':
          unverified += 1;
          break;
        case 'fallback':
          fallback += 1;
          break;
        case 'warm_pool':
          warmPool += 1;
          break;
        case 'cache':
          if (r.cachedCaseKind === 'fallback') cacheFallback += 1;
          else cache += 1;
          break;
      }
    }

    const maxLat = latencies.length > 0 ? Math.max(...latencies) : null;
    out[key] = {
      total: records.length,
      generated,
      unverified,
      fallback,
      cache,
      cacheFallback,
      warmPool,
      quotaHard,
      failures,
      attemptsHistogram,
      latencyMs: {
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        max: maxLat,
      },
      lastOutputChars,
    };
  }
  return out;
}

export function resetCaseGenTallyForTests(): void {
  globalForTally.__ebiCaseGenTally = new Map();
}
