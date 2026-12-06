import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { buildOfflineForensic } from '@/lib/cases/forensic-builder';
import { validateCaseForensic } from '@/lib/cases/case-validator';
import type { GeneratedCase } from '@/types/cases';

function makeCase(seed: string, title: string, victim: string): GeneratedCase {
  const base = buildFallbackCase({
    seed,
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 5,
  });
  return {
    ...base,
    seed,
    title,
    victim,
  };
}

describe('Deterministic forensic report variation', () => {
  it('two different historical cases get different baselines', () => {
    const caseIn02 = makeCase('IN-02-HIST', 'لغز قصر السكاكيني', 'عزت باشا');
    const caseIn04 = makeCase('IN-04-HIST', 'حادثة باب اللوق', 'حسن بك');

    const a = buildOfflineForensic(caseIn02);
    const b = buildOfflineForensic(caseIn04);

    expect(a.baseline.examinerName).not.toBe(b.baseline.examinerName);
    expect(a.baseline.timeOfDeath.from).not.toBe(b.baseline.timeOfDeath.from);
    expect(a.baseline.injuries[0]?.location).not.toBe(
      b.baseline.injuries[0]?.location,
    );
  });

  it('is deterministic per case, produces >= 12 distinct injury combos with 0 duplicates across 20 caseIds, and never leaks suspect names', () => {
    const caseIn02 = makeCase('IN-02-DET', 'لغز قصر السكاكيني', 'عزت باشا');
    const first = buildOfflineForensic(caseIn02);
    const second = buildOfflineForensic(caseIn02);
    expect(second).toEqual(first);

    const injuryPairs = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const base = makeCase(`VAR-CASE-${i}`, `قضية رقم ${i}`, `ضحية ${i}`);
      const c = { ...base, id: `case-var-${i}` };
      const forensic = buildOfflineForensic(c);
      const [inj1, inj2] = forensic.baseline.injuries;
      expect(inj1?.location).not.toBe(inj2?.location);
      expect(inj1?.description).not.toBe(inj2?.description);
      injuryPairs.add(
        `${inj1?.location}|${inj1?.description}|${inj2?.location}|${inj2?.description}`,
      );

      const blob = JSON.stringify({
        baseline: forensic.baseline,
        tests: forensic.tests,
      });
      for (const s of c.suspects) {
        expect(blob).not.toContain(s.name);
      }
      const check = validateCaseForensic(
        { ...c, forensic },
        { requireForensic: true },
      );
      expect(check.valid).toBe(true);
    }
    expect(injuryPairs.size).toBe(20);
    expect(injuryPairs.size).toBeGreaterThanOrEqual(12);
  });
});
