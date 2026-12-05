import {
  AVATAR_BG_COLORS,
  EYE_STYLES,
  FACE_SHAPES,
  HAIR_COLORS,
  SKIN_TONES,
  randomizeAvatar,
} from '@/lib/avatar';
import {
  formatContradictionText,
  isStructuredContradiction,
} from '@/lib/cases/case-shape';
import {
  containsForeignScriptCharacters,
  containsMidWordDot,
  containsMixedArabicLatinWord,
  containsPlaceholderCharacterLabel,
} from '@/lib/security/text-sanitize';
import type { GeneratedCase } from '@/types/cases';
import type { AvatarAccessory, AvatarConfig, HairStyle } from '@/types/game';

/**
 * Deterministic 32-bit FNV-1a + Mulberry32 PRNG so any seed produces reproducible selections.
 */
export function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createSeededRng(seed: string): () => number {
  let a = hashSeed(seed || 'EBI-DEFAULT');
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function inferLikelyGender(name = '', role = ''): 'female' | 'male' {
  const combined = `${name} ${role}`;
  if (
    /(أميرة|سارة|ندى|رانيا|سمر|إيمان|سعاد|طنط|ليلى|نور|دينا|نجاة|ياسمين|نادين|سلمى|فاطمة|مريم|هبة|منى|منة|آية|هدى|داليا|سلوى|نهى|سهام|منال|شيرين|سنية|نرمين|مها|نجلاء|سماح|عفاف|ماجدة|ثريا|ميرفت|ريهام|نسمة|فريدة|لبنى|راندا|زهيرة|شوقية|أمينة|نادية|دعاء|ميار|نانسي|أسمهان|جيهان|ليان|نيفين|فوزية|كريمة|سيدة|امرأة|زوجة|بنت|أخت|شقيقة|خبيرة|مديرة|محامية|تاجرة|طالبة|ناقدة|جارة|وصيفة|مصممة|حارسة|سكرتيرة|ضيفة|عمة|مضيفة|باحثة|كاتبة|منسقة|أمينة|جليسة|مربية|طبيبة|مستشارة|بائعة)/.test(
      combined,
    )
  ) {
    return 'female';
  }
  return 'male';
}

export function generateSeededSuspectAvatar(
  seed: string,
  suspectName?: string,
  suspectRole?: string,
): AvatarConfig {
  const rng = createSeededRng(seed);
  if (!suspectName && !suspectRole) {
    return randomizeAvatar(rng);
  }

  const gender = inferLikelyGender(suspectName, suspectRole);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];

  const hairPool: HairStyle[] =
    gender === 'female'
      ? ['long_wavy', 'bun', 'hijab', 'curly', 'parted']
      : ['short_fade', 'curly', 'parted', 'spiky', 'bald'];

  const accessoryPool: AvatarAccessory[] =
    gender === 'female'
      ? ['none', 'none', 'glasses', 'sunglasses', 'earpiece']
      : ['none', 'none', 'glasses', 'sunglasses', 'mustache', 'beard', 'earpiece', 'tarboosh'];

  const eyePool = EYE_STYLES.filter((e) => e.id !== 'wink');

  return {
    faceShape: pick(FACE_SHAPES).id,
    skinTone: pick(SKIN_TONES).hex,
    hairStyle: pick(hairPool),
    hairColor: pick(HAIR_COLORS).hex,
    eyeStyle: pick(eyePool).id,
    accessory: pick(accessoryPool),
    bgColor: pick(AVATAR_BG_COLORS).hex,
  };
}

/**
 * Forbidden real-life / sensitive topic patterns that must never appear in generated cases.
 */
const DISALLOWED_SENSITIVE_TERMS = [
  'اغتصاب',
  'اعتداء جنسي',
  'تحرش جنسي',
  'طفل مقتول',
  'أطفال',
  'قاصر',
];

export interface CaseValidationReport {
  valid: boolean;
  errors: string[];
}

/**
 * Validates structural consistency, culprit uniqueness, clue presence,
 * and safety rules for any generated or adapted case before showing it to players.
 */
