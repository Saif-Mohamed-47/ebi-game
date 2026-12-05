import { formatArabicClues } from '@/lib/format-arabic';
import type { DifficultyProfile } from '@/types/game';

export const MIN_SUSPECTS = 3;
export const MAX_SUSPECTS = 12;
export const DEFAULT_SUSPECTS = 5;

/**
 * Clamps suspect count to the supported range [3, 12].
 */
export function computeInterrogationBudget(params: {
  playerCount: number;
  suspectCount: number;
}): number {
  const players = Math.max(1, Math.round(params.playerCount || 1));
  const raw = params.suspectCount >= 7 ? players * 4 : players * 3;
  return Math.min(40, Math.max(6, raw));
}

export function clampSuspectCount(count: number): number {
  if (!Number.isFinite(count)) return DEFAULT_SUSPECTS;
  return Math.min(MAX_SUSPECTS, Math.max(MIN_SUSPECTS, Math.round(count)));
}

/**
 * Computes the real difficulty profile from the chosen suspect count.
 * Increasing suspects automatically scales clues, contradictions, red herrings,
 * and multi-step deduction depth — not just adding more characters.
 */
export function computeDifficultyProfile(rawCount: number): DifficultyProfile {
  const suspectCount = clampSuspectCount(rawCount);
  const cluesCount = Math.min(14, suspectCount + 2);
  const contradictionsCount = Math.max(2, Math.round(suspectCount * 0.6));
  const redHerringsCount = Math.max(1, Math.floor((suspectCount - 1) * 0.65));
  const connectionsDepth =
    suspectCount <= 4 ? 2 : suspectCount <= 7 ? 3 : suspectCount <= 10 ? 4 : 5;

  let levelLabel = 'تحقيق سريع';
  if (suspectCount >= 5 && suspectCount <= 6) {
    levelLabel = 'قضية دسمة';
  } else if (suspectCount >= 7 && suspectCount <= 9) {
    levelLabel = 'ملف معقد';
  } else if (suspectCount >= 10) {
    levelLabel = 'لغز مخابراتي';
  }

  return {
    suspectCount,
    levelLabel,
    cluesCount,
    contradictionsCount,
    redHerringsCount,
    connectionsDepth,
    summaryAr: `${formatArabicClues(cluesCount)} • ${contradictionsCount} تناقضات • ${redHerringsCount} خيوط مضللة • ربط من ${connectionsDepth} خطوات`,
  };
}
