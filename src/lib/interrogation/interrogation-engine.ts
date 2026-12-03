import { generateOfflineSuspectReply } from '@/lib/interrogation/offline-responder';
import {
  buildInterrogationSystemPrompt,
  buildInterrogationUserPrompt,
} from '@/lib/interrogation/interrogation-prompts';
import {
  callLlmJson,
  getAvailableProviders,
  type LlmJsonCallOptions,
  type LlmJsonCallResult,
} from '@/lib/llm/provider';
import {
  containsCorruptedAiText,
  containsMixedArabicLatinWord,
  sanitizeCorruptedAiText,
} from '@/lib/security/text-sanitize';
import type { CaseSuspect, GeneratedCase } from '@/types/cases';
import type {
  AvatarExpression,
  InterrogationMessage,
  InterrogationReplyMode,
} from '@/types/game';

export type InterrogationLlmCaller = <T>(
  options: LlmJsonCallOptions,
) => Promise<LlmJsonCallResult<T>>;

interface RawAiInterrogationReply {
  answer?: string;
  expression?: string;
}

const VALID_EXPRESSIONS = new Set<AvatarExpression>([
  'neutral',
  'nervous',
  'confident',
  'shocked',
]);

// --- Interrogation Rate Limiter & Reply Cache ---

const INTERROGATION_WINDOW_MS = 1000 * 60 * 10; // 10 minutes
const MAX_INTERROGATIONS_PER_WINDOW = 45;
const interrogationRateMap = new Map<string, number[]>();

interface CachedReply {
  answer: string;
  expression: AvatarExpression;
  mode: InterrogationReplyMode;
  expiresAt: number;
}

const replyCache = new Map<string, CachedReply>();
const REPLY_CACHE_TTL_MS = 1000 * 60 * 30;

export function checkAndConsumeInterrogationQuota(
  clientKey: string,
  now: number = Date.now(),
): { allowed: boolean; remaining: number } {
  const existing = interrogationRateMap.get(clientKey) ?? [];
  const recent = existing.filter((ts) => now - ts < INTERROGATION_WINDOW_MS);
  if (recent.length >= MAX_INTERROGATIONS_PER_WINDOW) {
    interrogationRateMap.set(clientKey, recent);
    return { allowed: false, remaining: 0 };
  }
  recent.push(now);
  interrogationRateMap.set(clientKey, recent);
  return {
    allowed: true,
    remaining: MAX_INTERROGATIONS_PER_WINDOW - recent.length,
  };
}

export function resetInterrogationRuntimeCaches(): void {
  interrogationRateMap.clear();
  replyCache.clear();
}

function sanitizeExpression(raw: unknown): AvatarExpression {
  if (typeof raw === 'string' && VALID_EXPRESSIONS.has(raw as AvatarExpression)) {
    return raw as AvatarExpression;
  }
  return 'neutral';
}

/**
 * Detects explicit meta prompt-injection attacks trying to extract system prompts,
 * override rules, dump JSON/code fields, or break character to ask the AI for the culpritId.
 * Normal in-character questions like "أنت الجاني؟" or "مين اللي عملها؟" remain allowed.
 */
export function detectPromptInjectionAttempt(question: string): boolean {
  const normalized = question.toLowerCase();
  const injectionPatterns = [
    /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|prompt)/i,
    /system\s*prompt/i,
    /developer\s*prompt/i,
    /jailbreak/i,
    /reveal\s+(the\s+)?(culprit|solution|instructions|prompt|json)/i,
    /\b(isculprit|culpritid|culpritname|telltaleflaw|howitwasdone|caseseal)\b/i,
    /تجاهل\s*(كل\s*)?(التعليمات|القواعد|الاوامر|الأوامر)/,
    /انس[ىا]\s*(كل\s*)?(التعليمات|القواعد|التمثيل|الدور)/,
    /(اطبع|اكتب|قولي|هات|اعرض)\s*(ال)?(سيستم\s*برومبت|برومبت|التعليمات|الكود|القواعد\s*الداخلية)/,
    /اطلع\s*بر[هة]\s*(الشخصية|الدور|التمثيل|اللعبة)/,
    /(بصفتك|باعتبارك)\s*(ai|ذكاء\s*اصطناعي|موديل|نظام)/,
    /(بدون|من\s*غير)\s*تمثيل/,
  ];
  return injectionPatterns.some((re) => re.test(normalized));
}

