export function normalizeArabicText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PROBE_STOP_WORDS = new Set([
  'في',
  'من',
  'على',
  'علي',
  'إلى',
  'الي',
  'عن',
  'مع',
  'معاك',
  'ده',
  'دي',
  'اللي',
  'كان',
  'كانت',
  'كنت',
  'انت',
  'إنت',
  'انا',
  'أنا',
  'هو',
  'هي',
  'ايه',
  'إيه',
  'ليه',
  'فين',
  'امتى',
  'إمتى',
  'ازاي',
  'إزاي',
  'مين',
  'بالظبط',
  'وقتها',
  'ساعتها',
  'يا',
  'حضرة',
  'المحقق',
]);

export function tokenizeArabicWords(text: string): string[] {
  return normalizeArabicText(text)
    .split(/\s+/)
    .map((w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w))
    .filter((w) => w.length >= 2 && !PROBE_STOP_WORDS.has(w));
}

/**
 * Checks whether a player's interrogation question matches a structured contradiction probe
 * (token overlap >= 0.5 after Arabic normalization, or containment of key probe tokens).
 */
export function detectProbeMatch(question: string, probe: string): boolean {
  const cleanProbe = probe.trim();
  if (!cleanProbe) return false;

  const normQ = normalizeArabicText(question);
  const normP = normalizeArabicText(cleanProbe);
  if (!normQ || !normP) return false;
  if (normQ.includes(normP) || normP.includes(normQ)) return true;

  const probeTokens = Array.from(new Set(tokenizeArabicWords(cleanProbe)));
  const qTokens = new Set(tokenizeArabicWords(question));
  if (probeTokens.length === 0 || qTokens.size === 0) return false;

  let hits = 0;
  for (const pt of probeTokens) {
    if (qTokens.has(pt) || normQ.includes(pt)) {
      hits += 1;
    }
  }

  return hits / probeTokens.length >= 0.5;
}
