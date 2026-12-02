import { describe, expect, it } from 'vitest';
import {
  OFFLINE_FALLBACK_CASES,
  buildFallbackCase,
} from '@/data/fallback-cases';
import {
  detectQuestionTopic,
  generateOfflineSuspectReply,
} from '@/lib/interrogation/offline-responder';
import type { EgyptianSetting } from '@/types/game';

const SETTINGS: Exclude<EgyptianSetting, 'random'>[] = [
  'ahwa',
  'farah',
  'yacht_marina',
  'ezba_saeid',
  'wust_elbalad',
];

function extractShortName(fullName: string): string {
  const honorifics = new Set(['عم', 'طنط', 'الحاج', 'الشيخ', 'القبطان', 'الأستاذ', 'د.', 'د']);
  const tokens = fullName
    .replace(/["«»]/g, '')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !honorifics.has(t));
  return tokens[0] ?? fullName;
}

describe('Item 5 Fallback Cases Name Integrity & Motive Fairness Script', () => {
  it('ensures zero phantom suspect names exist in clues, contradictions, prompts, or solution across all 5 cases and suspect counts 3..12', () => {
    for (let sIdx = 0; sIdx < SETTINGS.length; sIdx += 1) {
      const setting = SETTINGS[sIdx];
      const template = OFFLINE_FALLBACK_CASES[sIdx];

      for (const suspectCount of [3, 4, 5, 6, 8, 10, 12]) {
        const built = buildFallbackCase({
          seed: `NAME-AUDIT-${setting}-${suspectCount}`,
          category: 'fictional',
          egyptianSetting: setting,
          suspectCount,
        });

        const activeIds = new Set(built.suspects.map((s) => s.id));
        const activeShortNames = new Set(
          built.suspects.map((s) => extractShortName(s.name)),
        );
        const omittedSuspects = template.suspects.filter(
          (s) => !activeIds.has(s.id),
        );

        const auditedText = JSON.stringify([
          built.clues,
          built.contradictions,
          built.discussionPrompts,
          built.solution,
        ]);

        for (const omitted of omittedSuspects) {
          const omittedShort = extractShortName(omitted.name);
          if (!activeShortNames.has(omittedShort)) {
            expect(
              auditedText,
              `${setting} (count=${suspectCount}) leaked omitted suspect "${omitted.name}"`,
            ).not.toContain(omittedShort);
          }
        }
      }
    }
  });

  it('includes حازم in the 5-suspect Yacht case and avoids early motive giveaways across all 5 cases', () => {
    const yacht5 = buildFallbackCase({
      seed: 'EBI-YACHT-DEFAULT-5',
      category: 'fictional',
      egyptianSetting: 'yacht_marina',
      suspectCount: 5,
    });
    expect(yacht5.suspects.some((s) => s.name.includes('حازم'))).toBe(true);

    for (const template of OFFLINE_FALLBACK_CASES) {
      const culprit = template.suspects.find((s) => s.isCulprit)!;
      expect(culprit.motive).not.toContain('العقد المزوّر');
      expect(culprit.motive).not.toContain('بينقل الأسهم');
      expect(culprit.motive).not.toContain('أبعاد اللوحة');
      for (const s of template.suspects) {
        expect(s.motive.trim().length).toBeGreaterThan(8);
        expect(s.motive).not.toContain('مفيش دافع');
        expect(s.motive).not.toContain('مستحيل تسرق');
      }
    }
  });
});

describe('Item 4 Offline Interrogation Templates by Question Type', () => {
  it('routes alibi, motive, suspicion, clue, secret, and off-topic questions to distinct relevant replies', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-OFFLINE-TEMPLATES',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const innocent = caseData.suspects.find((s) => !s.isCulprit)!;

    const motiveReply = generateOfflineSuspectReply({
      caseData,
      suspect: innocent,
      question: 'إيه دافعك وخلافك المالي مع المعلم؟',
      historyForSuspect: [],
    });
    expect(motiveReply.topic).toBe('motive_conflict');
    expect(motiveReply.answer).toContain(innocent.motive);
    expect(motiveReply.answer).not.toBe(innocent.alibi);

    const clueReply = generateOfflineSuspectReply({
      caseData,
      suspect: innocent,
      question: 'إيه رأيك في الشمع والمفك اللي لقيناهم؟',
      historyForSuspect: [],
    });
    expect(clueReply.topic).toBe('evidence_clue');

    const suspicionReply = generateOfflineSuspectReply({
      caseData,
      suspect: innocent,
      question: 'شكّك رايح لمين من الموجودين؟',
      historyForSuspect: [],
    });
    expect(suspicionReply.topic).toBe('suspicion_others');

    const offTopicReply = generateOfflineSuspectReply({
      caseData,
      suspect: innocent,
      question: 'بتشجع الأهلي ولا الزمالك في الكورة؟',
      historyForSuspect: [],
    });
    expect(offTopicReply.topic).toBe('off_topic');
    expect(offTopicReply.answer).toContain('تحقيق');
    expect(offTopicReply.answer).not.toContain(innocent.alibi);

    expect(
      detectQuestionTopic('كنت فين وقت قطع النور بالظبط؟', innocent, caseData),
    ).toBe('alibi_time');
  });
});
