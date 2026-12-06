import { describe, expect, it } from 'vitest';
import {
  canStartSecondAttempt,
  planCaseGenBudget,
} from '@/lib/cases/case-budget';

describe('planCaseGenBudget & Condition A/B invariants', () => {
  it('satisfies Condition A (genCapMs + verifierCapMs + 1000 <= deadlineMs) and deadlineMs <= 42000 for 3..12', () => {
    for (let n = 3; n <= 12; n += 1) {
      const b = planCaseGenBudget(n);
      expect(b.deadlineMs).toBeLessThanOrEqual(42_000);
      expect(b.repairCapMs).toBeGreaterThan(0);
      expect(b.minVerifierMs).toBe(4_000);
      expect(b.genCapMs + b.verifierCapMs + 1_000).toBeLessThanOrEqual(
        b.deadlineMs,
      );
    }
  });

  it('uses tight 24_000/14_000/5_000/6_000 budget for 5-6 suspects', () => {
    const b5 = planCaseGenBudget(5);
    const b6 = planCaseGenBudget(6);
    for (const b of [b5, b6]) {
      expect(b.deadlineMs).toBe(24_000);
      expect(b.genCapMs).toBe(14_000);
      expect(b.verifierCapMs).toBe(5_000);
      expect(b.repairCapMs).toBe(6_000);
      expect(b.genCapMs + b.verifierCapMs + 1_000).toBeLessThanOrEqual(
        b.deadlineMs,
      );
    }
  });

  it('enforces Condition B: disallows second attempt when remaining < repairCapMs + minVerifierMs + 500', () => {
    const b6 = planCaseGenBudget(6);
    expect(
      canStartSecondAttempt(b6.repairCapMs + b6.minVerifierMs + 499, b6),
    ).toBe(false);
    expect(
      canStartSecondAttempt(b6.repairCapMs + b6.minVerifierMs + 500, b6),
    ).toBe(true);
  });
});
