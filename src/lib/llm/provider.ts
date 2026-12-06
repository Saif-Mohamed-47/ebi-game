import { toFriendlyArabicAiError } from '@/lib/security/error-messages';

export type LlmProviderName = 'gemini' | 'groq';

export type AiFailureKind =
  | 'ok'
  | '429_rate_limit'
  | 'timeout'
  | 'invalid_json'
  | 'truncated_output'
  | 'http_error'
  | 'network_error';

export interface AiAttemptDiagnostic {
  provider: LlmProviderName;
  model: string;
  attempt: number;
  statusCode?: number;
  failureKind: AiFailureKind;
  quotaHard?: boolean;
  durationMs: number;
  outputChars?: number;
  error?: string;
}

export interface LlmJsonCallOptions {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
  maxModelFallbacks?: number;
  baseBackoffMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  /** Internal diagnostic collector populated per attempt */
  diagnosticsOut?: AiAttemptDiagnostic[];
  /**
   * Absolute epoch-ms deadline for the WHOLE call (all models, retries and providers).
   * Each HTTP attempt is capped at `deadlineAt - now - 500ms`, and no attempt starts
   * with < 1.5s remaining. Fallback models / providers never start with < 5s remaining.
   */
  deadlineAt?: number;
  /** Shared per-request abort signal; aborting cancels any in-flight fetch. */
  signal?: AbortSignal;
}

export interface LlmJsonCallResult<T> {
  data: T;
  provider: LlmProviderName;
  model?: string;
  durationMs?: number;
}

export interface AiReadinessResult {
  ready: boolean;
  status: 'ok' | 'fallback_ready' | 'unavailable';
  activeProvider: LlmProviderName | null;
  activeModel?: string | null;
  messageAr: string;
  failureReason?: string;
  diagnostics?: AiAttemptDiagnostic[];
  checkedAt: number;
}

export const DEFAULT_ATTEMPT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_BACKOFF_MS = 700;
const HEALTH_CACHE_TTL_MS = 90_000;
const HEALTH_PING_TIMEOUT_MS = 2_500;
const HEALTH_OVERALL_CAP_MS = 3_000;

export function deriveFailoverBudgetMs(params: {
  timeoutMs: number;
  hasFallback: boolean;
}): number | undefined {
  if (!params.hasFallback) return undefined;
  return Math.min(9_000, Math.max(4_000, Math.floor(params.timeoutMs * 0.5)));
}
/** No HTTP attempt starts with less than this remaining before `deadlineAt`. */
export const DEADLINE_MIN_ATTEMPT_MS = 1_500;
/** No fallback model / provider starts with less than this remaining. */
export const DEADLINE_MIN_FALLBACK_MS = 5_000;
const DEADLINE_SAFETY_MARGIN_MS = 500;

export function remainingBeforeDeadline(deadlineAt?: number): number {
  return deadlineAt === undefined ? Number.POSITIVE_INFINITY : deadlineAt - Date.now();
}

function isDeadlineBlocked(options: { deadlineAt?: number; signal?: AbortSignal }): boolean {
  return (
    Boolean(options.signal?.aborted) ||
    remainingBeforeDeadline(options.deadlineAt) < DEADLINE_MIN_ATTEMPT_MS
  );
}

/** Effective per-attempt timeout clipped to the absolute deadline. */
export function computeAttemptTimeoutMs(options: {
  timeoutMs?: number;
  deadlineAt?: number;
}): number {
  const base = options.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const rem = remainingBeforeDeadline(options.deadlineAt);
  if (!Number.isFinite(rem)) return base;
  return Math.max(1, Math.min(base, rem - DEADLINE_SAFETY_MARGIN_MS));
}

