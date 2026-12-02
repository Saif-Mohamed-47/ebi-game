import type { CaseSuspect, GeneratedCase } from '@/types/cases';
import type { AvatarExpression, InterrogationMessage } from '@/types/game';

export interface OfflineReplyResult {
  answer: string;
  expression: AvatarExpression;
}

type QuestionTopic =
  | 'alibi_time'
  | 'action_movement'
  | 'motive_conflict'
  | 'evidence_clue'
  | 'secret_pressure'
  | 'suspicion_others'
  | 'general';

function isFemaleSuspect(suspect: CaseSuspect): boolean {
  const combined = `${suspect.name} ${suspect.role}`;
  return /(أميرة|سارة|ندى|رانيا|سمر|إيمان|سعاد|طنط|ليلى|نور|دينا|نجاة|ياسمين|نادين|سلمى|فاطمة|مريم|هبة|منى|منة|آية|هدى|سيدة|امرأة|زوجة|بنت|أخت|خبيرة|مديرة|محامية|تاجرة|طالبة|ناقدة|جارة|وصيفة|مصممة|حارسة)/.test(
    combined,
  );
}

function overlapsWords(question: string, text: string): boolean {
  const tokens = question
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  return tokens.some((token) => text.includes(token));
}

function detectQuestionTopic(
  question: string,
  suspect: CaseSuspect,
): QuestionTopic {
  const q = question.toLowerCase();

  if (/(مخبي|تخبي|سر|حقيقة|حقيقه|كدب|بتكدب|اعترف|خايف|متوتر)/.test(q)) {
    return 'secret_pressure';
  }
  if (
    /(دليل|أدلة|ادلة|كاميرا|بصمة|بصمه|ورق|شمع|مفتاح|منوم|عصير|لوحة|لوحه|صك|جلباب|جلابية|زرار|عقد|توقيع|روج|منديل|علبة|فيديو|كوباية|كوبيات|إزاز|ازاز|بلاستيك)/.test(
      q,
    )
  ) {
    return 'evidence_clue';
  }
  if (
    overlapsWords(q, suspect.secret) ||
    /(عملت|حصل|في النص|قبل ما|بعد ما|رجعت|رجع|دخلت|دخل|نزلت|نزل|طلعت|طلع|خرجت|شنطة|شنطت|تليفون|سلك|موتور)/.test(
      q,
    )
  ) {
    return 'action_movement';
  }
  if (
    /(فين|وقت|ساعة|ساعه|كنت|حجة|حجه|الغياب|موجود|امتى|متى|شهد|معاك)/.test(q)
  ) {
    return 'alibi_time';
  }
  if (/(خلاف|فلوس|دين|ديون|مصلحة|مصلحه|دافع|كره|مشاكل|مشكلة|مرتبط|حساب)/.test(q)) {
    return 'motive_conflict';
  }
  if (/(شك|مين|تتهم|غيرك|تفتكر|عملها)/.test(q)) {
    return 'suspicion_others';
  }
  return 'general';
}

/**
 * Generates an in-character, 1st-person Egyptian Arabic reply when running without an LLM API.
 * Never pastes 3rd-person narrator notes verbatim into dialogue.
 */
