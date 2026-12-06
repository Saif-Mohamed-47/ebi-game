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
  repairCorruptedTextField,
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

export interface TieredValidationReport {
  valid: boolean;
  hard: string[];
  soft: string[];
}

const FALLBACK_MOTIVES = [
  'خلاف مالي مؤجل',
  'تصفية حسابات قديمة',
  'خوف من كشف سر مهني',
  'غيرة ومنافسة خفية',
  'نزاع على شراكة أو ميراث',
  'تهديد بفضح معاملة غير قانونية',
];

const FALLBACK_PERSONALITIES = [
  'هادئ ومتحفظ في كلامه',
  'متوتر وسريع الانفعال',
  'واثق ومراوغ في الإجابات',
  'فضولي وكثير الملاحظات',
  'جاد وصارم في تعامله',
  'غامض وقليل الكلام',
];

const EGYPTIAN_FIRST_NAMES = [
  'أحمد', 'محمد', 'طارق', 'ياسر', 'كريم', 'هشام', 'شريف',
  'مروان', 'وليد', 'حسام', 'نادر', 'رامي', 'عمرو', 'خالد',
];
const EGYPTIAN_LAST_NAMES = [
  'الشهاوي', 'المنشاوي', 'السيوفي', 'الجوهري', 'الدمرداش', 'الغندور', 'البنا',
  'الحلواني', 'السعدني', 'الرفاعي', 'النجار', 'الصاوي', 'المليجي', 'الكيلاني',
];

