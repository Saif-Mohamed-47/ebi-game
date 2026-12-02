import type { CaseClue, CaseSuspect, GeneratedCase } from '@/types/cases';
import type { AvatarExpression, InterrogationMessage } from '@/types/game';

export interface OfflineReplyResult {
  answer: string;
  expression: AvatarExpression;
  topic: QuestionTopic;
}

export type QuestionTopic =
  | 'alibi_time'
  | 'motive_conflict'
  | 'suspicion_others'
  | 'evidence_clue'
  | 'secret_pressure'
  | 'action_movement'
  | 'off_topic'
  | 'general';

function isFemaleSuspect(suspect: CaseSuspect): boolean {
  const combined = `${suspect.name} ${suspect.role}`;
  return /(أميرة|سارة|ندى|رانيا|سمر|إيمان|سعاد|طنط|ليلى|نور|دينا|نجاة|ياسمين|نادين|سلمى|فاطمة|مريم|هبة|منى|منة|آية|هدى|داليا|سيدة|امرأة|زوجة|بنت|أخت|خبيرة|مديرة|محامية|تاجرة|طالبة|ناقدة|جارة|وصيفة|مصممة|حارسة|سكرتيرة|ضيفة)/.test(
    combined,
  );
}

function normalizeArabicText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim();
}

const AR_STOP_WORDS = new Set([
  'وقت',
  'فين',
  'حصل',
  'حصلت',
  'حدث',
  'حادث',
  'حادثه',
  'مكان',
  'ممكن',
  'كانت',
  'يكون',
  'جوه',
  'بره',
  'اللي',
  'عند',
  'علي',
  'معا',
  'معاك',
  'مين',
  'ليه',
  'ايه',
  'ازاي',
  'بالظبط',
  'قضيه',
  'جريمه',
  'شخص',
  'حاج',
  'حاجه',
  'كلام',
]);

function tokenizeWords(text: string): string[] {
  return normalizeArabicText(text)
    .split(/\s+/)
    .map((w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w))
    .filter((w) => w.length >= 3 && !AR_STOP_WORDS.has(w));
}

function overlapsWords(question: string, targetText: string): boolean {
  const qTokens = tokenizeWords(question);
  const normTarget = normalizeArabicText(targetText);
  return qTokens.some((token) => normTarget.includes(token));
}

function findMatchingClue(
  question: string,
  clues: CaseClue[],
): CaseClue | null {
  let bestClue: CaseClue | null = null;
  let bestScore = 0;

  for (const clue of clues) {
    const clueNorm = normalizeArabicText(`${clue.title} ${clue.description}`);
    const qTokens = tokenizeWords(question);
    let score = 0;
    for (const token of qTokens) {
      if (clueNorm.includes(token)) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestClue = clue;
    }
  }

  return bestScore > 0 ? bestClue : null;
}

function findMentionedSuspect(
  question: string,
  suspects: CaseSuspect[],
  selfId: string,
): CaseSuspect | null {
  const normQ = normalizeArabicText(question);
  for (const s of suspects) {
    if (s.id === selfId) continue;
    const firstWord = normalizeArabicText(s.name.split(/\s+/)[0] ?? '');
    if (firstWord.length >= 3 && normQ.includes(firstWord)) {
      return s;
    }
  }
  return null;
}