export function generateOfflineSuspectReply(params: {
  caseData: GeneratedCase;
  suspect: CaseSuspect;
  question: string;
  historyForSuspect: InterrogationMessage[];
}): OfflineReplyResult {
  const { caseData, suspect, question, historyForSuspect } = params;
  const topic = detectQuestionTopic(question, suspect);
  const repeatCount = historyForSuspect.length;
  const fem = isFemaleSuspect(suspect);

  const honestWord = fem ? 'صريحة' : 'صريح';
  const innocentWord = fem ? 'بريئة' : 'بريء';
  const sureWord = fem ? 'متأكدة' : 'متأكد';

  const historicalPrefix =
    caseData.category === 'real_old'
      ? `حسب وقائع الواقعة اللي حصلت في ${caseData.settingLabel}: `
      : '';

  if (suspect.isCulprit) {
    switch (topic) {
      case 'alibi_time':
        if (repeatCount === 0) {
          return {
            answer: `${historicalPrefix}أنا ${sureWord} من مكاني بالظبط وقتها: ${suspect.alibi} والكل شايفني ومش معقول أسيب مكاني عشان حاجة زي دي.`,
            expression: 'confident',
          };
        }
        return {
          answer: `ما أنا قولتلكم بالفعل إني ${suspect.alibi}! وبلاش تربطوا أي لخبطة حصلت في التوقيت بيا — الدنيا كانت زحمة وكل واحد بيتحرك في حتة ومحدش مركز في الدقيقة.`,
          expression: 'nervous',
        };

      case 'action_movement':
        return {
          answer: `${historicalPrefix}ما عملتش أي حاجة مريبة! حركتي كانت طبيعية جداً وقتها (${suspect.alibi})، ومحدش شافني بقرب من المكان اللي بتتكلموا عنه.`,
          expression: 'nervous',
        };

      case 'evidence_clue': {
        const matchingClue =
          caseData.clues.find((c) => overlapsWords(question, `${c.title} ${c.description}`)) ??
          caseData.clues[0];
        return {
          answer: `${historicalPrefix}بالنسبة لـ "${matchingClue?.title ?? 'الدليل ده'}": ${matchingClue?.innocentExplanation ?? 'ده مجرد صدفة مالهاش علاقة بيا'}! وأنا أصلاً ما كنتش قريب من الحتة دي في الوقت اللي بتقولوا عليه.`,
          expression: 'nervous',
        };
      }

      case 'motive_conflict':
        return {
          answer: `حتى لو فيه كلام عن (${suspect.motive})، ده موضوع قديم وعادي بين الناس! مستحيل أمد إيدي أو أرتكب جريمة عشان سبب زي ده.`,
          expression: 'confident',
        };

      case 'secret_pressure':
        return {
          answer: `أنا مش مخبي حاجة ليها علاقة بالجريمة! كلامي واضح من الأول، ومش هسمح لحد يشكك في وجودي وقتها (${suspect.alibi}).`,
          expression: 'shocked',
        };

      case 'suspicion_others': {
        const other = caseData.suspects.find((s) => s.id !== suspect.id);
        return {
          answer: `بصراحة لو بتدوروا صح، اسألوا ${other ? `${other.name} (${other.role})` : 'باقي الموجودين'} أحسن، لأن تحركاته قبل الواقعة كانت غريبة أكتر بكتير مني.`,
          expression: 'confident',
        };
      }

      case 'general':
      default:
        return {
          answer:
            repeatCount === 0
              ? `${historicalPrefix}أنا تحت أمركم وماليش أي ذنب. زي ما وضحتلكم: ${suspect.alibi}، ومفيش عندي أي حاجة أخبيها.`
              : `أنا جاوبت قبل كده إني ${suspect.alibi}، وأنا ${innocentWord} تماماً من التهمة دي.`,
          expression: repeatCount > 1 ? 'nervous' : 'neutral',
        };
    }
  }

  // Innocent suspect: strictly truthful about the crime & facts
  switch (topic) {
    case 'alibi_time':
      return {
        answer: `${historicalPrefix}بقولكم الحقيقة كاملة: ${suspect.alibi}، وتقدروا تسألوا أي حد كان قريب مني وقتها.`,
        expression: 'neutral',
      };

    case 'action_movement':
      return {
        answer: `${historicalPrefix}عشان أكون ${honestWord} معاكم بخصوص التفاصيل دي: (${suspect.secret}). ده اللي حصل مني فعلاً، بس والله ماليش أي يد في الجريمة!`,
        expression: 'nervous',
      };

    case 'motive_conflict':
      return {
        answer: `مش هنكر موضوع (${suspect.motive})، بس ده خلاف بسيط أو ظرف عادي جداً ومستحيل أعمل بسببه جريمة!`,
        expression: 'confident',
      };

    case 'evidence_clue': {
      const matchingClue =
        caseData.clues.find((c) => overlapsWords(question, `${c.title} ${c.description}`)) ??
        caseData.clues.find((c) => !c.isRedHerring) ??
        caseData.clues[0];
      return {
        answer: `${historicalPrefix}لو بتسألوا على "${matchingClue?.title ?? 'الدليل'}": ${matchingClue?.innocentExplanation ?? 'ما عنديش معلومة مؤكدة عنها'}، واللي متأكد منه إني ${suspect.alibi}.`,
        expression: 'neutral',
      };
    }

    case 'secret_pressure':
      return {
        answer: `بصراحة عشان أريح ضميري قدام التحقيق: (${suspect.secret}). ده كل اللي كنت متحرج أقوله في الأول، وماليش أي علاقة بالجريمة!`,
        expression: 'nervous',
      };

    case 'suspicion_others':
      return {
        answer: `ما أقدرش أتهم حد من غير دليل، بس خليكوا مركزين مع أي حد كلامه اتعارض مع "${caseData.clues[0]?.title ?? 'أدلة الملف'}".`,
        expression: 'neutral',
      };

    case 'general':
    default:
      if (repeatCount === 0) {
        return {
          answer: `${historicalPrefix}أنا ${suspect.name} (${suspect.role}) وبقول الحقيقة كاملة: ${suspect.alibi}. اسألني على أي تفصيلة وأنا هجاوبك بصراحة.`,
          expression: 'neutral',
        };
      }
      return {
        answer: `${historicalPrefix}زي ما قولتلكم، أنا ${suspect.alibi}، واللي عندي قولته بوضوح. لو عايزين تسألوا في دليل معين اسألوني مباشرة.`,
        expression: 'confident',
      };
  }
}