function generateUniqueEgyptianName(seedKey: string, used: Set<string>): string {
  const base = hashSeed(seedKey);
  const total = EGYPTIAN_FIRST_NAMES.length * EGYPTIAN_LAST_NAMES.length;
  for (let offset = 0; offset < total; offset += 1) {
    const idx = (base + offset) % total;
    const first = EGYPTIAN_FIRST_NAMES[idx % EGYPTIAN_FIRST_NAMES.length]!;
    const last = EGYPTIAN_LAST_NAMES[Math.floor(idx / EGYPTIAN_FIRST_NAMES.length)]!;
    const candidate = `${first} ${last}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  return `عادل ${EGYPTIAN_LAST_NAMES[base % EGYPTIAN_LAST_NAMES.length]!}`;
}

export interface CaseTextRepairResult {
  repairedCase: GeneratedCase;
  repairedFields: string[];
  unrecoverableFields: string[];
}

/**
 * Walks every player-visible and solution text field of `candidate`, applying
 * `repairCorruptedTextField` (abbreviation spacing, stray CJK/Latin stripping,
 * mid-word dot cleanup). Replaces heavily-corrupted suspect names with unique
 * combinatorially-generated Egyptian names.
 */
export function repairCorruptedCaseText(
  candidate: GeneratedCase,
): CaseTextRepairResult {
  const repairedFields: string[] = [];
  const unrecoverableFields: string[] = [];
  const usedNames = new Set(
    candidate.suspects.map((s) => s.name?.trim()).filter(Boolean),
  );

  const fixField = (field: string, value: string | undefined): string => {
    if (!value) return value ?? '';
    const r = repairCorruptedTextField(value);
    if (r.repaired) repairedFields.push(field);
    if (r.unrecoverable) unrecoverableFields.push(field);
    return r.text;
  };

  const suspects = candidate.suspects.map((s, i) => {
    const nameRes = repairCorruptedTextField(s.name ?? '');
    let nextName = nameRes.text;
    if (nameRes.unrecoverable || nameRes.needsNameFallback || !nextName) {
      nextName = generateUniqueEgyptianName(`${candidate.seed}:${s.id}:${i}`, usedNames);
      repairedFields.push(`suspects[${i}].name`);
    } else if (nameRes.repaired) {
      repairedFields.push(`suspects[${i}].name`);
    }
    return {
      ...s,
      name: nextName,
      role: fixField(`suspects[${i}].role`, s.role),
      personality: fixField(`suspects[${i}].personality`, s.personality),
      alibi: fixField(`suspects[${i}].alibi`, s.alibi),
      motive: fixField(`suspects[${i}].motive`, s.motive),
      secret: fixField(`suspects[${i}].secret`, s.secret),
      telltaleFlaw: fixField(`suspects[${i}].telltaleFlaw`, s.telltaleFlaw),
    };
  });

  const clues = candidate.clues.map((c, i) => ({
    ...c,
    title: fixField(`clues[${i}].title`, c.title),
    description: fixField(`clues[${i}].description`, c.description),
    innocentExplanation: fixField(
      `clues[${i}].innocentExplanation`,
      c.innocentExplanation,
    ),
    culpritConnection: fixField(
      `clues[${i}].culpritConnection`,
      c.culpritConnection,
    ),
  }));

  const contradictions = (candidate.contradictions ?? []).map((c, i) =>
    typeof c === 'string'
      ? fixField(`contradictions[${i}]`, c)
      : {
          ...c,
          claimA: fixField(`contradictions[${i}].claimA`, c.claimA),
          claimB: fixField(`contradictions[${i}].claimB`, c.claimB),
          probeQuestionA: fixField(
            `contradictions[${i}].probeQuestionA`,
            c.probeQuestionA,
          ),
          probeQuestionB: fixField(
            `contradictions[${i}].probeQuestionB`,
            c.probeQuestionB,
          ),
          ...(c.legacyText
            ? { legacyText: fixField(`contradictions[${i}].legacyText`, c.legacyText) }
            : {}),
        },
  ) as GeneratedCase['contradictions'];

  const culprit = suspects.find((s) => s.id === candidate.solution.culpritId);
  const repairedCase: GeneratedCase = {
    ...candidate,
    title: fixField('title', candidate.title),
    ...(candidate.victim !== undefined
      ? { victim: fixField('victim', candidate.victim) }
      : {}),
    settingLabel: fixField('settingLabel', candidate.settingLabel),
    incidentSummary: fixField('incidentSummary', candidate.incidentSummary),
    trickName: fixField('trickName', candidate.trickName),
    suspects,
    clues,
    contradictions,
    discussionPrompts: (candidate.discussionPrompts ?? []).map((p, i) =>
      fixField(`discussionPrompts[${i}]`, p),
    ),
    solution: {
      ...candidate.solution,
      culpritName:
        culprit?.name || fixField('solution.culpritName', candidate.solution.culpritName),
      timeline: (candidate.solution.timeline ?? []).map((t, i) =>
        fixField(`solution.timeline[${i}]`, t),
      ),
      howItWasDone: fixField('solution.howItWasDone', candidate.solution.howItWasDone),
      commonMistakes: fixField(
        'solution.commonMistakes',
        candidate.solution.commonMistakes,
      ),
      trickExplanation: fixField(
        'solution.trickExplanation',
        candidate.solution.trickExplanation,
      ),
    },
  };

  return { repairedCase, repairedFields, unrecoverableFields };
}

export interface StructuredFieldError {
  field: string;
  value: string;
  rule: string;
}

export function collectStructuredFieldErrors(
  candidate: GeneratedCase,
  expectedSuspectCount: number,
): StructuredFieldError[] {
  const errors: StructuredFieldError[] = [];
  const push = (field: string, value: string, rule: string) => {
    if (errors.length < 5) {
      errors.push({ field, value: value.slice(0, 60), rule });
    }
  };
  if (candidate.suspects.length !== expectedSuspectCount) {
    push(
      'suspects',
      String(candidate.suspects.length),
      `لازم عدد المشتبهين يكون ${expectedSuspectCount} بالظبط`,
    );
  }
  const seenNames = new Set<string>();
  candidate.suspects.forEach((s, i) => {
    if (!s.name?.trim()) {
      push(`suspects[${i}].name`, s.name ?? '', 'اسم المشتبه فاضي');
    } else if (seenNames.has(s.name.trim())) {
      push(`suspects[${i}].name`, s.name, 'اسم مكرر — اخترع اسم مصري مختلف');
    }
    seenNames.add(s.name?.trim() ?? '');
    if (containsMixedArabicLatinWord(s.name ?? '')) {
      push(`suspects[${i}].name`, s.name, 'ممنوع خلط عربي/لاتيني في الاسم');
    }
    if (containsMidWordDot(s.name ?? '')) {
      push(`suspects[${i}].name`, s.name, 'ممنوع نقط جوه الكلمة');
    }
  });
  return errors;
}

/**
 * Pads a case missing exactly 1 suspect with a unique innocent decoy suspect.
 * Never alters culprit, clues, contradictions, or solution. Returns null if delta !== 1.
 */
export function padMissingSuspect(
  candidate: GeneratedCase,
  targetSuspectCount: number,
): GeneratedCase | null {
  if (candidate.suspects.length !== targetSuspectCount - 1) {
    return null;
  }
  const usedIds = new Set(candidate.suspects.map((s) => s.id));
  let idx = targetSuspectCount;
  let nextId = `s${idx}`;
  while (usedIds.has(nextId)) {
    idx += 1;
    nextId = `s${idx}`;
  }
  const usedNames = new Set(
    candidate.suspects.map((s) => s.name?.trim()).filter(Boolean),
  );
  const name = generateUniqueEgyptianName(
    `${candidate.seed}:pad:${nextId}`,
    usedNames,
  );
  const usedMotives = new Set(candidate.suspects.map((s) => s.motive?.trim()));
  const usedPers = new Set(candidate.suspects.map((s) => s.personality?.trim()));
  const motive =
    FALLBACK_MOTIVES.find((m) => !usedMotives.has(m)) ??
    `حساسية قديمة في العمل (${nextId})`;
  const personality =
    FALLBACK_PERSONALITIES.find((p) => !usedPers.has(p)) ??
    `متحفظ وملاحظ للتفاصيل (${nextId})`;
  const baseAvatar = candidate.suspects[0]?.avatar ?? randomizeAvatar();

  const decoySuspect = {
    id: nextId,
    name,
    role: 'شاهد حاضر في المكان وقت الواقعة',
    personality,
    alibi: 'كان في الممر الجانبي يراجع جدول التسليمات وقت الحادث.',
    motive,
    secret: 'تأخر عن موعده وحاول إخفاء ذلك حتى لا يُشتبه به.',
    isCulprit: false,
    telltaleFlaw: 'توتر بسيط عند سؤاله عن توقيت وصوله.',
    avatar: { ...baseAvatar },
  };

  return {
    ...candidate,
    suspectCount: targetSuspectCount,
    suspects: [...candidate.suspects, decoySuspect],
  };
}

/**
 * Repairs minor structural omissions in an AI-generated case candidate
 * (corrupted mixed/foreign text, duplicate/missing motives & personalities,
 * missing red-herring/decisive flags, missing keyClueId, or missing culprit
 * contradiction) before validation.
 */
export function repairAiCandidate(candidate: GeneratedCase): GeneratedCase {
  const { repairedCase } = repairCorruptedCaseText(candidate);
  candidate = repairedCase;
  const seenMotives = new Set<string>();
  const seenPersonalities = new Set<string>();

  const suspects = candidate.suspects.map((s, idx) => {
    let motive = s.motive?.trim() || '';
    const normMotive = motive
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ');
    if (motive.length < 3 || seenMotives.has(normMotive)) {
      const suffix = FALLBACK_MOTIVES[idx % FALLBACK_MOTIVES.length]!;
      motive = motive.length >= 3 ? `${motive} (${suffix})` : suffix;
    }
    seenMotives.add(
      motive
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' '),
    );

    let personality = s.personality?.trim() || '';
    const normPers = personality
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ');
    if (personality.length < 3 || seenPersonalities.has(normPers)) {
      const suffix = FALLBACK_PERSONALITIES[idx % FALLBACK_PERSONALITIES.length]!;
      personality =
        personality.length >= 3 ? `${personality} (${suffix})` : suffix;
    }
    seenPersonalities.add(
      personality
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' '),
    );

    return {
      ...s,
      motive,
      personality,
    };
  });

  let clues = candidate.clues.map((c) => ({ ...c }));
  const isLegacyOrFallback =
    candidate.category === 'real_old' ||
    candidate.generationMeta?.mode === 'offline_fallback';

  let keyClueId = candidate.keyClueId?.trim();

  if (!isLegacyOrFallback && clues.length > 0) {
    // If suspectCount >= 5, round 1 clues cannot be decisive: true
    if (suspects.length >= 5) {
      clues = clues.map((c) =>
        c.round === 1 && c.decisive === true ? { ...c, decisive: false } : c,
      );
    }

    // Ensure at least one round 1 red herring
    const hasR1RedHerring = clues.some((c) => c.round === 1 && c.isRedHerring);
    if (!hasR1RedHerring) {
      const r1Candidate =
        clues.find((c) => c.round === 1 && c.decisive !== true) ??
        clues.find((c) => c.round === 1);
      if (r1Candidate) {
        r1Candidate.isRedHerring = true;
        r1Candidate.decisive = false;
      }
    }

    // Ensure valid keyClueId + decisive: true
    let keyClue = keyClueId ? clues.find((c) => c.id === keyClueId) : undefined;
    if (!keyClue || (suspects.length >= 5 && keyClue.round === 1)) {
      keyClue =
        clues.find(
          (c) =>
            c.decisive === true &&
            !(suspects.length >= 5 && c.round === 1),
        ) ??
        [...clues]
          .reverse()
          .find(
            (c) =>
              !c.isRedHerring &&
              !(suspects.length >= 5 && c.round === 1),
          ) ??
        clues[clues.length - 1];
    }
    if (keyClue) {
      keyClue.decisive = true;
      keyClue.isRedHerring = false;
      keyClueId = keyClue.id;
    }
  }

  const clueIds = new Set(clues.map((c) => c.id));
  const culprit =
    suspects.find((s) => s.id === candidate.solution.culpritId) ??
    suspects.find((s) => s.isCulprit);
  const rawContradictions = Array.isArray(candidate.contradictions)
    ? candidate.contradictions
    : [];
  const repairedContradictions = rawContradictions.filter(
    (c) =>
      typeof c !== 'string' &&
      isStructuredContradiction(c) &&
      clueIds.has(c.refutingClueId),
  );

  if (
    !isLegacyOrFallback &&
    culprit &&
    keyClueId &&
    clueIds.has(keyClueId) &&
    !repairedContradictions.some(
      (c) => typeof c !== 'string' && c.suspectId === culprit.id,
    )
  ) {
    repairedContradictions.unshift({
      id: `repaired-con-${culprit.id}`,
      suspectId: culprit.id,
      claimKey: 'time',
      claimA: culprit.alibi || 'كنت بعيداً عن موقع الحادث تماماً.',
      claimB: culprit.telltaleFlaw || 'التفاصيل الزمنية لا تتفق مع حجة الغياب.',
      probeQuestionA: 'كنت فين بالضبط وقت وقوع الحادث ومين يأكد كلامك؟',
      probeQuestionB: 'ازاي تفسر تعارض مكانك مع الدليل اللي ظهر في مسرح الحادث؟',
      refutingClueId: keyClueId,
    });
  }

  return {
    ...candidate,
    suspects,
    clues,
    ...(keyClueId ? { keyClueId } : {}),
    contradictions:
      repairedContradictions as unknown as GeneratedCase['contradictions'],
  };
}

/**
 * Tiered validator separating hard safety/playability requirements from soft
 * structural targets that can be relaxed on retry attempts.
 */
export function validateGeneratedCaseStructureTiered(
  candidate: GeneratedCase,
  expectedSuspectCount?: number,
): TieredValidationReport {
  const hard: string[] = [];
  const soft: string[] = [];

  if (!candidate.title || candidate.title.trim().length < 4) {
    hard.push('Case title is missing or too short.');
  }
  if (
    candidate.category !== 'real_old' &&
    (!candidate.victim || candidate.victim.trim().length < 3)
  ) {
    hard.push('Case victim full name (victim field) is required.');
  }
  if (!candidate.incidentSummary || candidate.incidentSummary.trim().length < 20) {
    hard.push('Incident summary is missing or too short.');
  }
  if (!Array.isArray(candidate.suspects) || candidate.suspects.length < 3) {
    hard.push('Case must include at least 3 suspects.');
  }
  if (
    expectedSuspectCount !== undefined &&
    candidate.suspects.length !== expectedSuspectCount
  ) {
    hard.push(
      `Expected ${expectedSuspectCount} suspects, got ${candidate.suspects.length}.`,
    );
  }

  const culpritList = candidate.suspects.filter((s) => s.isCulprit);
  if (culpritList.length !== 1) {
    hard.push(`Case must have exactly 1 culprit, found ${culpritList.length}.`);
  }

  const seenSuspectIds = new Set<string>();
  const seenSuspectNames = new Set<string>();
  const seenMotives = new Set<string>();
  const seenPersonalities = new Set<string>();
  for (const s of candidate.suspects) {
    if (!s.id || seenSuspectIds.has(s.id)) {
      hard.push(`Duplicate or missing suspect id: ${s.id}`);
    }
    seenSuspectIds.add(s.id);
    const normName = s.name.trim().toLowerCase();
    if (seenSuspectNames.has(normName)) {
      hard.push(`Duplicate suspect name: ${s.name}`);
    }
    seenSuspectNames.add(normName);
    if (!s.name.trim() || !s.alibi.trim() || !s.role.trim()) {
      hard.push(`Suspect ${s.id} is missing name, role, or alibi.`);
    }
    if (!s.secret || !s.secret.trim()) {
      hard.push(`Suspect ${s.id} is missing secret.`);
    }
    if (!s.motive || s.motive.trim().length < 3) {
      soft.push(`Suspect ${s.id} is missing a clear motive.`);
    } else {
      const normMotive = s.motive
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ');
      if (seenMotives.has(normMotive)) {
        soft.push(`Duplicate suspect motive for ${s.id} ("${s.motive}") — every suspect must have a unique motive.`);
      }
      seenMotives.add(normMotive);
    }
    if (!s.personality || s.personality.trim().length < 3) {
      soft.push(`Suspect ${s.id} is missing a distinct personality.`);
    } else {
      const normPersonality = s.personality
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ');
      if (seenPersonalities.has(normPersonality)) {
        soft.push(`Duplicate suspect personality for ${s.id} ("${s.personality}") — every suspect must have a distinct personality style.`);
      }
      seenPersonalities.add(normPersonality);
    }
    if (/الشاهد رقم\s*\d+/i.test(s.name)) {
      hard.push(`Suspect ${s.id} uses disallowed generic witness name: ${s.name}`);
    }
    const publicFields = `${s.name} ${s.role} ${s.personality} ${s.alibi} ${s.motive}`;
    if (/(المتهم الرئيسي|الجاني الحقيقي|غير متورط|مرتبط مباشرة بحيلة)/.test(publicFields)) {
      hard.push(`Suspect ${s.id} public fields leak culprit status.`);
    }
  }

  if (culpritList.length === 1) {
    if (candidate.solution.culpritId !== culpritList[0].id) {
      hard.push('solution.culpritId does not match the suspect marked isCulprit.');
    }
  }

  const minRequiredClues = Math.max(5, Math.max(3, candidate.suspects.length) - 2);
  if (!Array.isArray(candidate.clues) || candidate.clues.length < minRequiredClues) {
    hard.push(`Case must contain at least ${minRequiredClues} clues.`);
  } else {
    const round1Clues = candidate.clues.filter((c) => c.round === 1);
    if (round1Clues.length === 0) {
      hard.push('Case must have at least one Round 1 clue.');
    }
    for (const clue of candidate.clues) {
      if (!clue.description.trim() || !clue.innocentExplanation.trim()) {
        hard.push(`Clue ${clue.id} is missing description or innocentExplanation.`);
      }
    }
  }

  if (!candidate.solution.howItWasDone || !candidate.solution.trickExplanation) {
    hard.push('Solution must explain how it was done and the underlying trick.');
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
      soft.push('keyClueId is missing or does not match an existing clue.');
    } else if (keyClue.decisive !== true) {
      soft.push(`Key clue "${keyClueId}" must have decisive: true.`);
    }

    if (candidate.suspects.length >= 5) {
      const round1Decisive = candidate.clues.find(
        (c) => c.round === 1 && c.decisive === true,
      );
      if (round1Decisive) {
        soft.push(
          `Clue "${round1Decisive.id}" cannot be decisive: true in round 1 when suspectCount >= 5.`,
        );
      }
    }

    const hasRound1RedHerring = candidate.clues.some(
      (c) => c.round === 1 && c.isRedHerring,
    );
    if (!hasRound1RedHerring) {
      soft.push('Round 1 must include at least one red herring clue (isRedHerring: true).');
    }

    const contradictions = candidate.contradictions ?? [];
    if (contradictions.length < (candidate.difficulty?.contradictionsCount ?? 2)) {
      soft.push(
        `Expected at least ${candidate.difficulty?.contradictionsCount ?? 2} structured contradictions, got ${contradictions.length}.`,
      );
    }

    const culpritId = candidate.solution.culpritId;
    let hasCulpritContradiction = false;
    for (const c of contradictions) {
      if (typeof c === 'string') {
        soft.push('Structured contradiction object required instead of legacy string.');
        continue;
      }
      if (!isStructuredContradiction(c)) {
        soft.push(
          `Contradiction "${c.id}" is missing probeQuestionA, probeQuestionB, or refutingClueId (or probes are identical).`,
        );
      } else if (!clueIds.has(c.refutingClueId)) {
        soft.push(
          `Contradiction "${c.id}" references missing refutingClueId "${c.refutingClueId}".`,
        );
      }
      if (c.suspectId === culpritId) {
        hasCulpritContradiction = true;
      }
    }
    if (!hasCulpritContradiction) {
      soft.push('At least one contradiction must target the culprit (suspectId === solution.culpritId).');
    }
  }

  // Safety, foreign-script (CJK/Cyrillic), mixed Arabic+Latin, mid-word dots, and placeholder checks
  const textRepair = repairCorruptedCaseText(candidate);
  if (textRepair.repairedFields.length > 0) {
    soft.push(`repaired_corrupted_text:${textRepair.repairedFields.slice(0, 3).join(',')}`);
  }
  const checkedCandidate = textRepair.repairedCase;

  const fullText = [
    checkedCandidate.title,
    checkedCandidate.victim ?? '',
    checkedCandidate.settingLabel,
    checkedCandidate.incidentSummary,
    checkedCandidate.trickName,
    ...checkedCandidate.suspects.flatMap((s) => [
      s.name,
      s.role,
      s.personality,
      s.alibi,
      s.motive,
      s.secret,
      s.telltaleFlaw,
    ]),
    ...checkedCandidate.clues.flatMap((c) => [
      c.title,
      c.description,
      c.innocentExplanation,
      c.culpritConnection,
    ]),
    ...(checkedCandidate.contradictions ?? []).flatMap((c) =>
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
    ...(checkedCandidate.discussionPrompts ?? []),
    checkedCandidate.solution.culpritName,
    ...(checkedCandidate.solution.timeline ?? []),
    checkedCandidate.solution.howItWasDone,
    checkedCandidate.solution.commonMistakes,
    checkedCandidate.solution.trickExplanation,
  ].join(' ');

  if (textRepair.unrecoverableFields.length > 0 || containsForeignScriptCharacters(fullText)) {
    hard.push(
      'Generated case contains unexpected non-Arabic/Latin script characters (CJK/Cyrillic/foreign letters).',
    );
  }

  if (containsMixedArabicLatinWord(fullText)) {
    hard.push(
      'Generated case mixes Arabic and Latin letters inside a single word (e.g. "شoukry" / "الشamy").',
    );
  }

  if (containsMidWordDot(fullText)) {
    hard.push(
      'Generated case contains stray dots inside words (e.g. "الس.وهاجي").',
    );
  }

  if (containsPlaceholderCharacterLabel(fullText)) {
    hard.push(
      'Case uses placeholder character label (e.g. "شخصية رقم 1" or "المجني عليه (شخصية...)"); every victim and character must have a realistic Egyptian name.',
    );
  }

  for (const term of DISALLOWED_SENSITIVE_TERMS) {
    if (fullText.includes(term)) {
      hard.push(`Case violates content safety policy (matched: ${term}).`);
    }
  }

  return {
    valid: hard.length === 0,
    hard,
    soft,
  };
}

/**
 * Validates structural consistency, culprit uniqueness, clue presence,
 * and safety rules for any generated or adapted case before showing it to players.
 */
export function validateGeneratedCaseStructure(
  candidate: GeneratedCase,
  expectedSuspectCount?: number,
): CaseValidationReport {
  const tiered = validateGeneratedCaseStructureTiered(
    candidate,
    expectedSuspectCount,
  );
  const errors = [...tiered.hard, ...tiered.soft];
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
export function validateCaseForensic(
  candidate: GeneratedCase,
  options?: { requireForensic?: boolean },
): CaseValidationReport {
  const f = candidate.forensic;
  if (!f) {
    return options?.requireForensic
      ? { valid: false, errors: ['Forensic report is required.'] }
      : { valid: true, errors: [] };
  }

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
      const validConsistent = (t.consistentSuspectIds ?? []).filter((sid) =>
        suspectIds.has(sid),
      );
      if (!t.isDecoy && validConsistent.length < 2) {
        errors.push(
          `Forensic test "${t.id}" narrows to fewer than 2 suspects (consistentSuspectIds.length=${validConsistent.length}); must include at least one innocent suspect or mark isDecoy.`,
        );
      }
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

  const testResultsText = f.tests.map((t) => t.resultAr).join(' ');
  for (const s of candidate.suspects) {
    const tokens = s.name
      .replace(/["«»]/g, '')
      .split(/\s+/)
      .filter((tok) => tok.length >= 3);
    for (const tok of tokens) {
      if (testResultsText.includes(tok)) {
        errors.push(`Forensic test resultAr leaks suspect name token "${tok}".`);
        break;
      }
    }
  }
  if (
    culprit?.role &&
    culprit.role.trim().length >= 4 &&
    testResultsText.includes(culprit.role.trim())
  ) {
    errors.push('Forensic test resultAr leaks culprit role.');
  }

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
