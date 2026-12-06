export interface CaseGenBudget {
  deadlineMs: number;
  genCapMs: number;
  repairCapMs: number;
  verifierCapMs: number;
  minVerifierMs: number;
  allowSecondAttempt: boolean;
}

const MIN_VERIFIER_MS = 4_000;

/**
 * Explicit time-budget planner per suspect count.
 * Guarantees Condition A: `genCapMs + verifierCapMs + 1_000 <= deadlineMs`.
 */
export function planCaseGenBudget(suspectCount: number): CaseGenBudget {
  const n = Math.max(3, Math.min(12, Math.round(suspectCount || 5)));
  if (n <= 4) {
    return {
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
      deadlineMs: 38_000,
      genCapMs: 22_000,
      verifierCapMs: 9_000,
      repairCapMs: 8_000,
      minVerifierMs: MIN_VERIFIER_MS,
      allowSecondAttempt: true,
    };
  }
  if (n <= 8) {
    return {
      deadlineMs: 42_000,
      genCapMs: 26_000,
      verifierCapMs: 10_000,
      repairCapMs: 8_000,
      minVerifierMs: MIN_VERIFIER_MS,
      allowSecondAttempt: true,
    };
  }
  return {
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
