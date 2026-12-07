import type { GeneratedCase } from '@/types/cases';

export interface CaseGenBudget {
  targetMs: number;
  deadlineMs: number;
  genCapMs: number;
  repairCapMs: number;
  verifierCapMs: number;
  minVerifierMs: number;
  allowSecondAttempt: boolean;
}

const MIN_VERIFIER_MS = 4_000;
export const ROOM_AI_WINDOW_MS = 10 * 60 * 1000;
export const ROOM_AI_MAX_PER_WINDOW = 15;

export interface RoomAiWindow {
  startedAt: number;
  count: number;
}

/**
 * Pure per-room AI generation budget check (15 AI generations per 10 minutes).
 */
export function checkAndConsumeRoomAiBudget(
  windowState: RoomAiWindow | null | undefined,
  now: number = Date.now(),
): { allowed: boolean; nextWindow: RoomAiWindow } {
  if (
    !windowState ||
    !Number.isFinite(windowState.startedAt) ||
    now - windowState.startedAt >= ROOM_AI_WINDOW_MS
  ) {
    return {
      allowed: true,
      nextWindow: { startedAt: now, count: 1 },
    };
  }
  if (windowState.count >= ROOM_AI_MAX_PER_WINDOW) {
    return {
      allowed: false,
      nextWindow: windowState,
    };
  }
  return {
    allowed: true,
    nextWindow: {
      startedAt: windowState.startedAt,
      count: windowState.count + 1,
    },
  };
}

/**
 * Explicit time-budget planner per suspect count.
 * Guarantees Condition A: `genCapMs + verifierCapMs + 1_000 <= deadlineMs`.
 */
export function planCaseGenBudget(suspectCount: number): CaseGenBudget {
  const n = Math.max(3, Math.min(12, Math.round(suspectCount || 5)));
  if (n <= 4) {
    return {
      targetMs: 30_000,
      deadlineMs: 34_000,
      genCapMs: 18_000,
      verifierCapMs: 8_000,
      repairCapMs: 8_000,
      minVerifierMs: MIN_VERIFIER_MS,
      allowSecondAttempt: true,
    };
  }
  if (n <= 6) {
    return {
      targetMs: 20_000,
      deadlineMs: 24_000,
      genCapMs: 14_000,
      verifierCapMs: 5_000,
      repairCapMs: 6_000,
      minVerifierMs: MIN_VERIFIER_MS,
      allowSecondAttempt: true,
    };
  }
  if (n <= 8) {
    return {
      targetMs: 34_000,
      deadlineMs: 42_000,
      genCapMs: 26_000,
      verifierCapMs: 10_000,
      repairCapMs: 8_000,
      minVerifierMs: MIN_VERIFIER_MS,
      allowSecondAttempt: true,
    };
  }
  return {
    targetMs: 34_000,
    deadlineMs: 42_000,
    genCapMs: 26_000,
    verifierCapMs: 10_000,
    repairCapMs: 6_000,
    minVerifierMs: MIN_VERIFIER_MS,
    allowSecondAttempt: true,
  };
}

/**
 * Runtime Condition B: a second/repair attempt only starts if enough time remains
 * for BOTH the repair call and a real verifier pass (>= 4s + 500ms buffer).
 */
export function canStartSecondAttempt(
  remainingMs: number,
  budget: CaseGenBudget,
): boolean {
  return remainingMs >= budget.repairCapMs + budget.minVerifierMs + 500;
}

/**
 * Pure policy deciding whether the AI verifier runs on a candidate case.
 */
export function shouldRunVerifier(params: {
  hard: string[];
  soft: string[];
  hasCustomCaller: boolean;
  samplingDue: boolean;
}): boolean {
  if (params.hard.length > 0) return false;
  if (params.hasCustomCaller) return true;
  if (params.soft.length > 0) return true;
  return params.samplingDue;
}

/**
 * Deterministic 1-based sampling policy:
 * - First case in any room (caseSeq=1) and every 3rd case (1, 4, 7, ...) is due.
 * - Any streak of >= 2 consecutive structural_only cases forces verification on the next case.
 * - Missing stored room fails safe to caseSeq=1 (due).
 */
export function resolveDeterministicSampling(params: {
  servedBefore: number;
  consecutiveStructural: number;
  hasStoredRoom: boolean;
}): { caseSeq: number; samplingDue: boolean; structuralRun: number } {
  const served = params.hasStoredRoom ? Math.max(0, params.servedBefore) : 0;
  const caseSeq = served + 1;
  const structuralRun = params.hasStoredRoom
    ? Math.max(0, params.consecutiveStructural)
    : 0;
  const samplingDue = caseSeq % 3 === 1 || structuralRun >= 2;
  return { caseSeq, samplingDue, structuralRun };
}

export type CacheRecheckReason =
  | 'not_due'
  | 'already_verified'
  | 'no_verifier'
  | 'deadline'
  | 'recheck';

/**
 * Pure decision helper explaining why a cached/served AI case is or isn't re-checked.
 */
export function resolveCacheRecheckDecision(p: {
  samplingDue: boolean;
  cachedVerified: boolean;
  canVerify: boolean;
  remainingMs: number;
  minVerifierMs: number;
}): { recheck: boolean; reason: CacheRecheckReason } {
  if (p.cachedVerified) {
    return { recheck: false, reason: 'already_verified' };
  }
  if (!p.samplingDue) {
    return { recheck: false, reason: 'not_due' };
  }
  if (!p.canVerify) {
    return { recheck: false, reason: 'no_verifier' };
  }
  if (p.remainingMs < p.minVerifierMs) {
    return { recheck: false, reason: 'deadline' };
  }
  return { recheck: true, reason: 'recheck' };
}

/**
 * Pure gate deciding whether a cached AI case needs an AI verification re-check.
 */
export function decideCacheRecheck(p: {
  samplingDue: boolean;
  cachedVerified: boolean;
  canVerify: boolean;
  remainingMs: number;
  minVerifierMs: number;
}): boolean {
  return resolveCacheRecheckDecision(p).recheck;
}

/**
 * Pure helper attaching truthful verification metadata to a candidate case.
 */
export function applyVerificationMeta(
  caseData: GeneratedCase,
  params: { verifierRan: boolean; verificationMs: number },
): GeneratedCase {
  if (!params.verifierRan) {
    return {
      ...caseData,
      generationMeta: {
        ...caseData.generationMeta,
        verifiedByAi: false,
        verifierRan: false,
        verification: 'structural_only',
        verifierConclusion: 'اتفحصت هيكلياً بدون مراجعة ذكية.',
      },
    };
  }
  return {
    ...caseData,
    generationMeta: {
      ...caseData.generationMeta,
      verifierRan: true,
      verification: 'ai',
    },
  };
}
