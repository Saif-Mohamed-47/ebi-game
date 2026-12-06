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
export const ROOM_AI_MAX_PER_WINDOW = 6;

export interface RoomAiWindow {
  startedAt: number;
  count: number;
}

/**
 * Pure per-room AI generation budget check (6 AI generations per 10 minutes).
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