export function detectQuestionTopic(
  question: string,
  suspect: CaseSuspect,
  caseData?: GeneratedCase,
): QuestionTopic {
  const q = normalizeArabicText(question);

  // Explicit off-topic detection (weather, sports, food, random chit-chat with no investigation terms)
  const investigationKeywords =
    /(جريمه|حادث|حادثه|سرق|اختف|اتهام|متهم|جاني|قت|تزوير|عقد|شبكه|خزنه|صك|لوحه|دليل|ادله|بصم|كاميرا|شاهد|حجه|غياب|دافع|خلاف|فلوس|مصلح|سر|مخبي|كدب|اعترف|شك|تتهم|عملت|فين|وقت|ساعه|مين|ليه|ايه رايك|المكان|الأوضه|الاوضه|الباب|الشباك|الورق|الشمع|العصير|العربيه|الجلابيه|الورنيش|الباسورد|المفتاح)/;

  const explicitOffTopic =
    /(الطقس|الجو عامل|درجه الحراره|مباراه|الاهلي|الزمالك|كوره|تتغدى|هناكل|اكله|بيتزا|سينما|فيلم|اغنيه|برمجه|نكته|صباح الخير|مساء الخير|ازيك|اخبارك ايه|عامل ايه النهارده|بتحب اللون|رقمك كام|هوايتك)/;

  if (explicitOffTopic.test(q) && !investigationKeywords.test(q)) {
    return 'off_topic';
  }

  // Strong explicit alibi/whereabouts phrases before clue overlap
  if (/(كنت فين|فين كنت|حجه غياب|حجه الغياب|مكانك وقت|يشهد معاك|تفسر ازاي حجه)/.test(q)) {
    return 'alibi_time';
  }

  // Secret pressure or suspect-specific action overlap
  if (/(مخبي|تخبي|سر|حقيقه|كدب|بتكدب|اعترف|خايف|متوتر|الحقيقه)/.test(q)) {
    return 'secret_pressure';
  }
  if (
    overlapsWords(question, suspect.secret) ||
    /(عملت|حصل|في النص|قبل ما|بعد ما|رجعت|دخلت|نزلت|طلعت|خرجت|شنطه|تليفون|سلك|موتور)/.test(
      q,
    )
  ) {
    return 'action_movement';
  }

  // Specific evidence question (or direct clue word match)
  const matchedClue = caseData ? findMatchingClue(question, caseData.clues) : null;
  if (
    matchedClue ||
    /(دليل|ادله|كاميرا|بصمه|ورق|شمع|مفتاح|منوم|عصير|لوحه|صك|جلباب|جلابيه|زرار|عقد|توقيع|روج|منديل|علبه|فيديو|كوبايه|ازاز|بلاستيك|فاتوره|انبوب|طين)/.test(
      q,
    )
  ) {
    return 'evidence_clue';
  }

  // Suspicion / pointing toward other suspects (check before loose motive word matching)
  if (
    (caseData && findMentionedSuspect(question, caseData.suspects, suspect.id)) ||
    /(شكك|شاكك|شكوك|تتهم|غيرك|تفتكر مين|مين عملها|متورط|رايح لمين)/.test(q)
  ) {
    return 'suspicion_others';
  }

  // Motive & financial/personal conflict (keep "دين" space-bounded so "الموجودين" does not match)
  if (
    overlapsWords(question, suspect.motive) ||
    /(خلاف|فلوس|(?:^|\s)دين(?:\s|$)|ديون|مصلحه|دافع|كره|مشاكل|مشكله|حساب|سلف|عموله|ترقيه|غيره|تهديد)/.test(
      q,
    )
  ) {
    return 'motive_conflict';
  }

  // Alibi / time / whereabouts
  if (
    /(فين|وقت|ساعه|كنت|حجه|الغياب|موجود|امتي|متي|شهد|معاك|تفسر)/.test(q)
  ) {
    return 'alibi_time';
  }

  // Fallback check: very short casual chatter that doesn't touch case facts -> off_topic
  if (!investigationKeywords.test(q) && q.split(/\s+/).length <= 5) {
    return 'off_topic';
  }

  return 'general';
}

/**
 * Generates an in-character, 1st-person Egyptian Arabic reply when running in
 * Simplified Offline Mode (`offline_scripted`), routing cleanly by question topic
 * and tying replies directly to the suspect's role, motive, secret, clues, or peers.
 */
