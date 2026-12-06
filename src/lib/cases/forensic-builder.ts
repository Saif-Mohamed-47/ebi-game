import type {
  CaseForensic,
  ForensicTest,
  GeneratedCase,
} from '@/types/cases';

function mix32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function pickIndex(key: string, salt: string, length: number): number {
  return mix32(`${key}|${salt}`) % length;
}

function pickFrom<T>(seed: string, salt: string, list: readonly T[]): T {
  return list[pickIndex(seed, salt, list.length)]!;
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

const INJURY_LOCATIONS = [
  'الجانب الأيمن من الرأس والكتف',
  'مؤخرة الرأس وأعلى الرقبة',
  'الصدغ الأيسر وعظمة الوجنة',
  'الكتف الأيمن وأعلى الظهر',
  'الساعد الأيسر قرب المرفق',
  'راحة اليد اليمنى والمعصم',
  'أعلى الصدر وعظمة الترقوة',
  'الرسغ الأيسر والأصابع',
  'أسفل الضلوع من الجهة اليسرى',
  'عظمة القص ومنتصف الصدر',
  'الركبة اليمنى وأعلى الساق',
  'الذراع الأيمن من الخارج',
] as const;

const INJURY_MECHANISMS = [
  'نتيجة ارتطام سريع بجسم صلب',
  'بسبب ضربة مباشرة بزاوية مائلة',
  'إثر تشابك لحظي قبل السقوط',
  'متزامنة مع محاولة صد مفاجئة',
  'نتيجة دفع قوي نحو حافة صلبة',
  'بفعل ضغط موضعي شديد ومفاجئ',
  'إثر احتكاك حاد بسطح خشن',
  'نتيجة سقوط غير متوازن أثناء المواجهة',
] as const;

const INJURY_DESCRIPTIONS = [
  'كدمة حديثة متورمة',
  'أثر صدمة حادة مركّزة',
  'سحجات سطحية متفرقة',
  'خدوش دفاعية واضحة',
  'تجمّع دموي موضعي حديث',
  'تورّم عميق محدود النطاق',
  'علامات شد وإمساك متقاربة',
  'جرح سطحي متوافق مع لحظة الحادث',
] as const;

const CAUSE_TRIGGERS = [
  'صدمة حادة مفاجئة',
  'اعتداء جسدي مباشر',
  'ارتطام عنيف مفاجئ',
  'ضغط موضعي شديد',
  'ضربة قاضية سريعة',
  'تداخل ميكانيكي حاد',
  'انقطاع مفاجئ للتروية',
  'صدمة وعائية حادة',
] as const;

const CAUSE_PATHWAYS = [
  'أدت إلى توقف الوظائف الحيوية',
  'سبّبت هبوطاً حاداً في الدورة الدموية',
  'أحدثت اختلالاً عصبياً وتنفسياً سريعاً',
  'أفضت إلى نزيف داخلي متسارع',
  'نتج عنها فشل تنفسي حاد',
  'تلاها توقف قلبي مفاجئ',
  'أوقفت عمل المراكز الحيوية العليا',
] as const;

const CAUSE_TIMINGS = [
  'خلال دقائق من لحظة المواجهة.',
  'بصورة متزامنة مع وقت الحادث.',
  'دون إتاحة فرصة للإنقاذ أو الاستغاثة.',
  'مباشرةً عند موضع الواقعة.',
  'أثناء الاشتباك اللحظي في مسرح الواقعة.',
  'بعد فقدان التوازن والسقوط الفوري.',
  'في غضون ثوانٍ معدودة من الاعتداء.',
] as const;

const LAB_SAMPLES = [
  'مسحة من محيط المسرح',
  'عينة من ألياف الملابس',
  'مسحة سطحية من نقطة الحادث',
  'بقايا غبار مجهري عند المدخل',
  'مسحة من مقبض الباب الداخلي',
  'عينة نسيجية من حافة الطاولة',
  'آثار احتكاك من الأرضية المجاورة',
] as const;

const LAB_FINDINGS = [
  'وجود آثار أتربة متفرقة غير حاسمة بمفردها لتحديد شخص بعينه.',
  'تطابق مبدئي مع نسيج شائع في محيط الواقعة دون بصمة قاطعة.',
  'آثار احتكاك حديثة لا تكفي منفردة لجزم هوية الفاعل.',
  'رصد جسيمات دقيقة متناثرة مرتبطة بحركة متكررة في الممر.',
  'علامات تلامس حديثة لا تميّز بين أكثر من شخص تواجد بالمكان.',
  'بقايا خيوط داكنة متداخلة دون دلالة وراثية منفردة.',
  'آثار رطوبة وجفاف جزئي متوافقة مع توقيت الواقعة تقريباً.',
  'عوالق سطحية متشابهة مع الخامات المنتشرة داخل الغرفة.',
] as const;

const LAB_LIMITATIONS = [
  'المكان شهد حركة متعددة قبل اكتشاف الواقعة.',
  'تداخلت عدة عينات بسبب التهوية وحركة الحاضرين.',
  'السطح تعرّض للمس متكرر قبل اكتشاف الواقعة.',
  'العينة تأثرت بتغيّر الحرارة داخل الغرفة.',
  'تعدد الملامسات اليومية يقلل من حسم النسبة الفردية.',
  'الظروف المحيطة أضعفت وضوح البصمة الموضعية.',
  'المساحة المشتركة سمحت بانتقال آثار غير مرتبطة بالحادث.',
] as const;

const LIMIT_PART_A = [
  'التقرير المبدئي لا يحسم الهوية بمفرده',
  'المعطيات الأولية تحدد الإطار الزمني فقط',
  'النتائج المبدئية أولية بطبيعتها',
  'الفحص الأولي يوضح آلية الإصابة دون جزم الفاعل',
  'البيانات الأولية تستبعد بعض الفرضيات فحسب',
  'التقدير الزمني والوصفي استنتاج أولي',
  'الفحوصات الظاهرية ترسم نطاقاً عاماً للواقعة',
  'المعاينة المبدئية تقيس الأثر المباشر فقط',
  'التحليل المبدئي يكشف تسلسل الإصابة لا اسم مرتكبها',
  'القراءة الأولية تضع حدوداً زمنية مبدئية',
  'المؤشرات الحيوية المبدئية محدودة الدلالة',
  'التوصيف الظاهري لا يكفي لإسناد الاتهام منفرداً',
] as const;

const LIMIT_PART_B = [
  'ويتطلب فحوصات تكميلية ومواجهة المشتبه فيهم',
  'ويحتاج ربطاً مباشراً بأقوال الحاضرين',
  'ولا يغني عن مطابقة خط سير المتواجدين',
  'ويستلزم فحصاً معملياً أعمق لحسم الشكوك',
  'ويحتاج تأكيداً من القرائن والاختبارات المتخصصة',
  'ويُستكمل بمضاهاة الإفادات والفحوصات التكميلية',
  'ويتوقف حسمه على كشف التناقضات في التحقيق',
  'ولا يثبت التواجد اللحظي إلا بدليل إضافي',
  'ويجب قراءته مع باقي الأدلة المتاحة في الملف',
  'ويظل مفتوحاً على أكثر من مشتبه حتى استكمال الفحص',
  'ويُعتمد كقرينة مساعدة فقط داخل التحقيق',
  'ويشترط التحقق من التوقيت الفعلي لكل رواية',
] as const;

const LIMIT_PART_C = [
  'قبل ترجيح أي اتهام.',
  'ضمن مجمل ملابسات الواقعة.',
  'للوصول إلى استنتاج قاطع.',
  'بما يتوافق مع بقية القرائن.',
] as const;

export function composeForensicNarrative(variantKey: string): {
  causeOfDeath: string;
  limitations: string;
  labNote: {
    id: string;
    sample: string;
    finding: string;
    limitation: string;
  };
} {
  const trigger = pickFrom(variantKey, 'cause:1', CAUSE_TRIGGERS);
  const pathway = pickFrom(variantKey, 'cause:2', CAUSE_PATHWAYS);
  const timing = pickFrom(variantKey, 'cause:3', CAUSE_TIMINGS);
  const causeOfDeath = `${trigger} ${pathway} ${timing}`;

  const limitA = pickFrom(variantKey, 'limit:1', LIMIT_PART_A);
  const limitB = pickFrom(variantKey, 'limit:2', LIMIT_PART_B);
  const limitC = pickFrom(variantKey, 'limit:3', LIMIT_PART_C);
  const limitations = `${limitA} ${limitB} ${limitC}`;

  const sampleIdx = pickIndex(variantKey, 'lab:sample', LAB_SAMPLES.length);
  const finding = pickFrom(variantKey, 'lab:finding', LAB_FINDINGS);
  const limitation = pickFrom(variantKey, 'lab:limit', LAB_LIMITATIONS);

  return {
    causeOfDeath,
    limitations,
    labNote: {
      id: `lab-${(sampleIdx % 3) + 1}`,
      sample: LAB_SAMPLES[sampleIdx]!,
      finding,
      limitation,
    },
  };
}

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
  const startIdx = pickIndex(`${seed}|${suspectNames.join(',')}`, 'examiner', EXAMINER_CANDIDATES.length);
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
  > & { id?: string; seed?: string },
): CaseForensic {
  const seed = `${caseData.id ?? ''}|${caseData.seed ?? ''}|${caseData.title}`;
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

  const startOffset = Math.floor((mix32(`${seed}|tod`) % 150) / 5) * 5;
  const startMinutes = 19 * 60 + startOffset;
  const width = pickFrom(seed, 'width', [95, 110, 125, 140] as const);
  const todFrom = formatHHMM(startMinutes);
  const todTo = formatHHMM(startMinutes + width);
  const midpoint = Math.floor(width / 2);
  const jitterStep = (mix32(`${seed}|trueTod`) % 5) - 2; // -2..+2 => -10..+10 min
  const trueOffset = Math.max(
    15,
    Math.min(width - 15, Math.round((midpoint + jitterStep * 5) / 5) * 5),
  );
  const trueTimeOfDeath = formatHHMM(startMinutes + trueOffset);
  const locIdx1 = pickIndex(seed, 'inj1:loc', INJURY_LOCATIONS.length);
  const mechIdx1 = pickIndex(seed, 'inj1:mech', INJURY_MECHANISMS.length);
  const descIdx1 = pickIndex(seed, 'inj1:desc', INJURY_DESCRIPTIONS.length);

  const locStep2 = 1 + pickIndex(seed, 'inj2:loc', INJURY_LOCATIONS.length - 1);
  const mechStep2 = 1 + pickIndex(seed, 'inj2:mech', INJURY_MECHANISMS.length - 1);
  const descStep2 = 1 + pickIndex(seed, 'inj2:desc', INJURY_DESCRIPTIONS.length - 1);
  const locIdx2 = (locIdx1 + locStep2) % INJURY_LOCATIONS.length;
  const mechIdx2 = (mechIdx1 + mechStep2) % INJURY_MECHANISMS.length;
  const descIdx2 = (descIdx1 + descStep2) % INJURY_DESCRIPTIONS.length;

  const injurySet = [
    {
      id: 'inj-1',
      location: INJURY_LOCATIONS[locIdx1]!,
      description: `${INJURY_DESCRIPTIONS[descIdx1]} ${INJURY_MECHANISMS[mechIdx1]}.`,
    },
    {
      id: 'inj-2',
      location: INJURY_LOCATIONS[locIdx2]!,
      description: `${INJURY_DESCRIPTIONS[descIdx2]} ${INJURY_MECHANISMS[mechIdx2]}.`,
    },
  ];
  const narrative = composeForensicNarrative(seed);
  const causeOfDeath = narrative.causeOfDeath;
  const labNote = narrative.labNote;
  const limitations = narrative.limitations;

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
      causeOfDeath,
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
          findingId: labNote.id,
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