/** Creates a per-attempt AbortController linked to the shared request signal. */
function createLinkedAbort(
  timeoutMs: number,
  parent?: AbortSignal,
): { controller: AbortController; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  return {
    controller,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

const globalForHealth = globalThis as unknown as {
  __ebiAiHealthCache?: AiReadinessResult;
  __ebiAiHealthRefreshing?: Promise<AiReadinessResult>;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function extractJsonFromText<T>(rawText: string): T {
  const trimmed = rawText.trim();
  // Strip optional ```json ... ``` fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const tryParse = (input: string): T | null => {
    try {
      return JSON.parse(input) as T;
    } catch {
      const sanitized = input
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
      try {
        return JSON.parse(sanitized) as T;
      } catch {
        return null;
      }
    }
  };

  const direct = tryParse(candidate);
  if (direct !== null) return direct;

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const sliced = tryParse(candidate.slice(start, end + 1));
    if (sliced !== null) return sliced;
  }

  throw new Error('Model response did not contain valid JSON.');
}

export function getAvailableProviders(): LlmProviderName[] {
  const preferred =
    process.env.LLM_PROVIDER?.trim().toLowerCase() === 'groq'
      ? 'groq'
      : 'gemini';
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim());

  const list: LlmProviderName[] = [];
  if (preferred === 'gemini') {
    if (hasGemini) list.push('gemini');
    if (hasGroq) list.push('groq');
  } else {
    if (hasGroq) list.push('groq');
    if (hasGemini) list.push('gemini');
  }
  return list;
}

export function isRetryableHttpStatus(status?: number): boolean {
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

export function computeBackoffDelayMs(
  retryIndex: number,
  baseBackoffMs: number = DEFAULT_BASE_BACKOFF_MS,
): number {
  const exp = baseBackoffMs * Math.pow(2, retryIndex);
  return Math.min(6000, exp);
}

function classifyAndLogAttempt(
  diag: AiAttemptDiagnostic,
  diagnosticsOut?: AiAttemptDiagnostic[],
): void {
  diagnosticsOut?.push(diag);
  const summary = `[EBI LLM Attempt] provider=${diag.provider} model=${diag.model} attempt=${diag.attempt} status=${diag.statusCode ?? '-'} kind=${diag.failureKind} durationMs=${diag.durationMs}${diag.error ? ` detail=${diag.error}` : ''}`;
  if (diag.failureKind === 'ok') {
    console.info(summary);
  } else {
    console.warn(summary);
  }
}

async function runWithBackoffRetries<T>(
  operation: (attemptIndex: number) => Promise<{
    data?: T;
    retryable?: boolean;
    hardProjectQuota?: boolean;
    errorMessage?: string;
    status?: number;
    failureKind?: AiFailureKind;
    outputChars?: number;
  }>,
  options: {
    provider: LlmProviderName;
    model: string;
    maxRetries: number;
    baseBackoffMs: number;
    sleepFn: (ms: number) => Promise<void>;
    budgetMs?: number;
    startedAt?: number;
    diagnosticsOut?: AiAttemptDiagnostic[];
    deadlineAt?: number;
    signal?: AbortSignal;
  },
): Promise<{
  data?: T;
  errorMessage?: string;
  hadRetryableFailure?: boolean;
  hardProjectQuota?: boolean;
}> {
  let lastError = 'LLM request failed.';
  let hadRetryableFailure = false;
  let hardProjectQuota = false;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    if (isDeadlineBlocked(options)) {
      lastError = `${options.provider} request timed out: request deadline reached before attempt (${options.model})`;
      hadRetryableFailure = true;
      break;
    }
    if (
      attempt > 0 &&
      options.budgetMs !== undefined &&
      options.startedAt !== undefined &&
      Date.now() - options.startedAt >= options.budgetMs
    ) {
      break;
    }

    const attemptStart = Date.now();
    try {
      const outcome = await operation(attempt + 1);
      const durationMs = Date.now() - attemptStart;
      if (outcome.data !== undefined) {
        classifyAndLogAttempt(
          {
            provider: options.provider,
            model: options.model,
            attempt: attempt + 1,
            statusCode: outcome.status ?? 200,
            failureKind: 'ok',
            durationMs,
            ...(outcome.outputChars !== undefined
              ? { outputChars: outcome.outputChars }
              : {}),
          },
          options.diagnosticsOut,
        );
        return { data: outcome.data };
      }
      lastError = outcome.errorMessage ?? lastError;
      classifyAndLogAttempt(
        {
          provider: options.provider,
          model: options.model,
          attempt: attempt + 1,
          statusCode: outcome.status,
          failureKind:
            outcome.failureKind ??
            (outcome.status === 429 ? '429_rate_limit' : 'http_error'),
          ...(outcome.hardProjectQuota ? { quotaHard: true } : {}),
          durationMs,
          ...(outcome.outputChars !== undefined
            ? { outputChars: outcome.outputChars }
            : {}),
          error: lastError,
        },
        options.diagnosticsOut,
      );
      if (!outcome.retryable || attempt === options.maxRetries) {
        hadRetryableFailure = Boolean(outcome.retryable);
        hardProjectQuota = Boolean(outcome.hardProjectQuota);
        break;
      }
      hadRetryableFailure = true;
    } catch (err) {
      const durationMs = Date.now() - attemptStart;
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout =
        (err instanceof Error && err.name === 'AbortError') ||
        msg.toLowerCase().includes('timeout') ||
        msg.toLowerCase().includes('aborted');
      const isInvalidJson =
        err instanceof SyntaxError ||
        msg.includes('did not contain valid JSON') ||
        msg.includes('JSON');
      const failureKind: AiFailureKind = isTimeout
        ? 'timeout'
        : isInvalidJson
          ? 'invalid_json'
          : 'network_error';
      const isTransientNetwork =
        isInvalidJson ||
        msg.toLowerCase().includes('fetch') ||
        msg.toLowerCase().includes('network') ||
        msg.includes('503') ||
        msg.includes('429');
      lastError = isTimeout
        ? `${options.provider} request timed out after ${durationMs}ms (${options.model})`
        : msg;

      classifyAndLogAttempt(
        {
          provider: options.provider,
          model: options.model,
          attempt: attempt + 1,
          failureKind,
          durationMs,
          error: lastError,
        },
        options.diagnosticsOut,
      );

      // Avoid burning another 20s retrying a hung/timed-out attempt on the same model
      if (isTimeout || !isTransientNetwork || attempt === options.maxRetries) {
        hadRetryableFailure = isTimeout || isTransientNetwork;
        break;
      }
      hadRetryableFailure = true;
    }

    const waitMs = computeBackoffDelayMs(attempt, options.baseBackoffMs);
    if (
      remainingBeforeDeadline(options.deadlineAt) - waitMs < DEADLINE_MIN_ATTEMPT_MS ||
      options.signal?.aborted
    ) {
      break;
    }
    await options.sleepFn(waitMs);
  }

  return { errorMessage: lastError, hadRetryableFailure, hardProjectQuota };
}

