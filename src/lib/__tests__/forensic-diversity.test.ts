import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import {
  buildOfflineForensic,
  composeForensicNarrative,
} from '@/lib/cases/forensic-builder';
import { validateCaseForensic } from '@/lib/cases/case-validator';

describe('Batch 2: Compositional forensic narrative diversity & safety', () => {
  it('produces high diversity across 200 keys with 0 suspect leaks and matching findingMeta.findingId', () => {
    const causes = new Set<string>();
    const limits = new Set<string>();
    const labs = new Set<string>();

    const templateCase = buildFallbackCase({
      seed: 'DIV-BASE',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });

    for (let i = 0; i < 200; i += 1) {
      const c = {
        ...templateCase,
        id: `CASE-DIV-${i}`,
        seed: `SEED-DIV-${i}`,
        title: `قضية التنوع ${i}`,
      };
      const forensic = buildOfflineForensic(c);
      causes.add(forensic.baseline.causeOfDeath);
      limits.add(forensic.baseline.limitations);
      const lab0 = forensic.baseline.labNotes[0]!;
      labs.add(`${lab0.sample}|${lab0.finding}|${lab0.limitation}`);

      // findingMeta lab link matches labNotes[0].id
      const labMeta = forensic.baseline.findingMeta.find(
        (m) => m.findingId === lab0.id,
      );
      expect(labMeta).toBeDefined();

      // Zero suspect name or culprit role leaks
      const publicBlob = JSON.stringify({
        causeOfDeath: forensic.baseline.causeOfDeath,
        limitations: forensic.baseline.limitations,
        labNotes: forensic.baseline.labNotes,
      });
      for (const s of c.suspects) {
        for (const tok of s.name.split(/\s+/)) {
          if (tok.length >= 3) {
            expect(publicBlob).not.toContain(tok);
          }
        }
        if (s.isCulprit && s.role.length >= 4) {
          expect(publicBlob).not.toContain(s.role);
        }
      }

      expect(
        validateCaseForensic({ ...c, forensic }, { requireForensic: true }).valid,
      ).toBe(true);
    }

    expect(causes.size).toBeGreaterThanOrEqual(150);
    expect(limits.size).toBeGreaterThanOrEqual(120);
    expect(labs.size).toBeGreaterThanOrEqual(100);
  });

  it('is deterministic per variantKey and varies when caseId differs with same seed', () => {
    const a1 = composeForensicNarrative('id-A|SEED-1|Title');
    const a2 = composeForensicNarrative('id-A|SEED-1|Title');
    const b = composeForensicNarrative('id-B|SEED-1|Title');

    expect(a2).toEqual(a1);
    expect(b.causeOfDeath).not.toBe(a1.causeOfDeath);
  });
});
