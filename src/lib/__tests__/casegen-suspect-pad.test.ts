import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import {
  padMissingSuspect,
  validateGeneratedCaseStructureTiered,
} from '@/lib/cases/case-validator';

describe('padMissingSuspect (R3.5)', () => {
  it('pads a 5-suspect case up to 6 with a unique innocent decoy without altering culprit or clues', () => {
    const base = buildFallbackCase({
      seed: 'PAD-5-TO-6',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 6,
    });
    const fiveOnly = {
      ...base,
      suspectCount: 5,
      suspects: base.suspects.filter((s) => !s.isCulprit).slice(0, 4).concat(
        base.suspects.find((s) => s.isCulprit)!,
      ),
    };
    const origCluesCount = fiveOnly.clues.length;
    const origContradictionsCount = fiveOnly.contradictions.length;
    const origCulpritId = fiveOnly.solution.culpritId;

    const padded = padMissingSuspect(fiveOnly, 6);
    expect(padded).not.toBeNull();
    expect(padded!.suspects).toHaveLength(6);
    expect(padded!.clues).toHaveLength(origCluesCount);
    expect(padded!.contradictions).toHaveLength(origContradictionsCount);
    expect(padded!.solution.culpritId).toBe(origCulpritId);

    const added = padded!.suspects[5]!;
    expect(added.isCulprit).toBe(false);
    expect(
      padded!.suspects.filter((s) => s.name === added.name),
    ).toHaveLength(1);

    const tiered = validateGeneratedCaseStructureTiered(padded!, 6);
    expect(tiered.hard).toEqual([]);
    expect(tiered.valid).toBe(true);

    // Delta > 1 returns null
    expect(padMissingSuspect(fiveOnly, 7)).toBeNull();
  });
});