export function validateGeneratedCaseStructure(
  candidate: GeneratedCase,
  expectedSuspectCount?: number,
): CaseValidationReport {
  const errors: string[] = [];

  if (!candidate.title || candidate.title.trim().length < 4) {
    errors.push('Case title is missing or too short.');
  }
  if (
    candidate.category !== 'real_old' &&
    (!candidate.victim || candidate.victim.trim().length < 3)
  ) {
    errors.push('Case victim full name (victim field) is required.');
  }
  if (!candidate.incidentSummary || candidate.incidentSummary.trim().length < 20) {
    errors.push('Incident summary is missing or too short.');
  }
  if (!Array.isArray(candidate.suspects) || candidate.suspects.length < 3) {
    errors.push('Case must include at least 3 suspects.');
  }
  if (
    expectedSuspectCount !== undefined &&
    candidate.suspects.length !== expectedSuspectCount
  ) {
    errors.push(
      `Expected ${expectedSuspectCount} suspects, got ${candidate.suspects.length}.`,
    );
  }

  const culpritList = candidate.suspects.filter((s) => s.isCulprit);
  if (culpritList.length !== 1) {
    errors.push(`Case must have exactly 1 culprit, found ${culpritList.length}.`);
  }

  const seenSuspectIds = new Set<string>();
  const seenSuspectNames = new Set<string>();
  const seenMotives = new Set<string>();
  const seenPersonalities = new Set<string>();
  for (const s of candidate.suspects) {
    if (!s.id || seenSuspectIds.has(s.id)) {
      errors.push(`Duplicate or missing suspect id: ${s.id}`);
    }
    seenSuspectIds.add(s.id);
    const normName = s.name.trim().toLowerCase();
    if (seenSuspectNames.has(normName)) {
      errors.push(`Duplicate suspect name: ${s.name}`);
    }
    seenSuspectNames.add(normName);
    if (!s.name.trim() || !s.alibi.trim() || !s.role.trim()) {
      errors.push(`Suspect ${s.id} is missing name, role, or alibi.`);
    }
    if (!s.secret || !s.secret.trim()) {
      errors.push(`Suspect ${s.id} is missing secret.`);
    }
    if (!s.motive || s.motive.trim().length < 3) {
      errors.push(`Suspect ${s.id} is missing a clear motive.`);
    } else {
      const normMotive = s.motive
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ');
      if (seenMotives.has(normMotive)) {
        errors.push(`Duplicate suspect motive for ${s.id} ("${s.motive}") — every suspect must have a unique motive.`);
      }
      seenMotives.add(normMotive);
    }
    if (!s.personality || s.personality.trim().length < 3) {
      errors.push(`Suspect ${s.id} is missing a distinct personality.`);
    } else {
      const normPersonality = s.personality
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ');
      if (seenPersonalities.has(normPersonality)) {
        errors.push(`Duplicate suspect personality for ${s.id} ("${s.personality}") — every suspect must have a distinct personality style.`);
      }
      seenPersonalities.add(normPersonality);
    }
    if (/الشاهد رقم\s*\d+/i.test(s.name)) {
      errors.push(`Suspect ${s.id} uses disallowed generic witness name: ${s.name}`);
    }
    const publicFields = `${s.name} ${s.role} ${s.personality} ${s.alibi} ${s.motive}`;
    if (/(المتهم الرئيسي|الجاني الحقيقي|غير متورط|مرتبط مباشرة بحيلة)/.test(publicFields)) {
      errors.push(`Suspect ${s.id} public fields leak culprit status.`);
    }
  }

  if (culpritList.length === 1) {
    if (candidate.solution.culpritId !== culpritList[0].id) {
      errors.push('solution.culpritId does not match the suspect marked isCulprit.');
    }
  }

  const minRequiredClues = Math.max(5, Math.max(3, candidate.suspects.length) - 2);
  if (!Array.isArray(candidate.clues) || candidate.clues.length < minRequiredClues) {
    errors.push(`Case must contain at least ${minRequiredClues} clues.`);
  } else {
    const round1Clues = candidate.clues.filter((c) => c.round === 1);
    if (round1Clues.length === 0) {
      errors.push('Case must have at least one Round 1 clue.');
    }
    for (const clue of candidate.clues) {
      if (!clue.description.trim() || !clue.innocentExplanation.trim()) {
        errors.push(`Clue ${clue.id} is missing description or innocentExplanation.`);
      }
    }
  }

  if (!candidate.solution.howItWasDone || !candidate.solution.trickExplanation) {
    errors.push('Solution must explain how it was done and the underlying trick.');
  }

  const isLegacyOrFallback =
    candidate.category === 'real_old' ||
    candidate.generationMeta?.mode === 'offline_fallback' ||
    candidate.difficultyTag === 'clue_deducible';

  if (!isLegacyOrFallback && Array.isArray(candidate.clues) && candidate.clues.length > 0) {
    const clueIds = new Set(candidate.clues.map((c) => c.id));
    const keyClueId = candidate.keyClueId?.trim();
    const keyClue = keyClueId
      ? candidate.clues.find((c) => c.id === keyClueId)
      : undefined;
    if (!keyClueId || !keyClue) {
      errors.push('keyClueId is missing or does not match an existing clue.');
    } else if (keyClue.decisive !== true) {
      errors.push(`Key clue "${keyClueId}" must have decisive: true.`);
    }

    if (candidate.suspects.length >= 5) {
      const round1Decisive = candidate.clues.find(
        (c) => c.round === 1 && c.decisive === true,
      );
      if (round1Decisive) {
        errors.push(
          `Clue "${round1Decisive.id}" cannot be decisive: true in round 1 when suspectCount >= 5.`,
        );
      }
    }

    const hasRound1RedHerring = candidate.clues.some(
      (c) => c.round === 1 && c.isRedHerring,
    );
    if (!hasRound1RedHerring) {
      errors.push('Round 1 must include at least one red herring clue (isRedHerring: true).');
    }

    const contradictions = candidate.contradictions ?? [];
    if (contradictions.length < (candidate.difficulty?.contradictionsCount ?? 2)) {
      errors.push(
        `Expected at least ${candidate.difficulty?.contradictionsCount ?? 2} structured contradictions, got ${contradictions.length}.`,
      );
    }

    const culpritId = candidate.solution.culpritId;
    let hasCulpritContradiction = false;
    for (const c of contradictions) {
      if (typeof c === 'string') {
        errors.push('Structured contradiction object required instead of legacy string.');
        continue;
      }
      if (!isStructuredContradiction(c)) {
        errors.push(
          `Contradiction "${c.id}" is missing probeQuestionA, probeQuestionB, or refutingClueId (or probes are identical).`,
        );
      } else if (!clueIds.has(c.refutingClueId)) {
        errors.push(
          `Contradiction "${c.id}" references missing refutingClueId "${c.refutingClueId}".`,
        );
      }
      if (c.suspectId === culpritId) {
        hasCulpritContradiction = true;
      }
    }
    if (!hasCulpritContradiction) {
      errors.push('At least one contradiction must target the culprit (suspectId === solution.culpritId).');
    }
  }

  // Safety, foreign-script (CJK/Cyrillic), mixed Arabic+Latin, mid-word dots, and placeholder checks
  const fullText = [
    candidate.title,
    candidate.victim ?? '',
    candidate.settingLabel,
    candidate.incidentSummary,
    candidate.trickName,
    ...candidate.suspects.flatMap((s) => [
      s.name,
      s.role,
      s.personality,
      s.alibi,
      s.motive,
      s.secret,
      s.telltaleFlaw,
    ]),
    ...candidate.clues.flatMap((c) => [
      c.title,
      c.description,
      c.innocentExplanation,
      c.culpritConnection,
    ]),
    ...(candidate.contradictions ?? []).flatMap((c) =>
      typeof c === 'string'
        ? [c]
        : [
            c.claimA,
            c.claimB,
            c.probeQuestionA,
            c.probeQuestionB,
            c.legacyText ?? '',
            formatContradictionText(c),
          ],
    ),
    ...(candidate.discussionPrompts ?? []),
    candidate.solution.culpritName,
    ...(candidate.solution.timeline ?? []),
    candidate.solution.howItWasDone,
    candidate.solution.commonMistakes,
    candidate.solution.trickExplanation,
  ].join(' ');

  if (containsForeignScriptCharacters(fullText)) {
    errors.push(
      'Generated case contains unexpected non-Arabic/Latin script characters (CJK/Cyrillic/foreign letters).',
    );
  }

  if (containsMixedArabicLatinWord(fullText)) {
    errors.push(
      'Generated case mixes Arabic and Latin letters inside a single word (e.g. "شoukry" / "الشamy").',
    );
  }

  if (containsMidWordDot(fullText)) {
    errors.push(
      'Generated case contains stray dots inside words (e.g. "الس.وهاجي").',
    );
  }

  if (containsPlaceholderCharacterLabel(fullText)) {
    errors.push(
      'Case uses placeholder character label (e.g. "شخصية رقم 1" or "المجني عليه (شخصية...)"); every victim and character must have a realistic Egyptian name.',
    );
  }

  for (const term of DISALLOWED_SENSITIVE_TERMS) {
    if (fullText.includes(term)) {
      errors.push(`Case violates content safety policy (matched: ${term}).`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

function parseHhMmMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Validates forensic report & tests. If invalid, callers strip `forensic` instead of failing the whole case.
 */
export function validateCaseForensic(candidate: GeneratedCase): CaseValidationReport {
  const f = candidate.forensic;
  if (!f) return { valid: true, errors: [] };

  const errors: string[] = [];
  const suspectIds = new Set(candidate.suspects.map((s) => s.id));
  const clueIds = new Set(candidate.clues.map((c) => c.id));
  const culprit = candidate.suspects.find((s) => s.isCulprit);

  const publicForensicText = [
    f.baseline.examinerName,
    f.baseline.causeOfDeath,
    f.baseline.timeOfDeath.basis,
    f.baseline.limitations,
    ...f.baseline.injuries.flatMap((i) => [i.location, i.description]),
    ...f.baseline.labNotes.flatMap((l) => [l.sample, l.finding, l.limitation]),
    ...f.tests.flatMap((t) => [t.titleAr, t.descriptionAr]),
  ].join(' ');

  for (const s of candidate.suspects) {
    const tokens = s.name
      .replace(/["«»]/g, '')
      .split(/\s+/)
      .filter((tok) => tok.length >= 3);
    for (const tok of tokens) {
      if (publicForensicText.includes(tok)) {
        errors.push(`Forensic public text leaks suspect name token "${tok}".`);
        break;
      }
    }
  }
  if (culprit?.role && culprit.role.trim().length >= 4 && publicForensicText.includes(culprit.role.trim())) {
    errors.push('Forensic public text leaks culprit role.');
  }

  const minConsistent = Math.max(2, Math.ceil(candidate.suspects.length / 2));
  if (!Array.isArray(f.baseline.findingMeta) || f.baseline.findingMeta.length === 0) {
    errors.push('Forensic baseline.findingMeta is required.');
  } else {
    let hasMisleading = false;
    for (const meta of f.baseline.findingMeta) {
      if (meta.misleading) hasMisleading = true;
      const validIds = (meta.consistentSuspectIds ?? []).filter((id) => suspectIds.has(id));
      if (validIds.length < minConsistent) {
        errors.push(`Finding "${meta.findingId}" consistentSuspectIds < ${minConsistent}.`);
      }
    }
    if (!hasMisleading) {
      errors.push('Forensic baseline must include at least one misleading finding.');
    }
  }

  const fromMin = parseHhMmMinutes(f.baseline.timeOfDeath.from);
  const toMin = parseHhMmMinutes(f.baseline.timeOfDeath.to);
  const trueMin = parseHhMmMinutes(f.truth.trueTimeOfDeath);
  if (fromMin === null || toMin === null || trueMin === null) {
    errors.push('Forensic timeOfDeath / trueTimeOfDeath must use valid HH:mm format.');
  } else {
    if (fromMin >= toMin || toMin - fromMin < 90) {
      errors.push('Forensic baseline timeOfDeath window must have from < to and width >= 90 minutes.');
    }
    if (trueMin < fromMin || trueMin > toMin) {
      errors.push('Forensic trueTimeOfDeath must lie inside baseline timeOfDeath window.');
    }
  }

  const expectedTests = candidate.suspects.length >= 7 ? 5 : 4;
  if (!Array.isArray(f.tests) || f.tests.length < expectedTests) {
    errors.push(`Expected at least ${expectedTests} forensic tests.`);
  } else {
    if (!f.tests.some((t) => t.isDecoy)) {
      errors.push('Forensic tests must include at least one decoy test.');
    }
    for (const t of f.tests) {
      for (const sid of t.consistentSuspectIds ?? []) {
        if (!suspectIds.has(sid)) {
          errors.push(`Forensic test "${t.id}" references unknown suspectId "${sid}".`);
        }
      }
      for (const cid of t.supportsClueIds ?? []) {
        if (!clueIds.has(cid)) {
          errors.push(`Forensic test "${t.id}" references unknown clueId "${cid}".`);
        }
      }
    }
  }

  const allForensicText = [
    publicForensicText,
    f.truth.trueCause,
    f.truth.fitNote,
    ...f.tests.map((t) => t.resultAr),
  ].join(' ');

  if (
    containsForeignScriptCharacters(allForensicText) ||
    containsMixedArabicLatinWord(allForensicText) ||
    containsMidWordDot(allForensicText) ||
    containsPlaceholderCharacterLabel(allForensicText)
  ) {
    errors.push('Forensic text contains corrupted/foreign script or placeholder characters.');
  }
  for (const term of DISALLOWED_SENSITIVE_TERMS) {
    if (allForensicText.includes(term)) {
      errors.push(`Forensic text violates safety policy (${term}).`);
    }
  }

  return { valid: errors.length === 0, errors };
}
