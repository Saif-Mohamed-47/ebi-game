/**
 * Converts internal LLM / network / system errors into clean, simple Egyptian Arabic
 * messages safe to show to end users without leaking stack traces, keys, or raw HTTP details.
 */
export function toFriendlyArabicAiError(err: unknown): string {
  const raw =
    err instanceof Error ? err.message.toLowerCase() : String(err ?? '').toLowerCase();

  if (raw.includes('no_llm_keys') || raw.includes('is not configured')) {
    return 'خدمة الذكاء الاصطناعي مش متفعلة دلوقتي، تقدروا تلعبوا فوراً بقضية احتياطية جاهزة.';
  }
  if (raw.includes('abort') || raw.includes('timeout') || raw.includes('timed out')) {
    return 'الاتصال بالذكاء الاصطناعي خد وقت أطول من اللازم. تقدروا تستنوا لحظة أو تكملوا بقضية احتياطية.';
  }
  if (raw.includes('429') || raw.includes('quota') || raw.includes('rate')) {
    return 'فيه ضغط كبير على خدمة الذكاء الاصطناعي دلوقتي. استنوا ثواني أو استخدموا قضية احتياطية.';
  }
  if (raw.includes('503') || raw.includes('502') || raw.includes('504') || raw.includes('overloaded') || raw.includes('unavailable')) {
    return 'سيرفر الذكاء الاصطناعي مشغول حالياً. تقدروا تستنوا شوية أو تكملوا بقضية احتياطية فوراً.';
  }
  if (raw.includes('json') || raw.includes('empty response')) {
    return 'حصل تذبذب بسيط في الرد، جرب تاني أو كمّل بقضية احتياطية.';
  }

  return 'خدمة الذكاء الاصطناعي مش مستقرة لحظياً. جرب تاني بعد ثواني أو اختار قضية احتياطية.';
}