function buildGeminiGenerationConfig(
  model: string,
  options: LlmJsonCallOptions,
): Record<string, unknown> {
  const baseConfig: Record<string, unknown> = {
    temperature: options.temperature ?? 0.7,
    maxOutputTokens: Math.max(options.maxTokens ?? 4096, 128),
    responseMimeType: 'application/json',
  };
  // Disable hidden thinking overhead on Gemini 3 Flash thinking models (~2x faster);
  // never send thinkingConfig to *-lite models which reject it with 400 INVALID_ARGUMENT.
  if (/gemini-3(?:\.\d+)?-flash(?!-lite)/i.test(model)) {
    baseConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  return baseConfig;
}

async function callGeminiSingleAttempt<T>(
  model: string,
  apiKey: string,
  options: LlmJsonCallOptions,
): Promise<{
  data?: T;
  retryable?: boolean;
  hardProjectQuota?: boolean;
  errorMessage?: string;
  status?: number;
  failureKind?: AiFailureKind;
  outputChars?: number;
}> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const { controller, dispose } = createLinkedAbort(
    computeAttemptTimeoutMs(options),
    options.signal,
  );

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: options.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: options.userPrompt }],
          },
        ],
        generationConfig: buildGeminiGenerationConfig(model, options),
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const isHardProjectQuota =
        res.status === 429 && /limit:\s*0\b/i.test(errText);
      const isHardModelQuota =
        res.status === 429 &&
        /(exceeded your current quota|free_tier_requests)/i.test(errText);
      return {
        status: res.status,
        failureKind: res.status === 429 ? '429_rate_limit' : 'http_error',
        retryable: !isHardProjectQuota && !isHardModelQuota && isRetryableHttpStatus(res.status),
        hardProjectQuota: isHardProjectQuota,
        errorMessage: `Gemini HTTP ${res.status} (${model}): ${errText.slice(0, 220)}`,
      };
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const candidate0 = json.candidates?.[0];
    const finishReason = candidate0?.finishReason;
    const text = candidate0?.content?.parts?.[0]?.text;
    const outputChars = text?.length ?? 0;

    if (finishReason === 'MAX_TOKENS') {
      return {
        status: 200,
        failureKind: 'truncated_output',
        retryable: false,
        outputChars,
        errorMessage: `Gemini output truncated at MAX_TOKENS (received ${outputChars} chars).`,
      };
    }

    if (!text) {
      return {
        status: 200,
        failureKind: 'invalid_json',
        retryable: true,
        outputChars: 0,
        errorMessage: 'Gemini returned an empty response.',
      };
    }
    return { status: 200, outputChars, data: extractJsonFromText<T>(text) };
  } finally {
    dispose();
  }
}

