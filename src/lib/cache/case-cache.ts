import { CASE_SCHEMA_VERSION } from '@/lib/cases/case-shape';
import { buildOfflineForensic } from '@/lib/cases/forensic-builder';
import type { GeneratedCase } from '@/types/cases';
import type { CaseCategory, EgyptianSetting } from '@/types/game';

interface CacheEntry {
  value: GeneratedCase;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const MAX_CACHE_ENTRIES = 80;

const caseCache = new Map<string, CacheEntry>();

export function buildCaseCacheKey(params: {
  seed: string;
  category: CaseCategory;
  egyptianSetting: EgyptianSetting;
  suspectCount: number;
}): string {
  const normalizedSeed = params.seed.trim().toUpperCase();
  return `v${CASE_SCHEMA_VERSION}::${normalizedSeed}::${params.category}::${params.egyptianSetting}::${params.suspectCount}`;
}

export function getCachedCase(key: string, now: number = Date.now()): GeneratedCase | null {
  const entry = caseCache.get(key);
  if (!entry) return null;
  if (now > entry.expiresAt) {
    caseCache.delete(key);
    return null;
  }
  // Refresh LRU order
  caseCache.delete(key);
  caseCache.set(key, entry);
  const value = entry.value.forensic
    ? entry.value
    : {
        ...entry.value,
        forensic: buildOfflineForensic(entry.value),
      };
  return {
    ...value,
    generationMeta: {
      ...value.generationMeta,
      cached: true,
    },
  };
}

export function setCachedCase(
  key: string,
  value: GeneratedCase,
  now: number = Date.now(),
  ttlMs: number = DEFAULT_TTL_MS,
): void {
  if (caseCache.has(key)) {
    caseCache.delete(key);
  } else if (caseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = caseCache.keys().next().value;
    if (oldestKey) {
      caseCache.delete(oldestKey);
    }
  }
  caseCache.set(key, {
    value,
    expiresAt: now + ttlMs,
  });
}

export function clearCaseCache(): void {
  caseCache.clear();
}

export function getCaseCacheSize(): number {
  return caseCache.size;
}

// --- Warm pool of recently verified AI cases per (category, suspectCount) ---
const MAX_WARM_POOL_PER_BUCKET = 5;
const warmCasePool = new Map<string, GeneratedCase[]>();

function buildWarmPoolKey(category: CaseCategory, suspectCount: number): string {
  return `${category}::${suspectCount}`;
}

export function addToWarmPool(caseData: GeneratedCase): void {
  if (
    !caseData.generationMeta.verifiedByAi ||
    (caseData.generationMeta.mode !== 'ai_gemini' &&
      caseData.generationMeta.mode !== 'ai_groq')
  ) {
    return;
  }
  const key = buildWarmPoolKey(caseData.category, caseData.suspectCount);
  const existing = warmCasePool.get(key) ?? [];
  const filtered = existing.filter((c) => c.id !== caseData.id);
  filtered.unshift(caseData);
  warmCasePool.set(key, filtered.slice(0, MAX_WARM_POOL_PER_BUCKET));
}

export function takeFromWarmPool(params: {
  category: CaseCategory;
  suspectCount: number;
  excludeCaseIds?: string[];
}): GeneratedCase | null {
  const key = buildWarmPoolKey(params.category, params.suspectCount);
  const pool = warmCasePool.get(key);
  if (!pool || pool.length === 0) return null;

  const excluded = new Set((params.excludeCaseIds ?? []).map((id) => id.trim()));
  const match = pool.find((c) => !excluded.has(c.id));
  if (!match) return null;

  return {
    ...match,
    generationMeta: {
      ...match.generationMeta,
      cached: true,
      fallbackReason:
        'قضية محفوظة من نفس النوع (توليد مسبق بالذكاء الاصطناعي).',
    },
  };
}

export function clearWarmPool(): void {
  warmCasePool.clear();
}

// --- Free-tier AI quota & rate limiter ---

interface RateWindow {
  timestamps: number[];
}

const WINDOW_MS = 1000 * 60 * 10; // 10 minutes per client
const MAX_REQUESTS_PER_WINDOW = 8;
const DAILY_WINDOW_MS = 1000 * 60 * 60 * 24;
const MAX_DAILY_AI_GENERATIONS = 120;

const clientRateMap = new Map<string, RateWindow>();
let dailyAiTimestamps: number[] = [];

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: string;
  remainingInWindow: number;
}

export function checkAndConsumeAiQuota(
  clientKey: string,
  now: number = Date.now(),
): QuotaCheckResult {
  // Prune daily global window
  dailyAiTimestamps = dailyAiTimestamps.filter((ts) => now - ts < DAILY_WINDOW_MS);
  if (dailyAiTimestamps.length >= MAX_DAILY_AI_GENERATIONS) {
    return {
      allowed: false,
      reason: 'وصلنا للحد اليومي المجاني للذكاء الاصطناعي، تم التحويل للوضع الاحتياطي.',
      remainingInWindow: 0,
    };
  }

  const existing = clientRateMap.get(clientKey) ?? { timestamps: [] };
  const recent = existing.timestamps.filter((ts) => now - ts < WINDOW_MS);

  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    clientRateMap.set(clientKey, { timestamps: recent });
    return {
      allowed: false,
      reason: 'تم استهلاك حد التوليد المؤقت، استخدمنا قضية احتياطية عشان نكمل اللعب بدون انتظار.',
      remainingInWindow: 0,
    };
  }

  recent.push(now);
  clientRateMap.set(clientKey, { timestamps: recent });
  dailyAiTimestamps.push(now);

  return {
    allowed: true,
    remainingInWindow: MAX_REQUESTS_PER_WINDOW - recent.length,
  };
}

export function resetAiQuotaCounters(): void {
  clientRateMap.clear();
  dailyAiTimestamps = [];
}