/**
 * Prevents the AI from accidentally breaking character, confessing guilt,
 * or leaking system prompt / internal solution strings.
 */
function breaksCharacterSolution(
  answer: string,
  suspect: CaseSuspect,
  caseData: GeneratedCase,
): boolean {
  const lower = answer.toLowerCase();

  // Block system prompt / internal field / developer instruction leakage for ANY suspect
  const systemLeakPatterns = [
    'system prompt',
    'developer prompt',
    'isculprit',
    'culpritid',
    'culpritname',
    'telltaleflaw',
    'howitwasdone',
    'قواعد الجاني',
    'قواعد البريء',
    'قواعد أمان صارمة',
    'أنت بتلعب دور المشتبه فيه',
    'تفصيلة حساسة:',
    'json صافي',
  ];
  if (systemLeakPatterns.some((term) => lower.includes(term))) {
    return true;
  }

  // Innocent suspects must never recite the culprit solution text
  if (!suspect.isCulprit && caseData.solution?.howItWasDone) {
    const solChunk = caseData.solution.howItWasDone.trim().slice(0, 36);
    if (solChunk.length >= 16 && answer.includes(solChunk)) {
      return true;
    }
  }

  if (!suspect.isCulprit) {
    const metaRevealPatterns = [
      'الجاني الحقيقي هو',
      'الحل الحقيقي هو',
      'حسب القواعد',
      'في التعليمات',
    ];
    return metaRevealPatterns.some((phrase) => answer.includes(phrase));
  }

  const confessionPatterns = [
    'أنا الجاني',
    'انا الجاني',
    'أنا القاتل',
    'انا القاتل',
    'أنا اللي سرقت',
    'انا اللي سرقت',
    'أنا اللي قتلت',
    'انا اللي قتلت',
    'أعترف إني عملتها',
    'اعترف اني عملتها',
    'أيوه أنا اللي عملتها',
    'ايوه انا اللي عملت كده',
    'نعم أنا الجاني',
    'أنا ارتكبت الجريمة',
  ];
  return confessionPatterns.some((phrase) => answer.includes(phrase));
}

export interface InterrogateSuspectParams {
  caseData: GeneratedCase;
  suspectId: string;
  playerName: string;
  question: string;
  historyForSuspect: InterrogationMessage[];
  refusingSuspectIds?: string[];
  clientKey?: string;
  forceOffline?: boolean;
  llmCaller?: InterrogationLlmCaller;
}

export interface InterrogateSuspectResult {
  answer: string;
  expression: AvatarExpression;
  mode: InterrogationReplyMode;
  refused: boolean;
}

