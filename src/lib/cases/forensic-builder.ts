import type {
  CaseForensic,
  ForensicTest,
  GeneratedCase,
} from '@/types/cases';

function hashDjb2(input: string): number {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function pickFrom<T>(seed: string, salt: string, list: readonly T[]): T {
  const idx = hashDjb2(`${seed}|${salt}`) % list.length;
  return list[idx]!;
}

function formatHHMM(totalMinutes: number): string {
  const normalized = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
  const hh = Math.floor(normalized / 60);
  const mm = normalized % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

const EXAMINER_CANDIDATES = [
  'د. حاتم المنياوي - مصلحة الطب الشرعي',
  'د. طارق السيوفي - مصلحة الطب الشرعي',
  'د. شريف الدسوقي - مصلحة الطب الشرعي',
  'د. نبيل البنا - مصلحة الطب الشرعي',
  'د. هاني عبد الستار - مصلحة الطب الشرعي',
  'د. ماجد القاضي - مصلحة الطب الشرعي',
  'د. عمرو الشناوي - مصلحة الطب الشرعي',
] as const;

const INJURY_TEMPLATES = [
  [
    {
      id: 'inj-1',
      location: 'الجانب الأيمن من الرأس والكتف',
      description: 'كدمة حديثة متزامنة مع وقت الحادث نتيجة ارتطام سريع.',
    },
    {
      id: 'inj-2',
      location: 'الساعد الأيسر',
      description: 'خدوش دفاعية طفيفة تدل على محاولة صد مفاجئة.',
    },
  ],
  [
    {
      id: 'inj-1',
      location: 'مؤخرة الرأس والرقبة من الخلف',
      description: 'أثر ضربة حادة مفاجئة تسببت في فقدان توازن فوري.',
    },
    {
      id: 'inj-2',
      location: 'راحة اليد اليمنى والمعصم',
      description: 'سحجات احتكاك حديثة تشير إلى تشابك لحظي قبل السقوط.',
    },
  ],
  [
    {
      id: 'inj-1',
      location: 'الصدغ الأيسر وعظمة الوجنة',
      description: 'تورم وكدمة عميقة ناتجة عن جسم صلب غير حاد الحواف.',
    },
    {
      id: 'inj-2',
      location: 'أعلى الصدر والترقوة',
      description: 'آثار شد وإمساك متزامنة مع لحظة الاعتداء.',
    },
  ],
  [
    {
      id: 'inj-1',
      location: 'الكتف الأيمن وأعلى الظهر',
      description: 'كدمة مركزة تدل على دفع قوي تلاه ارتطام بحافة صلبة.',
    },
    {
      id: 'inj-2',
      location: 'الرسغ الأيسر والأصابع',
      description: 'خدوش سطحية متوافقة مع رد فعل دفاعي سريع.',
    },
  ],
] as const;

const LAB_NOTE_TEMPLATES = [
  {
    id: 'lab-1',
    sample: 'مسحة من محيط المسرح',
    finding: 'وجود آثار أتربة متفرقة غير حاسمة بمفردها لتحديد شخص بعينه.',
    limitation: 'المكان شهد حركة متعددة قبل اكتشاف الواقعة.',
  },
  {
    id: 'lab-1',
    sample: 'عينة من ألياف الملابس',
    finding: 'تطابق مبدئي مع نسيج شائع في محيط الواقعة دون بصمة وراثية قاطعة.',
    limitation: 'تداخلت عدة عينات بسبب التهوية وحركة الحاضرين.',
  },
  {
    id: 'lab-1',
    sample: 'مسحة سطحية من نقطة الحادث',
    finding: 'آثار احتكاك حديثة لا تكفي منفردة لجزم هوية الفاعل.',
    limitation: 'السطح تعرّض للمس متكرر قبل اكتشاف الواقعة.',
  },
] as const;

const LIMITATION_TEMPLATES = [
  'التقرير المبدئي لا يحسم الهوية بمفرده ويتطلب فحوصات تكميلية ومواجهة المشتبه فيهم.',
  'المعطيات الأولية تحدد الإطار الزمني وطبيعة الإصابة فقط، وتحتاج ربطاً بأقوال الحاضرين.',
  'النتائج المبدئية أولية ولا تغني عن مطابقة خط سير المشتبه فيهم والفحوصات التكميلية.',
] as const;

function buildSafeExaminerName(
  suspectNames: string[],
  seed: string,
  culpritRole?: string,
): string {
  const forbidden = new Set<string>();
  for (const name of suspectNames) {
    for (const tok of name.replace(/["«»]/g, '').split(/\s+/)) {
      if (tok.length >= 3) forbidden.add(tok);
    }
  }
  if (culpritRole && culpritRole.trim().length >= 4) {
    forbidden.add(culpritRole.trim());
  }
  const startIdx = hashDjb2(`${seed}|examiner`) % EXAMINER_CANDIDATES.length;
  for (let offset = 0; offset < EXAMINER_CANDIDATES.length; offset += 1) {
    const candidate =
      EXAMINER_CANDIDATES[(startIdx + offset) % EXAMINER_CANDIDATES.length]!;
    let clean = true;
    for (const tok of forbidden) {
      if (candidate.includes(tok)) {
        clean = false;
        break;
      }
    }
    if (clean) return candidate;
  }
  return 'مصلحة الطب الشرعي';
}

/**
 * Deterministic, spoiler-safe forensic report builder for offline/fallback/historical
 * cases or AI cases whose generated forensic block failed validation.
 * Always satisfies `validateCaseForensic` without leaking suspect names/roles in public fields.
 */
export function buildOfflineForensic(
  caseData: Pick<
    GeneratedCase,
    'suspects' | 'clues' | 'victim' | 'title' | 'solution'
  > & { seed?: string },
): CaseForensic {
  const seed =
    caseData.seed ||
    `${caseData.title}|${caseData.victim ?? ''}|${caseData.clues.length}`;
  const suspects = caseData.suspects;
  const culprit =
    suspects.find((s) => s.isCulprit || s.id === caseData.solution?.culpritId) ??
    suspects[0];
  const innocents = suspects.filter((s) => s.id !== culprit?.id);
  const minConsistent = Math.max(2, Math.ceil(suspects.length / 2));

  const culpritId = culprit?.id ?? 's1';
  const clueIds = caseData.clues.map((c) => c.id);

  const f1Ids = [
    culpritId,
    ...innocents.slice(0, Math.max(0, minConsistent - 1)).map((s) => s.id),
  ];
  const f2Ids =
    innocents.length >= minConsistent
      ? innocents.slice(0, minConsistent).map((s) => s.id)
      : suspects.slice(0, minConsistent).map((s) => s.id);

  const examinerName = buildSafeExaminerName(
    suspects.map((s) => s.name),
    seed,
    culprit?.role,
  );

  const startOffset = Math.floor((hashDjb2(`${seed}|tod`) % 150) / 5) * 5;
  const startMinutes = 19 * 60 + startOffset;
  const width = pickFrom(seed, 'width', [95, 110, 125, 140] as const);
  const todFrom = formatHHMM(startMinutes);
  const todTo = formatHHMM(startMinutes + width);
  const midpoint = Math.floor(width / 2);
  const jitterStep = (hashDjb2(`${seed}|trueTod`) % 5) - 2; // -2..+2 => -10..+10 min
  const trueOffset = Math.max(
    15,
    Math.min(width - 15, Math.round((midpoint + jitterStep * 5) / 5) * 5),
  );
  const trueTimeOfDeath = formatHHMM(startMinutes + trueOffset);
  const injurySet = pickFrom(seed, 'injuries', INJURY_TEMPLATES);
  const labNote = pickFrom(seed, 'labNote', LAB_NOTE_TEMPLATES);
  const limitations = pickFrom(seed, 'limitations', LIMITATION_TEMPLATES);

  const tests: ForensicTest[] = [
    {
      id: 'forensic-test-1',
      kind: 'deep_autopsy',
      titleAr: 'تشريح تفصيلي لزوايا الإصابة',
      descriptionAr:
        'فحص دقيق لزاوية الضربة وقوة التأثير لتحديد موضع الجاني النسبي أثناء الحادث.',
      questionCost: 2,
      resultAr:
        'أظهر التشريح الدقيق أن الإصابة وقعت في مواجهة مباشرة وأن الجاني استخدم يده المهيمنة بسرعة عالية، وهو ما يتسق مع رواية أحد المشتبه فيهم الذي تواجد عند نقطة الحادث.',
      consistentSuspectIds: [
        culpritId,
        ...innocents.slice(0, 1).map((s) => s.id),
      ],
      ...(clueIds[0] ? { supportsClueIds: [clueIds[0]] } : {}),
      isDecoy: false,
    },
    {
      id: 'forensic-test-2',
      kind: 'toxicology',
      titleAr: 'تحليل السموم والعينات الكيميائية',
      descriptionAr:
        'فحص شامل للدم والأنسجة للتحقق من وجود مواد مهدئة أو منومة قبل الحادث.',
      questionCost: 2,
      resultAr:
        'نتائج السموم سلبية تماماً ولم يُعثر على أي أثر لمواد مخدرة أو منومة؛ مما يستبعد فرضية التسميم المسبق.',
      consistentSuspectIds: innocents.slice(0, 2).map((s) => s.id),
      isDecoy: true,
    },
    {
      id: 'forensic-test-3',
      kind: 'trace_evidence',
      titleAr: 'فحص الآثار الدقيقة والألياف',
      descriptionAr:
        'مطابقة الألياف وبقايا الغبار المجهري العالقة في مسرح الحادث تحت المجهر.',
      questionCost: 2,
      resultAr:
        'كشف الفحص المجهري عن ألياف دقيقة وبصمة احتكاك حديثة في نقطة الاقتراب المباشر تتطابق زمنياً ومكانياً مع حركة بعض المشتبه فيهم في نافذة الوفاة.',
      consistentSuspectIds: [
        culpritId,
        ...innocents.slice(0, 1).map((s) => s.id),
      ],
      ...(clueIds[1] ? { supportsClueIds: [clueIds[1]] } : {}),
      isDecoy: false,
    },
    {
      id: 'forensic-test-4',
      kind: 'tod_refine',
      titleAr: 'تضييق النافذة الزمنية للوفاة',
      descriptionAr:
        'قياس مؤشرات ما بعد الوفاة بدقة لتقليص هامش التوقيت المبدئي.',
      questionCost: 2,
      resultAr:
        `تم تضييق وقت الحادث الحقيقي إلى حوالي ${trueTimeOfDeath} (±10 دقائق)، مما يسقط حجج الغياب المعتمدة على توقيت أبكر أو متأخر.`,
      consistentSuspectIds: [
        culpritId,
        ...innocents.slice(1, 2).map((s) => s.id),
      ],
      isDecoy: false,
    },
  ];

  if (suspects.length >= 7) {
    tests.push({
      id: 'forensic-test-5',
      kind: 'tool_match',
      titleAr: 'مطابقة أثر الأداة المستخدمة',
      descriptionAr:
        'مقارنة علامات الأداة أو السطح الصلب مع الأدوات المتاحة في محيط الواقعة.',
      questionCost: 2,
      resultAr:
        'أثبتت مطابقة العلامات استخدام أداة صلبة ذات حافة مميزة يمكن الوصول إليها من نطاق حركة محدود كان متاحاً لأكثر من شخص في محيط الواقعة.',
      consistentSuspectIds: [
        culpritId,
        ...(innocents.slice(2, 3).length > 0
          ? innocents.slice(2, 3)
          : innocents.slice(0, 1)
        ).map((s) => s.id),
      ],
      ...(clueIds[2] ? { supportsClueIds: [clueIds[2]] } : {}),
      isDecoy: false,
    });
  }

  return {
    baseline: {
      examinerName,
      causeOfDeath:
        'توقف مفاجئ في الوظائف الحيوية نتيجة صدمة حادة وإجهاد بدني مفاجئ أثناء الواقعة.',
      timeOfDeath: {
        from: todFrom,
        to: todTo,
        confidence: 'medium',
        basis: 'تقدير أولي مبني على درجة حرارة الجسم وتيبس العضلات المبدئي.',
      },
      injuries: injurySet.map((inj) => ({ ...inj })),
      labNotes: [{ ...labNote }],
      limitations,
      findingMeta: [
        {
          findingId: 'inj-1',
          consistentSuspectIds: f1Ids,
          misleading: false,
        },
        {
          findingId: 'lab-1',
          consistentSuspectIds: f2Ids,
          misleading: true,
        },
      ],
    },
    tests,
    truth: {
      trueCause:
        'اعتداء مباشر سريع أدى إلى الوفاة الفورية عند نقطة الاحتكاك الرئيسية.',
      trueTimeOfDeath,
      fitNote: 'تتطابق الفحوصات مع الثغرة الزمنية في رواية الجاني.',
    },
  };
}
