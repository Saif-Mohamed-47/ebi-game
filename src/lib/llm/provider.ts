import { toFriendlyArabicAiError } from '@/lib/security/error-messages';

export type LlmProviderName = 'gemini' | 'groq';

export interface LlmJsonCallOptions {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface LlmJsonCallResult<T> {
  data: T;
  provider: LlmProviderName;
}

export interface AiReadinessResult {
  ready: boolean;
  status: 'ok' | 'fallback_ready' | 'unavailable';
  activeProvider: LlmProviderName | null;
  messageAr: string;
  checkedAt: number;
}

export const DEFAULT_ATTEMPT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_BACKOFF_MS = 700;
const HEALTH_CACHE_TTL_MS = 25_000;

const globalForHealth = globalThis as unknown as {
  __ebiAiHealthCache?: AiReadinessResult;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function extractJsonFromText<T>(rawText: string): T {
  const trimmed = rawText.trim();
  // Strip optional ```json ... ``` fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1)) as T;
    }
    throw new Error('Model response did not contain valid JSON.');
  }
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

async function runWithBackoffRetries<T>(
  operation: () => Promise<{
    data?: T;
    retryable?: boolean;
    errorMessage?: string;
  }>,
  options: {
    maxRetries: number;
    baseBackoffMs: number;
    sleepFn: (ms: number) => Promise<void>;
  },
): Promise<{ data?: T; errorMessage?: string; hadRetryableFailure?: boolean }> {
  let lastError = 'LLM request failed.';
  let hadRetryableFailure = false;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    try {
      const outcome = await operation();
      if (outcome.data !== undefined) {
        return { data: outcome.data };
      }
      lastError = outcome.errorMessage ?? lastError;
      if (!outcome.retryable || attempt === options.maxRetries) {
        hadRetryableFailure = Boolean(outcome.retryable);
        break;
      }
      hadRetryableFailure = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeoutOrNetwork =
        err instanceof Error &&
        (err.name === 'AbortError' ||
          msg.toLowerCase().includes('timeout') ||
          msg.toLowerCase().includes('fetch') ||
          msg.toLowerCase().includes('network') ||
          msg.includes('503') ||
          msg.includes('429'));
      lastError = msg;
      if (!isTimeoutOrNetwork || attempt === options.maxRetries) {
        hadRetryableFailure = isTimeoutOrNetwork;
        break;
      }
      hadRetryableFailure = true;
    }

    const waitMs = computeBackoffDelayMs(attempt, options.baseBackoffMs);
    await options.sleepFn(waitMs);
  }

  return { errorMessage: lastError, hadRetryableFailure };
}

async function callGeminiSingleAttempt<T>(
  model: string,
  apiKey: string,
  options: LlmJsonCallOptions,
): Promise<{ data?: T; retryable?: boolean; errorMessage?: string; status?: number }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
        generationConfig: {
          temperature: options.temperature ?? 0.7,
          maxOutputTokens: Math.max(options.maxTokens ?? 4096, 128),
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const isHardQuotaExhausted =
        res.status === 429 &&
        /(exceeded your current quota|free_tier_requests|limit:\s*0)/i.test(errText);
      return {
        status: res.status,
        retryable: !isHardQuotaExhausted && isRetryableHttpStatus(res.status),
        errorMessage: `Gemini HTTP ${res.status} (${model}): ${errText.slice(0, 220)}`,
      };
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      return { retryable: true, errorMessage: 'Gemini returned an empty response.' };
    }
    return { data: extractJsonFromText<T>(text) };
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiJson<T>(
  options: LlmJsonCallOptions,
): Promise<T> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }

  const configured = process.env.GEMINI_MODEL?.trim();
  const candidateModels = Array.from(
    new Set(
      [
        configured,
        'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
        'gemini-3-flash-preview',
      ].filter((m): m is string => Boolean(m)),
    ),
  );

  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const sleepFn = options.sleepFn ?? defaultSleep;

  let lastErr = 'Gemini request failed.';
  for (let idx = 0; idx < candidateModels.length; idx += 1) {
    const model = candidateModels[idx];
    // Retry primary model with exponential backoff; secondary Gemini models get a fast fallback try
    const modelRetries = idx === 0 ? maxRetries : 0;
    const result = await runWithBackoffRetries<T>(
      () => callGeminiSingleAttempt<T>(model, apiKey, options),
      {
        maxRetries: modelRetries,
        baseBackoffMs,
        sleepFn,
      },
    );

    if (result.data !== undefined) {
      return result.data;
    }
    lastErr = result.errorMessage ?? lastErr;
    console.warn(`[EBI Gemini] model "${model}" failed: ${lastErr}`);
  }

  throw new Error(lastErr);
}

