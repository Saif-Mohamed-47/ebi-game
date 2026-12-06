import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import {
  EBI_VERIFIER_SYSTEM_PROMPT,
  buildVerificationUserPrompt,
} from '@/lib/cases/case-prompts';

describe('verifier prompt contract', () => {
  it('sends claimA, claimB, refutingClueId, decisive and innocentExplanation to the verifier', () => {
    const c = buildFallbackCase({
      seed: 'VER-PROMPT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const prompt = buildVerificationUserPrompt(c);
    expect(prompt).toContain('claimA');
    expect(prompt).toContain('claimB');
    expect(prompt).toContain('refutingClueId');
    expect(prompt).toContain('decisive');
    expect(prompt).toContain('innocentExplanation');
  });

  it('never sends isCulprit, solution, culpritName or truth.fitNote', () => {
    const c = buildFallbackCase({
      seed: 'VER-PROMPT-2',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const prompt = buildVerificationUserPrompt(c);
    expect(prompt).not.toContain('isCulprit');
    expect(prompt).not.toContain('howItWasDone');
    expect(prompt).not.toContain('"culpritName"');
    expect(prompt).not.toContain('fitNote');
  });

  it('defines logicalHoles as real contradictions, not the designed ones', () => {
    expect(EBI_VERIFIER_SYSTEM_PROMPT).toContain('logicalHoles');
    expect(EBI_VERIFIER_SYSTEM_PROMPT).toContain('invalidContradictionIds');
    expect(EBI_VERIFIER_SYSTEM_PROMPT).toContain('التناقضات البنيوية المدرجة في القضية هي آلية اللعب ومطلوبة');
    expect(EBI_VERIFIER_SYSTEM_PROMPT).not.toContain('hasContradiction');
  });
});