async function callGeminiJson<T>(
  options: LlmJsonCallOptions,
  hasFallbackProvider: boolean = false,
): Promise<{ data: T; model: string }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }

  const configured = process.env.GEMINI_MODEL?.trim();
  const allCandidateModels = Array.from(
    new Set(
      [
        configured,
        'gemini-3.5-flash-lite',
        'gemini-3-flash-preview',
        'gemini-3.1-flash-lite',
      ].filter((m): m is string => Boolean(m)),
    ),
  );
  const candidateModels =
    typeof options.maxModelFallbacks === 'number'
      ? allCandidateModels.slice(0, 1 + Math.max(0, options.maxModelFallbacks))
      : allCandidateModels;

  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const providerStartedAt = Date.now();
  const budgetMs = deriveFailoverBudgetMs({
    timeoutMs: options.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS,
    hasFallback: hasFallbackProvider,
  });

  let lastErr = 'Gemini request failed.';
  for (let idx = 0; idx < candidateModels.length; idx += 1) {
    if (
      idx > 0 &&
      (remainingBeforeDeadline(options.deadlineAt) < DEADLINE_MIN_FALLBACK_MS ||
        options.signal?.aborted)
    ) {
      break;
    }
    if (
      idx > 0 &&
      budgetMs !== undefined &&
      Date.now() - providerStartedAt >= budgetMs
    ) {
      break;
    }
    const model = candidateModels[idx];
    // Retry primary model with exponential backoff; secondary Gemini models get a fast single try
    const modelRetries = idx === 0 ? maxRetries : 0;
    const result = await runWithBackoffRetries<T>(
      () => callGeminiSingleAttempt<T>(model, apiKey, options),
      {
        provider: 'gemini',
        model,
        maxRetries: modelRetries,
        baseBackoffMs,
        sleepFn,
        budgetMs,
        startedAt: providerStartedAt,
        diagnosticsOut: options.diagnosticsOut,
        deadlineAt: options.deadlineAt,
        signal: options.signal,
      },
    );

    if (result.data !== undefined) {
      return { data: result.data, model };
    }
    lastErr = result.errorMessage ?? lastErr;
    console.warn(`[EBI Gemini] model "${model}" failed: ${lastErr}`);
    if (result.hardProjectQuota) {
      break;
    }
  }

  throw new Error(lastErr);
}