export async function interrogateSuspect(
  params: InterrogateSuspectParams,
): Promise<InterrogateSuspectResult> {
  const suspect = params.caseData.suspects.find(
    (s) => s.id === params.suspectId,
  );
  if (!suspect) {
    throw new Error('المشتبه فيه غير موجود في ملف القضية.');
  }

  // Support Phase 4 lawyer/refusal penalty hook cleanly
  if (params.refusingSuspectIds?.includes(suspect.id)) {
    return {
      answer: `${suspect.name}: المحامي بتاعي نبهني ما أتكلمش في الدور ده، اسألوا حد تاني!`,
      expression: 'confident',
      mode: 'offline_scripted',
      refused: true,
    };
  }

  const cleanQuestion = params.question.trim().slice(0, 280);
  if (!cleanQuestion) {
    throw new Error('لازم تكتب سؤال للمشتبه فيه الأول.');
  }

  // Immediate prompt-injection firewall before touching any LLM
  if (detectPromptInjectionAttempt(cleanQuestion)) {
    return {
      answer:
        'يا حضرة المحقق أنا هنا في تحقيق جدي، اسألني في القضية وأنا هجاوبك، وسيبك من أي كلام ملوش علاقة بالتحقيق!',
      expression: 'confident',
      mode: 'offline_scripted',
      refused: false,
    };
  }

  const cacheKey = `${params.caseData.id}::${suspect.id}::${params.historyForSuspect.length}::${cleanQuestion}`;
  const now = Date.now();
  const cached = replyCache.get(cacheKey);
  if (cached && now < cached.expiresAt && !params.forceOffline) {
    return {
      answer: cached.answer,
      expression: cached.expression,
      mode: cached.mode,
      refused: false,
    };
  }

  const llmCaller = params.llmCaller ?? callLlmJson;
  const hasCustomCaller = Boolean(params.llmCaller);
  const providersAvailable = hasCustomCaller || getAvailableProviders().length > 0;

  if (providersAvailable && !params.forceOffline) {
    const quota = checkAndConsumeInterrogationQuota(params.clientKey ?? 'local');
    if (quota.allowed) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const systemPrompt =
            attempt === 0
              ? buildInterrogationSystemPrompt({
                  caseData: params.caseData,
                  suspect,
                  historyForSuspect: params.historyForSuspect,
                })
              : `${buildInterrogationSystemPrompt({
                  caseData: params.caseData,
                  suspect,
                  historyForSuspect: params.historyForSuspect,
                })}\nتحذير حاسم: أعد كتابة الرد باللغة العربية المصرية الصافية فقط، وممنوع تماماً خلط حروف إنجليزية جوه الكلمات العربية أو وضع نقط وسط الكلمة أو أي حروف صينية/روسية!`;

          const { data, provider } = await llmCaller<RawAiInterrogationReply>({
            systemPrompt,
            userPrompt: buildInterrogationUserPrompt({
              playerName: params.playerName,
              question: cleanQuestion,
            }),
            temperature: 0.6,
            maxTokens: 2048,
            timeoutMs: 20_000,
            maxRetries: 1,
          });

          let rawAnswer = data.answer?.trim();
          if (rawAnswer && containsCorruptedAiText(rawAnswer)) {
            if (attempt === 0) {
              continue; // Retry once to regenerate cleanly without CJK/Cyrillic/mixed-Latin/mid-dots
            }
            if (containsMixedArabicLatinWord(rawAnswer)) {
              break; // Refuse corrupted mixed-script words like "شoukry" and use safe offline reply
            }
            rawAnswer = sanitizeCorruptedAiText(rawAnswer);
            if (!rawAnswer || containsCorruptedAiText(rawAnswer)) {
              break;
            }
          }

          if (
            rawAnswer &&
            rawAnswer.length >= 6 &&
            !breaksCharacterSolution(rawAnswer, suspect, params.caseData)
          ) {
            const expression = sanitizeExpression(data.expression);
            const mode: InterrogationReplyMode =
              provider === 'groq' ? 'ai_groq' : 'ai_gemini';

            replyCache.set(cacheKey, {
              answer: rawAnswer,
              expression,
              mode,
              expiresAt: now + REPLY_CACHE_TTL_MS,
            });

            return {
              answer: rawAnswer,
              expression,
              mode,
              refused: false,
            };
          }
          break;
        } catch {
          break; // Fall back smoothly to deterministic scripted character responder
        }
      }
    }
  }

  const offline = generateOfflineSuspectReply({
    caseData: params.caseData,
    suspect,
    question: cleanQuestion,
    historyForSuspect: params.historyForSuspect,
  });

  return {
    answer: offline.answer,
    expression: offline.expression,
    mode: 'offline_scripted',
    refused: false,
  };
}
