import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { computeDifficultyProfile } from '@/lib/difficulty';
import {
  ARABIC_TEXT_CONSTRAINTS,
  buildFictionalCasePrompt,
} from '@/lib/cases/case-prompts';
import {
  repairCorruptedCaseText,
  validateGeneratedCaseStructureTiered,
} from '@/lib/cases/case-validator';
import { containsMidWordDot } from '@/lib/security/text-sanitize';

describe('case-repair & Arabic-only prompt constraints', () => {
  it('allows valid Arabic honorific abbreviations like د.أحمد without false positive mid-word dot', () => {
    expect(containsMidWordDot('د.أحمد الشهاوي')).toBe(false);
    expect(containsMidWordDot('الس.وهاجي')).toBe(true);
  });

  it('repairs mixed Arabic/Latin tokens, mid-word dots, glued abbreviations, and stray CJK chars so tiered validation passes with hard: []', () => {
    const base = buildFallbackCase({
      seed: 'REPAIR-FIXTURE',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const corrupted = {
      ...base,
      title: 'لغز د.أحمد في الس.وهاجي',
      incidentSummary: `${base.incidentSummary} وتفاصيل 漢字 إضافية.`,
      suspects: base.suspects.map((s, idx) => {
        if (idx === 0) return { ...s, name: 'عادل السيوفيx' }; // < 40% Latin -> stripped
        if (idx === 1) return { ...s, name: 'الشamy' }; // >= 40% Latin -> replaced with unique Arabic name
        return { ...s, alibi: `${s.alibi} عند د.أحمد` };
      }),
    };

    const { repairedCase, repairedFields, unrecoverableFields } =
      repairCorruptedCaseText(corrupted);
    expect(unrecoverableFields).toHaveLength(0);
    expect(repairedFields.length).toBeGreaterThanOrEqual(3);
    expect(repairedCase.title).toContain('د. أحمد');
    expect(repairedCase.title).not.toContain('الس.وهاجي');
    expect(repairedCase.incidentSummary).not.toContain('漢字');

    const tiered = validateGeneratedCaseStructureTiered(repairedCase, 3);
    expect(tiered.hard).toEqual([]);
    expect(tiered.valid).toBe(true);
  });

  it('includes explicit Arabic-only and abbreviation constraints in buildFictionalCasePrompt', () => {
    const prompt = buildFictionalCasePrompt({
      seed: 'PROMPT-CHECK',
      setting: 'ahwa',
      difficulty: computeDifficultyProfile(5),
      trick: { id: 'T1', name: 'تبديل', desc: 'وصف' },
    });
    expect(prompt).toContain(ARABIC_TEXT_CONSTRAINTS);
    expect(prompt).toContain('ممنوع أي حرف لاتيني');
    expect(prompt).toContain('ممنوع نقط جوه الكلمة');
  });

  it('includes structured field/rule feedback in buildFictionalCasePrompt without user-facing error apologies', () => {
    const prompt = buildFictionalCasePrompt({
      seed: 'FEEDBACK-CHECK',
      setting: 'ahwa',
      difficulty: computeDifficultyProfile(5),
      trick: { id: 'T1', name: 'تبديل', desc: 'وصف' },
      retryFeedback: 'suspects[1].name = "الشamy" ← ممنوع خلط عربي/لاتيني',
    });
    expect(prompt).toContain('suspects[1].name');
    expect(prompt).toContain('ممنوع خلط عربي/لاتيني');
    expect(prompt).not.toContain('مشغولة دلوقتي');
  });
});