async function callGroqSingleAttempt<T>(
  model: string,
  apiKey: string,
  options: LlmJsonCallOptions,
): Promise<{
  data?: T;
  retryable?: boolean;
  errorMessage?: string;
  status?: number;
  failureKind?: AiFailureKind;
  outputChars?: number;
}> {
  const { controller, dispose } = createLinkedAbort(
    computeAttemptTimeoutMs(options),
    options.signal,
  );

  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: options.temperature ?? 0.7,
        max_tokens: options.maxTokens ?? 4096,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: options.systemPrompt },
          { role: 'user', content: options.userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        status: res.status,
        failureKind: res.status === 429 ? '429_rate_limit' : 'http_error',
        retryable: isRetryableHttpStatus(res.status),
        errorMessage: `Groq HTTP ${res.status} (${model}): ${errText.slice(0, 200)}`,
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const text = json.choices?.[0]?.message?.content;
    if (!text) {
      return {
        status: 200,
        failureKind: 'invalid_json',
        retryable: true,
        errorMessage: 'Groq returned an empty response.',
      };
    }
    return { status: 200, data: extractJsonFromText<T>(text) };
  } finally {
    dispose();
  }
}

async function callGroqJson<T>(
  options: LlmJsonCallOptions,
): Promise<{ data: T; model: string }> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  const model = process.env.GROQ_MODEL?.trim() || 'llama-3.3-70b-versatile';
  const result = await runWithBackoffRetries<T>(
    () => callGroqSingleAttempt<T>(model, apiKey, options),
    {
      provider: 'groq',
      model,
      maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
      baseBackoffMs: options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS,
      sleepFn: options.sleepFn ?? defaultSleep,
      diagnosticsOut: options.diagnosticsOut,
      deadlineAt: options.deadlineAt,
      signal: options.signal,
    },
  );

  if (result.data !== undefined) {
    return { data: result.data, model };
  }
  throw new Error(result.errorMessage ?? 'Groq request failed.');
}

/**
 * Calls the configured free-tier LLM provider (Gemini or Groq) for JSON output
 * with exponential-backoff retries, 20s per-attempt timeout, attempt diagnostics logging,
 * and automatic failover to the secondary provider if configured.
 */
