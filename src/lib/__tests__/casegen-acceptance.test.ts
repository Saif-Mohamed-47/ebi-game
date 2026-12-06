import { describe, expect, it } from 'vitest';
import {
  decideCaseAcceptance,
  type CaseVerifierVerdict,
} from '@/lib/cases/case-acceptance';

function makeBaseVerdict(
  overrides: Partial<CaseVerifierVerdict> = {},
): CaseVerifierVerdict {
  return {
    culpritId: 's1',
    evidenceClueIds: ['c5'],
    logicalHoles: [],
    invalidContradictionIds: [],
    equallyImplicatedInnocentIds: [],
    requiresInterrogation: true,
    forensicNarrowsToSingleSuspect: false,
    forensicConsistent: true,
    reasoning: 'الأدلة والتناقضات متسقة.',
    ...overrides,
  };
}

const baseCandidate = {
  suspectCount: 5,
  solution: {
    culpritId: 's1',
    culpritName: 'عادل السيوفي',
    timeline: [],
    howItWasDone: 'ضربة سريعة',
    keyCluesUsed: ['c5'],
    commonMistakes: '',
    trickExplanation: '',
  },
  keyClueId: 'c5',
  difficultyTag: 'interrogation_required' as const,
  suspects: [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }, { id: 's5' }],
};

describe('decideCaseAcceptance', () => {
  it('accepts a clean case whose verdict has no logical holes', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict(),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.salvaged).toBe(false);
    expect(res.hardFailures).toEqual([]);
    expect(res.softWarnings).toEqual([]);
    expect(res.difficultyTag).toBe('interrogation_required');
  });

  it('accepts when the verifier does not cite the key clue', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ evidenceClueIds: ['c3'] }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.softWarnings).toContain('key_clue_not_cited');
  });

  it('rejects on wrong culprit', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ culpritId: 's2' }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(false);
    expect(res.hardFailures).toContain('wrong_culprit');
  });

  it('accepts a single minor logical hole with softWarning, and rejects >= 2 holes or a core hole touching keyClueId/culprit', () => {
    const minor = decideCaseAcceptance({
      verdict: makeBaseVerdict({
        logicalHoles: [{ where: 'c2 vs c4', what: 'تفصيلة جانبية غير متسقة' }],
      }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(minor.accepted).toBe(true);
    expect(minor.softWarnings).toContain('single_minor_hole');

    const twoHoles = decideCaseAcceptance({
      verdict: makeBaseVerdict({
        logicalHoles: [
          { where: 'c2 vs c4', what: 'تعارض زمني' },
          { where: 'c1 vs c3', what: 'ثغرة تانية' },
        ],
      }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(twoHoles.accepted).toBe(false);
    expect(twoHoles.hardFailures).toContain('logical_hole');

    const coreHole = decideCaseAcceptance({
      verdict: makeBaseVerdict({
        logicalHoles: [{ where: 'c5', what: 'الدليل الحاسم متناقض' }],
      }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(coreHole.accepted).toBe(false);
    expect(coreHole.hardFailures).toContain('logical_hole');
  });

  it('salvages invalidContradictionIds with dropped_contradictions softWarning', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ invalidContradictionIds: ['con-1'] }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.softWarnings).toContain('dropped_contradictions:1');
  });

  it('rejects when the verifier finds no unique culprit (ambiguous_case)', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ culpritId: null }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(false);
    expect(res.hardFailures).toContain('ambiguous_case');
  });

  it('accepts with a soft warning when an innocent is flagged as equally implicated', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ equallyImplicatedInnocentIds: ['s3'] }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.softWarnings).toContain('innocent_flagged');
  });

  it('salvages with clue_deducible when interrogation is not required at 5 suspects', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ requiresInterrogation: false }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.salvaged).toBe(true);
    expect(res.difficultyTag).toBe('clue_deducible');
    expect(res.softWarnings).toContain('no_interrogation_needed');
  });

  it('never downgrades difficultyTag when interrogation is required', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({ requiresInterrogation: true }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.difficultyTag).toBe('interrogation_required');
  });

  it('replaces forensic on forensic_flag without rejecting the case', () => {
    const res = decideCaseAcceptance({
      verdict: makeBaseVerdict({
        forensicNarrowsToSingleSuspect: true,
        forensicConsistent: false,
      }),
      candidate: baseCandidate,
      attempt: 1,
    });
    expect(res.accepted).toBe(true);
    expect(res.softWarnings).toContain('forensic_flag');
  });
});
