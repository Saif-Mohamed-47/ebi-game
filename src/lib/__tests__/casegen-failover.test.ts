import { describe, expect, it } from 'vitest';
import { deriveFailoverBudgetMs } from '@/lib/llm/provider';

describe('Batch 3: deriveFailoverBudgetMs', () => {
  it('caps Gemini failover budget at 9_000ms for 22_000ms timeout when fallback exists', () => {
    expect(
      deriveFailoverBudgetMs({ timeoutMs: 22_000, hasFallback: true }),
    ).toBe(9_000);
  });

  it('floors Gemini failover budget at 4_000ms for 6_000ms timeout when fallback exists', () => {
    expect(
      deriveFailoverBudgetMs({ timeoutMs: 6_000, hasFallback: true }),
    ).toBe(4_000);
  });

  it('returns undefined when no fallback provider is available', () => {
    expect(
      deriveFailoverBudgetMs({ timeoutMs: 22_000, hasFallback: false }),
    ).toBeUndefined();
  });
});
