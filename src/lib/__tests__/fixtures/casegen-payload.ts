/** Shared minimal valid 3-suspect AI case payload for casegen tests. */
export function makeValidPayload() {
  return {
    title: 'لغز المقهى القديم في وسط البلد',
    victim: 'الحاج محمود الشهاوي',
    settingLabel: 'قهوة بلدي في وسط البلد',
    incidentSummary:
      'تم العثور على الحاج محمود الشهاوي فاقداً للوعي خلف المكتب الداخلي للمقهى بعد انقطاع الكهرباء.',
    trickName: 'تبديل الفاتورة',
    suspects: [
      { id: 's1', name: 'عادل السيوفي', role: 'محاسب', personality: 'متوتر', alibi: 'في الصالة.', motive: 'عجز مالي.', isCulprit: true, telltaleFlaw: 'توقيت.', secret: 'أخفى الدفتر.' },
      { id: 's2', name: 'طارق المنشاوي', role: 'مورد', personality: 'هادئ', alibi: 'عند الباب.', motive: 'تأخر صرف.', isCulprit: false, telltaleFlaw: 'ارتباك.', secret: 'مفاوضات.' },
      { id: 's3', name: 'سمير الدايم', role: 'صنايعي', personality: 'عصبي', alibi: 'عند النصبة.', motive: 'خصم راتب.', isCulprit: false, telltaleFlaw: 'صوت عالي.', secret: 'كسر فنجان.' },
    ],
    clues: [
      { id: 'c1', round: 1, title: 'إيصال قديم', description: 'إيصال على الترابيزة.', isRedHerring: true, misleadsSuspectId: 's2', innocentExplanation: 'ورقة قديمة.', culpritConnection: 'تضليل.', decisive: false },
      { id: 'c2', round: 1, title: 'فنجان مكسور', description: 'فنجان جنب الباب.', isRedHerring: false, innocentExplanation: 'زحمة.', culpritConnection: 'ارتباك.', decisive: false },
      { id: 'c3', round: 2, title: 'كشاف الطوارئ', description: 'مقفول من المكتب.', isRedHerring: false, innocentExplanation: 'عطل.', culpritConnection: 'فصل النور.', decisive: false },
      { id: 'c4', round: 2, title: 'شهادة الدليفري', description: 'ظل عند الخزنة.', isRedHerring: false, innocentExplanation: 'عابر.', culpritConnection: 'دخل المكتب.', decisive: false },
      { id: 'c5', round: 3, title: 'حبر طازة', description: 'تعديل في الدفتر.', isRedHerring: false, innocentExplanation: 'بدري.', culpritConnection: 'عدل الدفتر.', decisive: true },
    ],
    keyClueId: 'c5',
    contradictions: [
      { id: 'con-1', suspectId: 's1', claimKey: 'place', claimA: 'في الصالة.', claimB: 'في المكتب.', probeQuestionA: 'كنت فين؟', probeQuestionB: 'ومين عدل الدفتر؟', refutingClueId: 'c5' },
      { id: 'con-2', suspectId: 's2', claimKey: 'time', claimA: 'وصلت متأخر.', claimB: 'شوفتك بدري.', probeQuestionA: 'وصلت امتى؟', probeQuestionB: 'ليه اتشفت بدري؟', refutingClueId: 'c3' },
    ],
    discussionPrompts: ['مين كان له مصلحة؟'],
    solution: {
      culpritId: 's1',
      culpritName: 'عادل السيوفي',
      timeline: ['فصل الكشاف', 'عدل الدفتر'],
      howItWasDone: 'عادل فصل النور ودخل المكتب.',
      keyCluesUsed: ['c5'],
      commonMistakes: 'التركيز على الديون.',
      trickExplanation: 'استغلال انقطاع النور.',
    },
  };
}

export function makeAcceptingVerdict() {
  return {
    culpritId: 's1',
    evidenceClueIds: ['c5'],
    logicalHoles: [] as string[],
    invalidContradictionIds: [] as string[],
    equallyImplicatedInnocentIds: [] as string[],
    requiresInterrogation: true,
    forensicNarrowsToSingleSuspect: false,
    forensicConsistent: true,
    reasoning: 'الأدلة بتشير لعادل.',
  };
}

export function makeRejectingVerdict(culpritId = 's2') {
  return { ...makeAcceptingVerdict(), culpritId, reasoning: 'خطأ.' };
}
