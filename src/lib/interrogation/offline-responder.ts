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
  | 'relationship_victim'
  | 'suspicion_others'
  | 'evidence_clue'
  | 'secret_pressure'
  | 'action_movement'
  | 'off_topic'
  | 'unclear'
  | 'general';

type PersonalityStyle =
  | 'calm_formal'
  | 'nervous_tense'
  | 'confident_bold'
  | 'impulsive_warm';

function isFemaleSuspect(suspect: CaseSuspect): boolean {
  const combined = `${suspect.name} ${suspect.role}`;
  return /(أميرة|سارة|ندى|رانيا|سمر|إيمان|سعاد|طنط|ليلى|نور|دينا|نجاة|ياسمين|نادين|سلمى|فاطمة|مريم|هبة|منى|منة|آية|هدى|داليا|سلوى|نهى|سهام|منال|شيرين|سنية|نرمين|مها|نجلاء|سماح|عفاف|ماجدة|ثريا|ميرفت|ريهام|نسمة|فريدة|لبنى|راندا|زهيرة|شوقية|أمينة|نادية|دعاء|ميار|نانسي|أسمهان|جيهان|ليان|نيفين|فوزية|كريمة|سيدة|امرأة|زوجة|بنت|أخت|شقيقة|خبيرة|مديرة|محامية|تاجرة|طالبة|ناقدة|جارة|وصيفة|مصممة|حارسة|سكرتيرة|ضيفة|عمة|مضيفة|باحثة|كاتبة|منسقة|أمينة|جليسة|مربية|طبيبة|مستشارة|بائعة)/.test(
    combined,
  );
}

function detectPersonalityStyle(personality: string): PersonalityStyle {
  const p = normalizeArabicText(personality);
  if (/(متوتر|حساس|قلقان|خايف|متحفظ|بكاء|انطوائي)/.test(p)) {
    return 'nervous_tense';
  }
  if (/(واثق|ساخر|مغرور|متعالي|حازم|جري|ماكر|متكبر|بارد)/.test(p)) {
    return 'confident_bold';
  }
  if (/(مندفع|عصبي|بسيط|طيب|مرح|متحمس|سريع|عاطفي|جدع)/.test(p)) {
    return 'impulsive_warm';
  }
  return 'calm_formal';
}

