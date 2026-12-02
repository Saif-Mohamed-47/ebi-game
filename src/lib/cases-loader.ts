import fs from 'node:fs';
import path from 'node:path';
import { isCaseEnabledForRealOld } from '@/config/cases-config';
import type { CasesDatabase, HistoricalCaseRecord } from '@/types/cases';

let cachedDb: CasesDatabase | null = null;

/**
 * Validates the structure and source integrity of `data/cases.json`.
 */
export function validateCasesDatabase(db: unknown): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!db || typeof db !== 'object') {
    return { valid: false, errors: ['Root JSON must be an object'] };
  }

  const candidate = db as Partial<CasesDatabase>;
  if (!Array.isArray(candidate.taxonomy) || candidate.taxonomy.length === 0) {
    errors.push('taxonomy must be a non-empty array');
  }
  if (!Array.isArray(candidate.cases) || candidate.cases.length === 0) {
    errors.push('cases must be a non-empty array');
  }

  const taxonomyIds = new Set((candidate.taxonomy ?? []).map((t) => t.id));
  const seenCaseIds = new Set<string>();

  for (const item of candidate.cases ?? []) {
    if (!item.id || typeof item.id !== 'string') {
      errors.push('Case is missing string id');
      continue;
    }
    if (seenCaseIds.has(item.id)) {
      errors.push(`Duplicate case id: ${item.id}`);
    }
    seenCaseIds.add(item.id);

    if (!item.summary_ar || !item.resolution_ar || !item.trick_ar) {
      errors.push(`Case ${item.id} is missing Arabic summary, resolution, or trick`);
    }
    if (!Array.isArray(item.clues_ar) || item.clues_ar.length === 0) {
      errors.push(`Case ${item.id} must have at least one clue in clues_ar`);
    }
    if (!taxonomyIds.has(item.trick_id)) {
      errors.push(`Case ${item.id} references unknown trick_id: ${item.trick_id}`);
    }
    if (!Array.isArray(item.sources) || item.sources.length === 0) {
      errors.push(`Case ${item.id} must have at least one source`);
    } else {
      for (const src of item.sources) {
        if (!src.title || !src.url || !src.url.startsWith('http')) {
          errors.push(`Case ${item.id} has an invalid source URL or title`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Loads `data/cases.json` from disk and validates it.
 */
export function loadCasesDatabase(customPath?: string): CasesDatabase {
  if (cachedDb && !customPath) {
    return cachedDb;
  }

  const filePath = customPath ?? path.join(process.cwd(), 'data', 'cases.json');
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw) as CasesDatabase;
  const check = validateCasesDatabase(parsed);

  if (!check.valid) {
    throw new Error(`Invalid cases.json: ${check.errors.join('; ')}`);
  }

  if (!customPath) {
    cachedDb = parsed;
  }
  return parsed;
}

/**
 * Returns historical cases eligible for the "حقيقية قديمة" mode
 * (excluding any case with an unreviewed `caveat`).
 */
export function getEnabledRealOldCases(db: CasesDatabase): HistoricalCaseRecord[] {
  return db.cases.filter(isCaseEnabledForRealOld);
}