export async function callLlmJson<T>(
  options: LlmJsonCallOptions,
): Promise<LlmJsonCallResult<T>> {
  const providers = getAvailableProviders();
  if (providers.length === 0) {
    throw new Error('NO_LLM_KEYS');
  }

  const totalStart = Date.now();
  let lastError: unknown = null;
  for (let i = 0; i < providers.length; i += 1) {
    const provider = providers[i];
    const hasFallbackProvider = i < providers.length - 1;
    if (
      i > 0 &&
      (remainingBeforeDeadline(options.deadlineAt) < DEADLINE_MIN_FALLBACK_MS ||
        options.signal?.aborted)
    ) {
      console.warn(
        `[EBI LLM] skipping fallback provider=${provider}: remaining deadline < ${DEADLINE_MIN_FALLBACK_MS}ms`,
      );
      break;
    }
    try {
      const out =
        provider === 'gemini'
          ? await callGeminiJson<T>(options, hasFallbackProvider)
          : await callGroqJson<T>(options);
      return {
        data: out.data,
        provider,
        model: out.model,
        durationMs: Date.now() - totalStart,
      };
    } catch (err) {
      console.warn(`[EBI LLM] ${provider} failed after retries:`, err);
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('All configured LLM providers failed.');
}

async function probeAiReadinessNow(options?: {
  timeoutMs?: number;
}): Promise<AiReadinessResult> {
  const now = Date.now();
  const providers = getAvailableProviders();
  if (providers.length === 0) {
    const failureReason =
      'Neither GEMINI_API_KEY nor GROQ_API_KEY is configured in environment variables.';
    console.warn(`[EBI AI Health] Unavailable: ${failureReason}`);
    const result: AiReadinessResult = {
      ready: false,
      status: 'unavailable',
      activeProvider: null,
      activeModel: null,
      messageAr:
        'مفاتيح الذكاء الاصطناعي مش متفعلة حالياً — تقدروا تلعبوا بقضية احتياطية جاهزة فوراً.',
      failureReason,
      diagnostics: [],
      checkedAt: now,
    };
    globalForHealth.__ebiAiHealthCache = result;
    return result;
  }

  const pingTimeout = Math.min(
    options?.timeoutMs ?? HEALTH_PING_TIMEOUT_MS,
    HEALTH_OVERALL_CAP_MS,
  );
  const deadlineAt = now + HEALTH_OVERALL_CAP_MS;
  const diagnostics: AiAttemptDiagnostic[] = [];
  const providerErrors: string[] = [];
  let lastErr: unknown = null;

  for (let i = 0; i < providers.length; i += 1) {
    const rem = deadlineAt - Date.now();
    if (i > 0 && rem < 1_000) {
      break;
    }
    const provider = providers[i];
    try {
      const pingOpts: LlmJsonCallOptions = {
        systemPrompt: 'Return {"ok":true} as JSON only.',
        userPrompt: '{"ping":1}',
        temperature: 0,
        maxTokens: 256,
        timeoutMs: Math.max(1, Math.min(pingTimeout, rem)),
        maxRetries: 0,
        maxModelFallbacks: 0,
        deadlineAt,
        diagnosticsOut: diagnostics,
      };
      const out =
        provider === 'gemini'
          ? await callGeminiJson<{ ok?: boolean }>(pingOpts, false)
          : await callGroqJson<{ ok?: boolean }>(pingOpts);

      const result: AiReadinessResult = {
        ready: true,
        status: i === 0 ? 'ok' : 'fallback_ready',
        activeProvider: provider,
        activeModel: out.model,
        messageAr:
          i === 0
            ? 'خدمة الذكاء الاصطناعي جاهزة.'
            : 'خدمة الذكاء الاصطناعي جاهزة عبر المسار البديل.',
        diagnostics,
        checkedAt: Date.now(),
      };
      globalForHealth.__ebiAiHealthCache = result;
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[EBI AI Health] provider="${provider}" failed:`, msg);
      providerErrors.push(`${provider}: ${msg}`);
      lastErr = err;
    }
  }

  const unavailableReason =
    providerErrors.join(' | ') ||
    (lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'unknown'));
  console.warn(
    `[EBI AI Health] Unavailable after checking [${providers.join(', ')}]: ${unavailableReason}`,
  );
  const unavailable: AiReadinessResult = {
    ready: false,
    status: 'unavailable',
    activeProvider: null,
    activeModel: null,
    messageAr: toFriendlyArabicAiError(lastErr),
    failureReason: unavailableReason,
    diagnostics,
    checkedAt: Date.now(),
  };
  globalForHealth.__ebiAiHealthCache = unavailable;
  return unavailable;
}

/**
 * Cache-first + stale-while-revalidate AI readiness check (90s TTL, 1 model, 3s cap).
 */
export async function checkAiReadiness(options?: {
  forceRefresh?: boolean;
  timeoutMs?: number;
}): Promise<AiReadinessResult> {
  const now = Date.now();
  const cached = globalForHealth.__ebiAiHealthCache;
  if (cached) {
    const isFresh = now - cached.checkedAt < HEALTH_CACHE_TTL_MS;
    if (isFresh) {
      return cached;
    }
    if (!options?.forceRefresh) {
      if (!globalForHealth.__ebiAiHealthRefreshing) {
        globalForHealth.__ebiAiHealthRefreshing = probeAiReadinessNow(options).finally(
          () => {
            globalForHealth.__ebiAiHealthRefreshing = undefined;
          },
        );
      }
      return cached;
    }
  }

  if (globalForHealth.__ebiAiHealthRefreshing) {
    return globalForHealth.__ebiAiHealthRefreshing;
  }

  const pending = probeAiReadinessNow(options).finally(() => {
    globalForHealth.__ebiAiHealthRefreshing = undefined;
  });
  globalForHealth.__ebiAiHealthRefreshing = pending;
  return pending;
}

export function resetAiHealthCacheForTests(): void {
  globalForHealth.__ebiAiHealthCache = undefined;
  globalForHealth.__ebiAiHealthRefreshing = undefined;
}