export function generateOfflineSuspectReply(params: {
  caseData: GeneratedCase;
  suspect: CaseSuspect;
  question: string;
  historyForSuspect: InterrogationMessage[];
}): OfflineReplyResult {
  const { caseData, suspect, question, historyForSuspect } = params;
  const topic = detectQuestionTopic(question, suspect, caseData);
  const repeatCount = historyForSuspect.length;
  const fem = isFemaleSuspect(suspect);

  const honestWord = fem ? 'صريحة' : 'صريح';
  const innocentWord = fem ? 'بريئة' : 'بريء';
  const sureWord = fem ? 'متأكدة' : 'متأكد';
  const speakerWord = fem ? 'متحمسة' : 'مهتم';

  const historicalPrefix =
    caseData.category === 'real_old'
      ? `حسب وقائع الواقعة اللي حصلت في ${caseData.settingLabel}: `
      : '';

  if (topic === 'off_topic') {
    return {
      answer: fem
        ? `يا حضرة المحقق أنا ${suspect.name} (${suspect.role}) وإحنا وسط تحقيق رسمي في "${caseData.title}"! خلّينا في القضية وأنا مستعدة أجاوبك على أي سؤال عن مكاني أو الأدلة.`
        : `يا حضرة المحقق أنا ${suspect.name} (${suspect.role}) وإحنا وسط تحقيق جاد في "${caseData.title}"! سيبك من الكلام ده واسألني في الوقائع والأدلة وأنا هجاوبك.`,
      expression: 'neutral',
      topic,
    };
  }

  if (suspect.isCulprit) {
    switch (topic) {
      case 'alibi_time':
        if (repeatCount === 0) {
          return {
            answer: `${historicalPrefix}أنا ${sureWord} من مكاني بالظبط وقتها: ${suspect.alibi} والناس اللي حواليا تقدر تأكد إن ما اتحركتش ناحية مكان الحادثة.`,
            expression: 'confident',
            topic,
          };
        }
        return {
          answer: `ما أنا وضحت قبل كده إني ${suspect.alibi}! وبلاش تمسكوا في فرق دقيقة ولا لخبطة ساعة الزحمة، الجو وقتها كان متلخبط ومحدش كان باصص في الساعة بالمللي.`,
          expression: 'nervous',
          topic,
        };

      case 'motive_conflict':
        return {
          answer: `صحيح كان فيه كلام على نقطة (${suspect.motive}) بحكم شغلي كـ ${suspect.role}، لكن دي أمور بتحصل كل يوم بين الناس! عمري ما أوصل لجريمة عشان حاجة زي دي، وممكن تسألوا اللي ليهم مصلحة أكبر في اللي حصل.`,
          expression: 'confident',
          topic,
        };

      case 'evidence_clue': {
        const matchingClue =
          findMatchingClue(question, caseData.clues) ?? caseData.clues[0];
        return {
          answer: `${historicalPrefix}بخصوص "${matchingClue?.title ?? 'الدليل ده'}": ${matchingClue?.innocentExplanation ?? 'ده أثر عادي ملوش علاقة بيا'}. بطّلتوا تبصوا ليه لباقي الموجودين اللي عندهم مصلحة واضحة وماسكين في الحتة دي؟`,
          expression: 'nervous',
          topic,
        };
      }

      case 'suspicion_others': {
        const mentioned = findMentionedSuspect(
          question,
          caseData.suspects,
          suspect.id,
        );
        const target =
          mentioned ??
          caseData.suspects.find((s) => s.id !== suspect.id) ??
          suspect;
        return {
          answer:
            target.id !== suspect.id
              ? `بصراحة لو عايزين الخيط الصح، ركّزوا مع ${target.name} (${target.role}) — واضح إنه متوتر من ساعة ما التحقيق بدأ، وعنده سبب وجيه جداً (${target.motive}).`
              : `أنا ما أقدرش أجزم بحد، بس راجعوا حسابات اللي كانوا قريبين من المكان أولاً.`,
          expression: 'confident',
          topic,
        };
      }

      case 'action_movement':
        return {
          answer: `${historicalPrefix}تحركاتي كلها كانت طبيعية ومنطقية لدوري كـ ${suspect.role}! أنا ${sureWord} إني ما قرّبتش من حاجة مش بتاعتي، ولو حد لمح حركة فهي مش ليا.`,
          expression: 'nervous',
          topic,
        };

      case 'secret_pressure':
        return {
          answer: `أنا مش مخبي أي حاجة ليها علاقة بالجريمة! أي كلام بيتقال ضدي مجرد تشتيت، ومش هسمح لحد يربط شغلي أو تصرفاتي العادية باللي حصل.`,
          expression: 'shocked',
          topic,
        };

      case 'general':
      default: {
        const variant = repeatCount % 3;
        if (variant === 0) {
          return {
            answer: `${historicalPrefix}أنا ${suspect.name} (${suspect.role}) وتحت أمركم في التحقيق. مفيش بيني وبين أي حد نية أذى، ويا ريت تسألوني في تفصيلة محددة أو دليل بعينه.`,
            expression: 'neutral',
            topic,
          };
        }
        if (variant === 1) {
          return {
            answer: `زي ما باين من وضعي كـ ${suspect.role}، ماليش مصلحة في تخريب المكان أصلاً. شوفوا مين اللي كلامه متناقض مع "${caseData.clues[0]?.title ?? 'أول دليل'}" أحسن.`,
            expression: 'nervous',
            topic,
          };
        }
        return {
          answer: `أنا ${innocentWord} تماماً من الاتهام ده ومش هغير كلامي. اسألوا باقي المشتبه فيهم عشان تلاقوا اللي مستفيد فعلاً!`,
          expression: 'nervous',
          topic,
        };
      }
    }
  }

  // Innocent suspect: strictly truthful, reactive per question category
  switch (topic) {
    case 'alibi_time':
      return {
        answer: `${historicalPrefix}بقولكم الحقيقة كاملة من غير لف: ${suspect.alibi}، وفيه ناس كانت حواليا تقدر تشهد بكده لو سألتوهم.`,
        expression: 'neutral',
        topic,
      };

    case 'motive_conflict':
      return {
        answer: `مش هنكر موضوع (${suspect.motive})، بس ده ظرف أو خلاف عادي جداً بحكم وجودي كـ ${suspect.role}! عمري ما أفكر أسرق أو أؤذي حد عشان كده.`,
        expression: 'confident',
        topic,
      };

    case 'evidence_clue': {
      const matchingClue =
        findMatchingClue(question, caseData.clues) ??
        caseData.clues.find((c) => !c.isRedHerring) ??
        caseData.clues[0];
      return {
        answer: `${historicalPrefix}لو بتتكلم عن "${matchingClue?.title ?? 'الدليل'}": ${matchingClue?.innocentExplanation ?? 'ما عنديش تفاصيل قاطعة عنه'} — وبصراحة الدليل ده يفسّر حاجات كتير لو ربطتوه بتصرفات الجاني الحقيقي.`,
        expression: 'neutral',
        topic,
      };
    }

    case 'suspicion_others': {
      const mentioned = findMentionedSuspect(
        question,
        caseData.suspects,
        suspect.id,
      );
      if (mentioned) {
        return {
          answer: `بالنسبة لـ ${mentioned.name} (${mentioned.role}): ما أقدرش أتهم حد من غير دليل، بس لاحظت إنه مش مريح في الكلام بخصوص (${mentioned.motive})، فاسألوه كويس.`,
          expression: 'neutral',
          topic,
        };
      }
      const other =
        caseData.suspects.find((s) => s.id !== suspect.id) ?? suspect;
      return {
        answer: `أنا مش بتاع اتهامات عشوائية، بس خليكوا مركزين مع أي حد كلامه اتعارض مع "${caseData.clues[0]?.title ?? 'أدلة الملف'}" أو شوفوا ${other.name} كان بيعمل إيه.`,
        expression: 'neutral',
        topic,
      };
    }

    case 'action_movement':
      return {
        answer: `${historicalPrefix}عشان أكون ${honestWord} معاكم بخصوص التصرف ده: (${suspect.secret}). ده اللي حصل مني فعلاً، بس والله ماليش أي يد في الجريمة!`,
        expression: 'nervous',
        topic,
      };

    case 'secret_pressure':
      return {
        answer: `بصراحة عشان أريح ضميري قدام التحقيق وما يبقاش عليا شبهة: (${suspect.secret}). ده كل اللي كنت متحرج أقوله في الأول، وماليش أي علاقة بالجريمة!`,
        expression: 'nervous',
        topic,
      };

    case 'general':
    default: {
      const variant = repeatCount % 3;
      if (variant === 0) {
        return {
          answer: `${historicalPrefix}أنا ${suspect.name} (${suspect.role}) وبجاوب بصراحة تامة. اسألني على الدوافع أو على أي دليل في الملف وأنا ${speakerWord} أساعدكم توصلوا للحقيقة.`,
          expression: 'neutral',
          topic,
        };
      }
      if (variant === 1) {
        return {
          answer: `وضعي كـ ${suspect.role} يخليني أبقى صريح معاكم: كل اللي يهمني إن الحقيقة تبان بسرعة بدل ما الشبهات تقع على ناس ملهاش ذنب.`,
          expression: 'confident',
          topic,
        };
      }
      return {
        answer: `${historicalPrefix}اللي عندي قلته بوضوح من الأول: ${suspect.alibi}. لو في تفصيلة في الأدلة محيراكم اسألوني فيها مباشرة.`,
        expression: 'neutral',
        topic,
      };
    }
  }
}
