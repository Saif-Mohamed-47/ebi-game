import type {
  CaseGenerationMeta,
  CaseGenerationMode,
  PublicCaseGenerationMeta,
  PublicCaseMode,
} from '@/types/cases';
import type { InterrogationReplyMode } from '@/types/game';

/**
 * Maps internal server-only generation modes to neutral client-safe values.
 */
export function toPublicCaseMode(
  mode: CaseGenerationMode | PublicCaseMode,
): PublicCaseMode {
  if (mode === 'historical_direct' || mode === 'historical') {
    return 'historical';
  }
  if (mode === 'offline_fallback' || mode === 'fallback') {
    return 'fallback';
  }
  return 'ai';
}

/**
 * Explicit allow-list projection for client-facing `generationMeta`.
 * Never spreads internal fields (`diagnostics`, `softWarnings`, `attemptKinds`, `infraRetries`, provider/model names).
 */
export function toPublicGenerationMeta(
  meta: CaseGenerationMeta | PublicCaseGenerationMeta,
): PublicCaseGenerationMeta {
  const verifiedByAi = Boolean(meta.verifiedByAi);
  return {
    mode: toPublicCaseMode(meta.mode),
    verifiedByAi,
    verifierConclusion: verifiedByAi
      ? 'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.'
      : '',
    attempts: meta.attempts,
    cached: meta.cached,
    ...(meta.fallbackReason !== undefined
      ? { fallbackReason: meta.fallbackReason }
      : {}),
    ...(meta.failureReason ? { failureReason: meta.failureReason } : {}),
    ...(meta.caseGen ? { caseGen: meta.caseGen } : {}),
    generatedAt: meta.generatedAt,
  };
}

/**
 * Maps any legacy or internal interrogation reply mode to `'ai' | 'scripted'`.
 */
export function toPublicReplyMode(
  mode: string | InterrogationReplyMode | undefined,
): InterrogationReplyMode {
  if (mode === 'ai' || mode === 'ai_gemini' || mode === 'ai_groq') {
    return 'ai';
  }
  return 'scripted';
}