function getPersonalityFlavor(
  style: PersonalityStyle,
  fem: boolean,
): { opener: string; defensive: string } {
  switch (style) {
    case 'nervous_tense':
      return {
        opener: fem ? 'بصراحة ومن غير توتر...' : 'بصراحة أنا مش ناقص توتر...',
        defensive: fem
          ? 'أنا إيدي بترتعش من قعدة التحقيق دي بس والله ما ليا ذنب!'
          : 'كتر الأسئلة بيوترني لكن كلامي واضح والله!',
      };
    case 'confident_bold':
      return {
        opener: 'بهدوء كده ومن الآخر:',
        defensive: fem
          ? 'استنتاجاتكم ظريفة بس مش راكبة عليا تماماً.'
          : 'حاول تدور على دليل حقيقي بدل تضييع الوقت هنا.',
      };
    case 'impulsive_warm':
      return {
        opener: fem ? 'وحياة ربنا هقولك الصراحة:' : 'يا باشا هقولك الدغري ومن القلب:',
        defensive: fem
          ? 'أنا مش بتاعة لف ودوران واللي في قلبي على لساني!'
          : 'أنا راجل دوغري واللي عنده حاجة يواجهني بدليل!',
      };
    case 'calm_formal':
    default:
      return {
        opener: 'خلّينا نرجع للوقائع بهدوء:',
        defensive: fem
          ? 'أنا ملتزمة بالحقائق المثبتة فقط ومفيش حاجة تدينني.'
          : 'أنا ملتزم بالحقائق المثبتة فقط ومفيش حاجة تدينني.',
      };
  }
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

function simpleNameHash(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Detects incomprehensible, gibberish, empty, or symbol-only inputs so the suspect
 * asks the investigator to clarify instead of repeating their alibi blindly.
 */
export function isUnclearQuestion(question: string): boolean {
  const trimmed = question.trim();
  if (!trimmed || trimmed.length < 3) return true;

  // Strip punctuation/digits; require at least 2 letter characters
  const lettersOnly = trimmed.replace(/[^\p{L}]/gu, '');
  if (lettersOnly.length < 2) return true;

  const hasArabic = /[\u0600-\u06FF]/.test(trimmed);
  if (!hasArabic) {
    // Unrecognized Latin gibberish (except known short inquiry words)
    if (!/\b(who|what|where|when|why|how|alibi|motive|clue|suspect)\b/i.test(trimmed)) {
      return true;
    }
  }

  const normalized = normalizeArabicText(trimmed);
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;

  // Keyboard mashing / repeated letter gibberish like "شسشسشس" or "اااااا"
  if (/(.)\1{3,}/.test(lettersOnly)) return true;
  if (words.length === 1) {
    const w = words[0];
    const knownShortWords =
      /^(الالبي|حجتك|دافعك|علاقتك|ادله|دليل|بصمه|شاهد|مخبي|فين|مين|ليه|ازاي|امتي|ساعه|فلوس)$/;
    if (!knownShortWords.test(w)) {
      // Single random Arabic cluster > 8 chars or < 4 chars with no spaces is unclear
      if (w.length < 4 || w.length > 9) return true;
      // Check character variety for mashings like "ثقثقثق"
      const uniqueChars = new Set(w.split('')).size;
      if (uniqueChars <= 2 && w.length >= 4) return true;
    }
  }

  // Random disconnected letters/words check: if average word length > 10 with no vowel/space breaks -> mash
  if (words.some((w) => w.length >= 13)) return true;

  return false;
}

export function detectQuestionTopic(
  question: string,
  suspect: CaseSuspect,
  caseData?: GeneratedCase,
): QuestionTopic {
  if (isUnclearQuestion(question)) {
    return 'unclear';
  }

  const q = normalizeArabicText(question);

  // Explicit off-topic detection (weather, sports, food, random chit-chat with no investigation terms)
  const investigationKeywords =
    /(جريمه|حادث|حادثه|سرق|اختف|اتهام|متهم|جاني|قت|تزوير|عقد|شبكه|خزنه|صك|لوحه|دليل|ادله|بصم|كاميرا|شاهد|حجه|غياب|دافع|خلاف|فلوس|مصلح|سر|مخبي|كدب|اعترف|شك|تتهم|عملت|فين|وقت|ساعه|مين|ليه|علاقت|الضحيه|المكان|الأوضه|الاوضه|الباب|الشباك|الورق|الشمع|العصير|العربيه|الجلابيه|الورنيش|الباسورد|المفتاح|دفتر|تورته|مخطوط|صابون)/;

  const explicitOffTopic =
    /(الطقس|الجو عامل|درجه الحراره|مباراه|الاهلي|الزمالك|كوره|تتغدى|هناكل|اكله|بيتزا|سينما|فيلم|اغنيه|برمجه|نكته|صباح الخير|مساء الخير|ازيك|اخبارك ايه|عامل ايه النهارده|بتحب اللون|رقمك كام|هوايتك)/;

  if (explicitOffTopic.test(q) && !investigationKeywords.test(q)) {
    return 'off_topic';
  }

  // Strong explicit alibi/whereabouts phrases before clue overlap
  if (/(كنت فين|فين كنت|حجه غياب|حجه الغياب|مكانك وقت|يشهد معاك|تفسر ازاي حجه)/.test(q)) {
    return 'alibi_time';
  }

  // Relationship to the victim
  if (
    /(علاقتك|علاقته|تعرف الضحيه|بينك وبين|تخصه|صاحبك|شريكك|قريبك|بتشتغل معاه|من امتي تعرف)/.test(
      q,
    )
  ) {
    return 'relationship_victim';
  }

  // Secret pressure or confronting contradictions
  if (
    /(مخبي|تخبي|سر|حقيقه|كدب|بتكدب|كداب|اعترف|متناقض|تناقض|غلطت|اتلخبط|مش منطقي|الحقيقه)/.test(
      q,
    )
  ) {
    return 'secret_pressure';
  }

  // Explicit motive questions take precedence over incidental clue-keyword overlap (e.g. victim title "المعلم")
  if (/(دافعك|دافع|خلافك|مصلحتك|بتكرهه|عايز تنتقم|خلاف مالي)/.test(q)) {
    return 'motive_conflict';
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
    /(دليل|ادله|كاميرا|بصمه|ورق|شمع|مفتاح|منوم|عصير|لوحه|صك|جلباب|جلابيه|زرار|عقد|توقيع|روج|منديل|علبه|فيديو|كوبايه|ازاز|بلاستيك|فاتوره|انبوب|طين|صابون|مخطوط|فنجان)/.test(
      q,
    )
  ) {
    return 'evidence_clue';
  }

  // Suspicion / pointing toward other suspects
  if (
    (caseData && findMentionedSuspect(question, caseData.suspects, suspect.id)) ||
    /(شكك|شاكك|شكوك|تتهم|غيرك|تفتكر مين|مين عملها|متورط|رايح لمين)/.test(q)
  ) {
    return 'suspicion_others';
  }

  // Motive & financial/personal conflict
  if (
    overlapsWords(question, suspect.motive) ||
    /(خلاف|فلوس|(?:^|\s)دين(?:\s|$)|ديون|مصلحه|دافع|كره|مشاكل|مشكله|حساب|سلف|عموله|ترقيه|غيره|تهديد|انتقام)/.test(
      q,
    )
  ) {
    return 'motive_conflict';
  }

  // Alibi / time / whereabouts
  if (/(فين|وقت|ساعه|كنت|حجه|الغياب|موجود|امتي|متي|شهد|معاك|تفسر)/.test(q)) {
    return 'alibi_time';
  }

  // Ambiguous short phrases unrelated to investigation
  if (!investigationKeywords.test(q) && q.split(/\s+/).length <= 5) {
    return 'unclear';
  }

  return 'general';
}

function isQuestionPressured(
  question: string,
  topic: QuestionTopic,
  historyForSuspect: InterrogationMessage[],
): boolean {
  const q = normalizeArabicText(question);
  const explicitPressure =
    /(تناقض|متناقض|بتكدب|كداب|كدبت|تفسر ازاي|غلطت|اتلخبط|مش منطقي|دليل ضدك|اعترف|مخبي|الحقيقه)/.test(
      q,
    );
  return (
    topic === 'secret_pressure' ||
    explicitPressure ||
    historyForSuspect.length >= 1
  );
}

/**
 * Generates an in-character, 1st-person Egyptian Arabic reply when running in
 * Simplified Offline Mode (`offline_scripted`), routing cleanly by question topic,
 * shaping tone by suspect personality, handling unclear gibberish naturally,
 * and letting ONLY the culprit stumble on a subtle detail when explicitly pressured.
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
  const variantSeed = (repeatCount + simpleNameHash(suspect.id + suspect.name)) % 3;
  const fem = isFemaleSuspect(suspect);
  const personalityStyle = detectPersonalityStyle(suspect.personality);
  const flavor = getPersonalityFlavor(personalityStyle, fem);

  const honestWord = fem ? 'صريحة' : 'صريح';
  const innocentWord = fem ? 'بريئة' : 'بريء';
  const sureWord = fem ? 'متأكدة' : 'متأكد';
  const pressured = isQuestionPressured(question, topic, historyForSuspect);
  const alreadySlipped = historyForSuspect.some(
    (m) => m.suspectExpression === 'nervous',
  );

  const historicalPrefix =
    caseData.category === 'real_old'
      ? `في وقائع ${caseData.settingLabel}: `
      : '';

  // Handle unclear / gibberish questions logically without repeating alibi
  if (topic === 'unclear') {
    if (personalityStyle === 'confident_bold') {
      return {
        answer: fem
          ? `مش فاهمة قصدك إيه بالكلام ده يا حضرة المحقق! يا ريت تسأل سؤال واضح ومحدد عن مكاني أو علاقتي بالضحية أو الأدلة بدل الكلام المبهم ده.`
          : `مش فاهم قصدك إيه بالكلام ده يا حضرة المحقق! يا ريت تسأل سؤال واضح ومحدد عن مكاني أو علاقتي بالضحية أو الأدلة بدل الكلام المبهم ده.`,
        expression: 'neutral',
        topic,
      };
    }
    if (personalityStyle === 'nervous_tense') {
      return {
        answer: fem
          ? `آسفة يا حضرة المحقق مش فاهمة قصدك بالظبط... ممكن توضح سؤالك شوية وتقولي بتسألني على إيه تحديداً؟`
          : `معلش يا حضرة المحقق مش فاهم قصدك بالظبط... ممكن تعيد السؤال بوضوح عشان أقدر أرد عليك صح؟`,
        expression: 'neutral',
        topic,
      };
    }
    return {
      answer: fem
        ? `مش فاهمة قصدك بالظبط يا حضرة المحقق! لو تقصد تسألني عن مكاني وقت الحادثة أو دافعي أو دليل معين، اسألني مباشرة وأنا أرد عليك.`
        : `مش فاهم قصدك بالظبط يا حضرة المحقق! لو تقصد تسألني عن مكاني وقت الحادثة أو دافعي أو دليل معين، اسألني مباشرة وأنا أرد عليك.`,
      expression: 'neutral',
      topic,
    };
  }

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
    // Culprit trips subtly on ONE minor detail only under pressure (and doesn't confess)
    if (pressured && !alreadySlipped) {
      if (topic === 'alibi_time') {
        return {
          answer: `${flavor.opener} ما أنا وضحت إني ${suspect.alibi}، وبلاش تمسكوا في فرق 10 دقايق أو لخبطة ساعة الزحمة، الجو وقتها كان متلخبط ومحدش كان باصص في الساعة بالمللي.`,
          expression: 'nervous',
          topic,
        };
      }
      const matchingClue =
        findMatchingClue(question, caseData.clues) ?? caseData.clues[0];
      return {
        answer: `${flavor.opener} استنى لحظة... ${matchingClue ? `بخصوص "${matchingClue.title}"` : 'بخصوص التوقيت'}، أنا ممكن أكون عدّيت دقيقة قريبة من الممر بالغلط، بس ده مش معناه إني عملت حاجة! ${flavor.defensive}`,
        expression: 'nervous',
        topic,
      };
    }

    switch (topic) {
      case 'alibi_time':
        if (repeatCount === 0) {
          return {
            answer: `${historicalPrefix}${flavor.opener} أنا ${sureWord} من مكاني وقتها: ${suspect.alibi} والناس اللي حواليا تقدر تأكد وجودي.`,
            expression: 'confident',
            topic,
          };
        }
        return {
          answer: `ما أنا وضحت قبل كده إني ${suspect.alibi}! وبلاش تمسكوا في فرق دقيقة ولا لخبطة ساعة الزحمة.`,
          expression: 'nervous',
          topic,
        };

      case 'relationship_victim':
        return {
          answer: `${historicalPrefix}${flavor.opener} طبيعة علاقتي بالموضوع واضحة بحكم إني "${suspect.role}"، وعمري ما تمنيت أذى لحد حتى لو كان بينا شد وجذب في الكلام. ${flavor.defensive}`,
          expression: 'confident',
          topic,
        };

      case 'motive_conflict':
        return {
          answer: `${flavor.opener} صحيح كان فيه كلام على نقطة (${suspect.motive}) بحكم إني ${suspect.role}، لكن دي أمور بتحصل كل يوم! عمري ما أوصل لجريمة عشان حاجة زي دي.`,
          expression: 'confident',
          topic,
        };

      case 'evidence_clue': {
        const matchingClue =
          findMatchingClue(question, caseData.clues) ?? caseData.clues[0];
        return {
          answer: `${historicalPrefix}بخصوص "${matchingClue?.title ?? 'الدليل ده'}": ${matchingClue?.innocentExplanation ?? 'ده أثر عادي ملوش علاقة بيا'}. ليه مركزين معايا وسايبين باقي الموجودين؟`,
          expression: alreadySlipped ? 'nervous' : 'confident',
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
        const targetFem = target.id !== suspect.id && isFemaleSuspect(target);
        return {
          answer:
            target.id !== suspect.id
              ? targetFem
                ? `${flavor.opener} لو عايزين الخيط الصح، ركّزوا مع ${target.name} (${target.role}) — واضح إنها متوترة جداً من ساعة ما التحقيق بدأ، وعندها دافع وجيه (${target.motive}).`
                : `${flavor.opener} لو عايزين الخيط الصح، ركّزوا مع ${target.name} (${target.role}) — واضح إنه متوتر جداً من ساعة ما التحقيق بدأ، وعنده دافع وجيه (${target.motive}).`
              : `أنا ما أقدرش أجزم بحد، بس راجعوا حسابات اللي كانوا قريبين من المكان أولاً.`,
          expression: 'confident',
          topic,
        };
      }

      case 'action_movement':
        return {
          answer: `${historicalPrefix}${flavor.opener} تحركاتي كلها كانت طبيعية ومنطقية لدوري كـ ${suspect.role}! أنا ${sureWord} إني ما قرّبتش من حاجة مش بتاعتي.`,
          expression: 'confident',
          topic,
        };

      case 'secret_pressure':
        return {
          answer: `${flavor.defensive} أنا مش مخبي حاجة ليها علاقة بالجريمة، ومش هسمح لحد يربط كلام عادي باللي حصل!`,
          expression: 'nervous',
          topic,
        };

      case 'general':
      default: {
        if (variantSeed === 0) {
          return {
            answer: `${historicalPrefix}أنا ${suspect.name} (${suspect.role}) وتحت أمركم. ${flavor.opener} يا ريت تسألني عن تفصيلة محددة في الأدلة أو علاقتي بالواقعة.`,
            expression: 'neutral',
            topic,
          };
        }
        if (variantSeed === 1) {
          return {
            answer: `بحكم دوري كـ ${suspect.role}، ماليش أي مصلحة في اللي حصل. شوفوا مين اللي كلامه متعارض مع "${caseData.clues[0]?.title ?? 'أول دليل'}" أحسن.`,
            expression: 'confident',
            topic,
          };
        }
        return {
          answer: `أنا ${innocentWord} تماماً ومش هغير كلامي. اسألوا باقي المشتبه فيهم عشان تلاقوا اللي مستفيد فعلاً!`,
          expression: 'neutral',
          topic,
        };
      }
    }
  }

  // Innocent suspect: strictly truthful, distinct per personality & topic
  switch (topic) {
    case 'alibi_time':
      if (variantSeed === 0) {
        return {
          answer: `${historicalPrefix}${flavor.opener} هقولك الحقيقة كاملة من غير لف: ${suspect.alibi}، وفيه ناس هناك تقدر تشهد بكده.`,
          expression: 'neutral',
          topic,
        };
      }
      return {
        answer: `${historicalPrefix}بالنسبة لمكاني وقتها: ${suspect.alibi}. أنا ${sureWord} من كل دقيقة وكنت بعيد تماماً عن الأذى.`,
        expression: personalityStyle === 'nervous_tense' ? 'nervous' : 'neutral',
        topic,
      };

    case 'relationship_victim':
      if (personalityStyle === 'confident_bold') {
        return {
          answer: `${historicalPrefix}دوري واضح جداً: أنا ${suspect.role}. علاقتنا كانت في حدود الشغل أو المعرفة دي بس، ومفيش بيني وبينه دم ولا سرقة.`,
          expression: 'confident',
          topic,
        };
      }
      return {
        answer: `${historicalPrefix}أنا ${suspect.role}، وعلاقتي بالضحية معروفة لكل الحاضرين. صحيح أحياناً بيحصل اختلاف طبيعي، لكن عمري ما أفكر أؤذي حد.`,
        expression: 'neutral',
        topic,
      };

    case 'motive_conflict':
      return {
        answer: `${flavor.opener} مش هنكر موضوع (${suspect.motive}) بحكم إني ${suspect.role}، بس ده خلاف دنيوي عادي! عمري ما أوصل لجريمة بسببه.`,
        expression: 'confident',
        topic,
      };

    case 'evidence_clue': {
      const matchingClue =
        findMatchingClue(question, caseData.clues) ??
        caseData.clues.find((c) => !c.isRedHerring) ??
        caseData.clues[0];
      return {
        answer: `${historicalPrefix}بخصوص "${matchingClue?.title ?? 'الدليل'}": ${matchingClue?.innocentExplanation ?? 'ما عنديش تفاصيل قاطعة عنه'} — وبصراحة الدليل ده محتاج يتقارن بحجج غياب كل الموجودين.`,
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
        const mentionedFem = isFemaleSuspect(mentioned);
        return {
          answer: mentionedFem
            ? `بالنسبة لـ ${mentioned.name} (${mentioned.role}): ما أقدرش أتهم حد جزافاً، بس راقبوا كلامها عن (${mentioned.motive}) وقارنوه بالأدلة.`
            : `بالنسبة لـ ${mentioned.name} (${mentioned.role}): ما أقدرش أتهم حد جزافاً، بس راقبوا كلامه عن (${mentioned.motive}) وقارنوه بالأدلة.`,
          expression: 'neutral',
          topic,
        };
      }
      const other =
        caseData.suspects.find((s) => s.id !== suspect.id) ?? suspect;
      const otherFem = isFemaleSuspect(other);
      return {
        answer: `${flavor.opener} ${fem ? 'أنا مش بتاعة اتهامات عشوائية' : 'أنا مش بتاع اتهامات عشوائية'}، بس قارنوا مواعيد الكل مع "${caseData.clues[0]?.title ?? 'أدلة الملف'}" وراجعوا ${other.name} ${otherFem ? 'كانت بتعمل إيه' : 'كان بيعمل إيه'}.`,
        expression: 'neutral',
        topic,
      };
    }

    case 'action_movement':
      return {
        answer: `${historicalPrefix}عشان أكون ${honestWord} معاكم بخصوص الحركة دي: (${suspect.secret}). ده اللي حصل مني فعلاً، وماليش أي يد في الجريمة!`,
        expression: 'nervous',
        topic,
      };

    case 'secret_pressure':
      return {
        answer: `عشان أريح ضميري قدام التحقيق وما يبقاش عليا شبهة: (${suspect.secret}). ${flavor.defensive}`,
        expression: 'nervous',
        topic,
      };

    case 'general':
    default: {
      if (variantSeed === 0) {
        return {
          answer: `${historicalPrefix}أنا ${suspect.name} (${suspect.role}). ${flavor.opener} اسألني عن الدافع أو علاقتي بالضحية أو أي دليل محيّركم وأنا هساعدكم.`,
          expression: 'neutral',
          topic,
        };
      }
      if (variantSeed === 1) {
        return {
          answer: `بصفتي ${suspect.role}، مصلحتي إن الجاني الحقيقي ينكشف بسرعة بدل ما الشبهات تتوزع على أبرياء.`,
          expression: 'confident',
          topic,
        };
      }
      return {
        answer: `${flavor.opener} كل اللي عندي قلته بوضوح. لو شاكك في تفصيلة من الأدلة أو التوقيت قولها مباشرة.`,
        expression: 'neutral',
        topic,
      };
    }
  }
}
