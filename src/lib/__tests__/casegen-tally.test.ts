import { beforeEach, describe, expect, it } from 'vitest';
import {
  getCaseGenTally,
  recordCaseGenOutcome,
  resetCaseGenTallyForTests,
  resolveCaseGenModeKey,
} from '@/lib/cases/casegen-tally';

describe('casegen-tally', () => {
  beforeEach(() => {
    resetCaseGenTallyForTests();
  });

  it('tracks generated, unverified, fallback, and cacheFallback separately with p50/p95 and duel isolation', () => {
    expect(resolveCaseGenModeKey({ mode: 'duel', suspectCount: 5 })).toBe('duel');
    expect(resolveCaseGenModeKey({ mode: 'online', suspectCount: 5 })).toBe('s5');
    expect(resolveCaseGenModeKey({ mode: '3', suspectCount: 3 })).toBe('s3');
    expect(resolveCaseGenModeKey({ mode: '6', suspectCount: 5 })).toBe('s6');
    expect(resolveCaseGenModeKey({ mode: '7', suspectCount: 7 })).toBe('s7');
    expect(resolveCaseGenModeKey({ suspectCount: 6 })).toBe('s6');

    recordCaseGenOutcome({
      modeKey: 's6',
      servedFrom: 'generated',
      totalMs: 12_000,
      attempts: 1,
    });
    recordCaseGenOutcome({
      modeKey: 's6',
      servedFrom: 'unverified_ai',
      totalMs: 25_000,
      attempts: 2,
    });
    recordCaseGenOutcome({
      modeKey: 's6',
      servedFrom: 'fallback',
      totalMs: 38_000,
      attempts: 2,
      failure: 'provider_error:truncated_output',
      outputChars: 4200,
    });
    recordCaseGenOutcome({
      modeKey: 's6',
      servedFrom: 'cache',
      cachedCaseKind: 'fallback',
      totalMs: 50,
      attempts: 1,
    });
    recordCaseGenOutcome({
      modeKey: 'duel',
      servedFrom: 'generated',
      totalMs: 10_000,
      attempts: 1,
    });

    const tally = getCaseGenTally();
    expect(tally.s6.total).toBe(4);
    expect(tally.s6.generated).toBe(1);
    expect(tally.s6.unverified).toBe(1);
    expect(tally.s6.fallback).toBe(1);
    expect(tally.s6.cacheFallback).toBe(1);
    expect(tally.s6.cache).toBe(0);
    expect(tally.s6.failures['provider_error:truncated_output']).toBe(1);
    expect(tally.s6.latencyMs.p50).toBe(12_000);
    expect(tally.s6.latencyMs.max).toBe(38_000);
    expect(tally.s6.lastOutputChars).toBe(4200);

    expect(tally.duel.total).toBe(1);
    expect(tally.duel.generated).toBe(1);
    expect(tally.s5).toBeUndefined();
  });
});
