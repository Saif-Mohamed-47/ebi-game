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
 * Prevents the AI from accidentally breaking character and directly confessing guilt.
 */
function breaksCharacterSolution(answer: string, suspect: CaseSuspect): boolean {
  if (!suspect.isCulprit) return false;
  const confessionPatterns = [
    'أنا الجاني',
    'أنا القاتل',
    'أنا اللي سرقت',
    'أعترف إني عملتها',
    'ايوه انا اللي عملت كده',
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
      try {
        const { data, provider } = await llmCaller<RawAiInterrogationReply>({
          systemPrompt: buildInterrogationSystemPrompt({
            caseData: params.caseData,
            suspect,
            historyForSuspect: params.historyForSuspect,
          }),
          userPrompt: buildInterrogationUserPrompt({
            playerName: params.playerName,
            question: cleanQuestion,
          }),
          temperature: 0.6,
          maxTokens: 2048,
        });

        const rawAnswer = data.answer?.trim();
        if (rawAnswer && !breaksCharacterSolution(rawAnswer, suspect)) {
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
      } catch {
        // Fall back smoothly to deterministic scripted character responder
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
