import { describe, expect, it } from 'vitest';
import {
  OFFLINE_FALLBACK_CASES,
  buildFallbackCase,
} from '@/data/fallback-cases';
import { adaptHistoricalCaseOffline } from '@/lib/cases/case-engine';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';
import {
  formatArabicPoints,
  getArabicPointsLabelOnly,
} from '@/lib/format-arabic';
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

  it('returns logical clarification for gibberish/unclear inputs and supports victim relationship + culprit pressure trip', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-OFFLINE-UNCLEAR',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 6,
    });
    const innocent = caseData.suspects.find((s) => !s.isCulprit)!;
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;

    for (const gibberish of ['شسشسشسش', 'asdfgh', '؟؟؟!!']) {
      const reply = generateOfflineSuspectReply({
        caseData,
        suspect: innocent,
        question: gibberish,
        historyForSuspect: [],
      });
      expect(reply.topic).toBe('unclear');
      expect(reply.answer).toMatch(/(مش فاهم|مش فاهمة|توضح)/);
      expect(reply.answer).not.toContain(innocent.alibi);
    }

    const relReply = generateOfflineSuspectReply({
      caseData,
      suspect: innocent,
      question: 'علاقتك إيه بالضحية ومن إمتى تعرفه؟',
      historyForSuspect: [],
    });
    expect(relReply.topic).toBe('relationship_victim');
    expect(relReply.answer).toContain(innocent.role);

    const pressuredCulprit = generateOfflineSuspectReply({
      caseData,
      suspect: culprit,
      question: 'كلامك متناقض وبتكدب! إزاي كنت هناك في الوقت ده؟',
      historyForSuspect: [],
    });
    expect(pressuredCulprit.expression).toBe('nervous');
    expect(pressuredCulprit.answer).not.toContain('أنا الجاني');
  });
});

describe('Items 3-5 & 7: 12+ offline cases, non-repeat, clues scale, historical balance, and Arabic formatting', () => {
  it('provides at least 12 distinct offline cases with red herrings and avoids repeating in same session', () => {
    expect(OFFLINE_FALLBACK_CASES.length).toBeGreaterThanOrEqual(12);

    const seenTemplates = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      const built = buildFallbackCase({
        seed: `SESSION-ROUND-${i}`,
        category: 'fictional',
        egyptianSetting: 'random',
        suspectCount: 6,
        excludeCaseIds: Array.from(seenTemplates),
      });
      const match = built.id.match(/^(FB-[A-Z]+-\d+)/);
      const tplId = match?.[1] ?? '';
      expect(tplId).not.toBe('');
      expect(seenTemplates.has(tplId)).toBe(false);
      seenTemplates.add(tplId);
      expect(built.clues.some((c) => c.isRedHerring)).toBe(true);
    }
  });

  it('scales clues to >= max(5, suspectCount - 2), avoids generic witness names, and uses Arabic translations', () => {
    for (const count of [3, 5, 8, 10, 12]) {
      const minExpected = Math.max(5, count - 2);
      const fb = buildFallbackCase({
        seed: `SCALE-${count}`,
        category: 'fictional',
        egyptianSetting: 'farah',
        suspectCount: count,
      });
      expect(fb.suspects).toHaveLength(count);
      expect(fb.clues.length).toBeGreaterThanOrEqual(minExpected);
      const uniqueTitles = new Set(fb.clues.map((c) => c.title));
      expect(uniqueTitles.size).toBe(fb.clues.length);

      const serialized = JSON.stringify(fb);
      expect(serialized).not.toMatch(/الشاهد رقم\s*\d+/);
      expect(serialized).not.toContain('Drugging');
      expect(serialized).not.toContain('cases.json');
    }
  });

  it('builds balanced distinct suspects and >= max(5, count - 2) clues for every enabled historical case', () => {
    const db = loadCasesDatabase();
    const enabled = getEnabledRealOldCases(db);
    expect(enabled.length).toBeGreaterThan(0);

    for (const rec of enabled) {
      for (const count of [5, 10]) {
        const adapted = adaptHistoricalCaseOffline({
          record: rec,
          seed: `HIST-QUALITY-${rec.id}-${count}`,
          suspectCount: count,
        });

        expect(adapted.clues.length).toBeGreaterThanOrEqual(Math.max(5, count - 2));

        const names = new Set(adapted.suspects.map((s) => s.name));
        const roles = new Set(adapted.suspects.map((s) => s.role));
        const alibis = new Set(adapted.suspects.map((s) => s.alibi));
        const motives = new Set(adapted.suspects.map((s) => s.motive));

        expect(names.size).toBe(count);
        expect(roles.size).toBe(count);
        expect(alibis.size).toBe(count);
        expect(motives.size).toBe(count);

        const serializedPublic = JSON.stringify({
          title: adapted.title,
          suspects: adapted.suspects.map((s) => ({
            name: s.name,
            role: s.role,
            alibi: s.alibi,
            motive: s.motive,
          })),
        });
        expect(serializedPublic).not.toContain('المتهم الرئيسي');
        expect(serializedPublic).not.toContain('cases.json');
      }
    }
  });

  it('formats Arabic points with proper singular/dual/plural rules (7 نقاط, 12 نقطة)', () => {
    expect(formatArabicPoints(7)).toBe('7 نقاط');
    expect(formatArabicPoints(3)).toBe('3 نقاط');
    expect(formatArabicPoints(10)).toBe('10 نقاط');
    expect(formatArabicPoints(2)).toBe('2 نقطتين');
    expect(formatArabicPoints(1)).toBe('1 نقطة');
    expect(formatArabicPoints(12)).toBe('12 نقطة');
    expect(getArabicPointsLabelOnly(7)).toBe('نقاط');
    expect(getArabicPointsLabelOnly(2)).toBe('نقطتان');
  });

  it('cycles cleanly through all 12 offline cases without repeats even on a specific setting, then reshuffles for cycle 2', () => {
    const history: string[] = [];
    for (let i = 0; i < 24; i += 1) {
      const built = buildFallbackCase({
        seed: `CYCLE-${i}`,
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
        excludeCaseIds: [...history],
      });
      const match = built.id.match(/^(FB-[A-Z]+-\d+)/);
      const tplId = match?.[1] ?? '';
      expect(tplId).not.toBe('');
      history.push(tplId);
    }

    const cycle1 = history.slice(0, 12);
    const cycle2 = history.slice(12, 24);
    expect(new Set(cycle1).size).toBe(12);
    expect(new Set(cycle2).size).toBe(12);
    expect(cycle1[11]).not.toBe(cycle2[0]);
    expect(cycle1.join(',')).not.toBe(cycle2.join(','));
  });
});
