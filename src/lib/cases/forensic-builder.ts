import type {
  CaseForensic,
  ForensicTest,
  GeneratedCase,
} from '@/types/cases';

function buildSafeExaminerName(suspectNames: string[], culpritRole?: string): string {
  const candidates = [
    'د. حاتم المنياوي - مصلحة الطب الشرعي',
    'د. طارق السيوفي - مصلحة الطب الشرعي',
    'كبير الأطباء الشرعيين - المعمل الجنائي',
  ];
  const forbidden = new Set<string>();
  for (const name of suspectNames) {
    for (const tok of name.replace(/["«»]/g, '').split(/\s+/)) {
      if (tok.length >= 3) forbidden.add(tok);
    }
  }
  if (culpritRole && culpritRole.trim().length >= 4) {
    forbidden.add(culpritRole.trim());
  }
  for (const candidate of candidates) {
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
export function buildOfflineForensic(caseData: Pick<
  GeneratedCase,
  'suspects' | 'clues' | 'victim' | 'title' | 'solution'
>): CaseForensic {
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
    culprit?.role,
  );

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
        'تم تضييق وقت الحادث الحقيقي إلى حوالي 21:20 (±10 دقائق)، مما يسقط حجج الغياب المعتمدة على توقيت أبكر أو متأخر.',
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
        from: '20:30',
        to: '22:45',
        confidence: 'medium',
        basis: 'تقدير أولي مبني على درجة حرارة الجسم وتيبس العضلات المبدئي.',
      },
      injuries: [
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
      labNotes: [
        {
          id: 'lab-1',
          sample: 'مسحة من محيط المسرح',
          finding: 'وجود آثار أتربة متفرقة غير حاسمة بمفردها لتحديد شخص بعينه.',
          limitation: 'المكان شهد حركة متعددة قبل اكتشاف الواقعة.',
        },
      ],
      limitations:
        'التقرير المبدئي لا يحسم الهوية بمفرده ويتطلب فحوصات تكميلية ومواجهة المشتبه فيهم.',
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
      trueTimeOfDeath: '21:20',
      fitNote: 'تتطابق الفحوصات مع الثغرة الزمنية في رواية الجاني.',
    },
  };
}
