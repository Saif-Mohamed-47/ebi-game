export type LlmProviderName = 'gemini' | 'groq';

export interface LlmJsonCallOptions {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmJsonCallResult<T> {
  data: T;
  provider: LlmProviderName;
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

async function callGeminiSingleModel<T>(
  model: string,
  apiKey: string,
  options: LlmJsonCallOptions,
): Promise<{ data?: T; retryableStatus?: number; errorMessage?: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25000);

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
          maxOutputTokens: Math.max(options.maxTokens ?? 4096, 2048),
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        retryableStatus: res.status,
        errorMessage: `Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`,
      };
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      return { errorMessage: 'Gemini returned an empty response.' };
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
        'gemini-3-flash-preview',
        'gemini-2.5-flash',
        'gemini-flash-latest',
      ].filter((m): m is string => Boolean(m)),
    ),
  );

  let lastErr = 'Gemini request failed.';
  for (const model of candidateModels) {
    const attempt = await callGeminiSingleModel<T>(model, apiKey, options);
    if (attempt.data !== undefined) {
      return attempt.data;
    }
    lastErr = attempt.errorMessage ?? lastErr;
    // Try next model on model-not-found (404) or transient overload (429/503)
    if (
      attempt.retryableStatus !== 404 &&
      attempt.retryableStatus !== 503 &&
      attempt.retryableStatus !== 429
    ) {
      break;
    }
  }

  throw new Error(lastErr);
}

async function callGroqJson<T>(options: LlmJsonCallOptions): Promise<T> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  const model = process.env.GROQ_MODEL?.trim() || 'llama-3.3-70b-versatile';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25000);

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
      throw new Error(`Groq HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const text = json.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error('Groq returned an empty response.');
    }
    return extractJsonFromText<T>(text);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls the configured free-tier LLM provider (Gemini or Groq) for JSON output,
 * automatically falling back to the secondary provider if configured.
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
      console.warn(`[EBI LLM] ${provider} failed:`, err);
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('All configured LLM providers failed.');
}