async function callGroqSingleAttempt<T>(
  apiKey: string,
  options: LlmJsonCallOptions,
): Promise<{ data?: T; retryable?: boolean; errorMessage?: string }> {
  const model = process.env.GROQ_MODEL?.trim() || 'llama-3.3-70b-versatile';
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
        retryable: isRetryableHttpStatus(res.status),
        errorMessage: `Groq HTTP ${res.status}: ${errText.slice(0, 200)}`,
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const text = json.choices?.[0]?.message?.content;
    if (!text) {
      return { retryable: true, errorMessage: 'Groq returned an empty response.' };
    }
    return { data: extractJsonFromText<T>(text) };
  } finally {
    clearTimeout(timer);
  }
}

async function callGroqJson<T>(options: LlmJsonCallOptions): Promise<T> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  const result = await runWithBackoffRetries<T>(
    () => callGroqSingleAttempt<T>(apiKey, options),
    {
      maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
      baseBackoffMs: options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS,
      sleepFn: options.sleepFn ?? defaultSleep,
    },
  );

  if (result.data !== undefined) {
    return result.data;
  }
  throw new Error(result.errorMessage ?? 'Groq request failed.');
}

/**
 * Calls the configured free-tier LLM provider (Gemini or Groq) for JSON output
 * with exponential-backoff retries, 20s per-attempt timeout, and automatic failover
 * to the secondary provider if configured.
 */
export async function callLlmJson<T>(
  options: LlmJsonCallOptions,
): Promise<LlmJsonCallResult<T>> {
  const providers = getAvailableProviders();
  if (providers.length === 0) {
    throw new Error('NO_LLM_KEYS');
  }

  let lastError: unknown = null;
  for (const provider of providers) {
    try {
      const data =
        provider === 'gemini'
          ? await callGeminiJson<T>(options)
          : await callGroqJson<T>(options);
      return { data, provider };
    } catch (err) {
      console.warn(`[EBI LLM] ${provider} failed after retries:`, err);
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('All configured LLM providers failed.');
}

/**
 * Fast pre-flight AI readiness check before generating a full case so players don't wait
 * up to 60s only to find out Gemini/Groq are temporarily overloaded (503).
 */
export async function checkAiReadiness(options?: {
  forceRefresh?: boolean;
  timeoutMs?: number;
}): Promise<AiReadinessResult> {
  const now = Date.now();
  const cached = globalForHealth.__ebiAiHealthCache;
  if (
    !options?.forceRefresh &&
    cached &&
    now - cached.checkedAt < HEALTH_CACHE_TTL_MS
  ) {
    return cached;
  }

  const providers = getAvailableProviders();
  if (providers.length === 0) {
    console.warn(
      '[EBI AI Health] Unavailable: Neither GEMINI_API_KEY nor GROQ_API_KEY is configured in environment variables.',
    );
    const result: AiReadinessResult = {
      ready: false,
      status: 'unavailable',
      activeProvider: null,
      messageAr:
        'مفاتيح الذكاء الاصطناعي مش متفعلة حالياً — تقدروا تلعبوا بقضية احتياطية جاهزة فوراً.',
      checkedAt: now,
    };
    globalForHealth.__ebiAiHealthCache = result;
    return result;
  }

  const pingTimeout = options?.timeoutMs ?? 6000;
  let lastErr: unknown = null;

  for (let i = 0; i < providers.length; i += 1) {
    const provider = providers[i];
    try {
      const pingOpts: LlmJsonCallOptions = {
        systemPrompt: 'Return {"ok":true} as JSON only.',
        userPrompt: '{"ping":1}',
        temperature: 0,
        maxTokens: 256,
        timeoutMs: pingTimeout,
        maxRetries: 0,
      };
      if (provider === 'gemini') {
        await callGeminiJson<{ ok?: boolean }>(pingOpts);
      } else {
        await callGroqJson<{ ok?: boolean }>(pingOpts);
      }

      const result: AiReadinessResult = {
        ready: true,
        status: i === 0 ? 'ok' : 'fallback_ready',
        activeProvider: provider,
        messageAr:
          i === 0
            ? `الذكاء الاصطناعي جاهز (${provider === 'gemini' ? 'Gemini' : 'Groq'}).`
            : `المزوّد الأساسي مشغول حالياً، والبديل (${provider === 'groq' ? 'Groq' : 'Gemini'}) جاهز وهيشتغل تلقائياً!`,
        checkedAt: Date.now(),
      };
      globalForHealth.__ebiAiHealthCache = result;
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[EBI AI Health] provider="${provider}" failed:`, msg);
      lastErr = err;
    }
  }

  const unavailableReason =
    lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'unknown');
  console.warn(
    `[EBI AI Health] Unavailable after checking [${providers.join(', ')}]: ${unavailableReason}`,
  );
  const unavailable: AiReadinessResult = {
    ready: false,
    status: 'unavailable',
    activeProvider: null,
    messageAr: toFriendlyArabicAiError(lastErr),
    checkedAt: Date.now(),
  };
  globalForHealth.__ebiAiHealthCache = unavailable;
  return unavailable;
}

export function resetAiHealthCacheForTests(): void {
  globalForHealth.__ebiAiHealthCache = undefined;
}
