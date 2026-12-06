/**
 * Guards all AI-generated text against:
 * 1) Unexpected non-Arabic/Latin scripts (Chinese/CJK, Kana, Hangul, Cyrillic, etc.)
 * 2) Mixed Arabic+Latin letter tokens inside a single word (e.g. "شoukry", "الشamy")
 * 3) Stray mid-word dots (e.g. "الس.وهاجي")
 * 4) Mechanical placeholder names (like "المجني عليه (شخصية رقم 1)")
 *
 * Whole-word recognized brand/tech names (e.g. Rolex, Mac, BMW, GPS, CCTV) remain allowed.
 */

export const FOREIGN_SCRIPT_CHAR_REGEX =
  /[\u0400-\u052F\u0530-\u05FF\u0900-\u0D7F\u0E00-\u0EFF\u10A0-\u10FF\u1200-\u137F\u1780-\u17FF\u2E80-\u2EFF\u3000-\u30FF\u3100-\u312F\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;

export const FOREIGN_SCRIPT_GLOBAL_REGEX = new RegExp(
  FOREIGN_SCRIPT_CHAR_REGEX.source,
  'g',
);

export const PLACEHOLDER_CHARACTER_REGEX =
  /(شخصية\s*رقم\s*\d+|المجني عليه\s*\(|الضحية\s*\(|الشخصية\s*رقم\s*\d+|الشاهد\s*رقم\s*\d+|شخص\s*رقم\s*\d+|متهم\s*رقم\s*\d+)/i;

const ARABIC_LETTER_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const LATIN_LETTER_REGEX = /[A-Za-z]/;
const DOMAIN_TLD_DOT_REGEX =
  /\.(com|net|org|edu|gov|eg|io|app|co|ai|pdf|png|jpg|jpeg)$/i;
const MID_WORD_DOT_REGEX =
  /(?:[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]|[A-Za-z])\.(?:[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]|[A-Za-z])/;

/**
 * Recognized standalone Latin brand/tech words allowed as whole words inside Arabic prose.
 */
export const KNOWN_LATIN_BRAND_WORDS = new Set<string>([
  'rolex',
  'mac',
  'macbook',
  'iphone',
  'ipad',
  'apple',
  'samsung',
  'sony',
  'bmw',
  'mercedes',
  'toyota',
  'hyundai',
  'kia',
  'nissan',
  'ford',
  'porsche',
  'audi',
  'lg',
  'hp',
  'dell',
  'lenovo',
  'asus',
  'xiaomi',
  'oppo',
  'huawei',
  'nokia',
  'canon',
  'nikon',
  'casio',
  'omega',
  'cartier',
  'tissot',
  'gucci',
  'prada',
  'dior',
  'chanel',
  'zara',
  'nike',
  'adidas',
  'whatsapp',
  'facebook',
  'instagram',
  'telegram',
  'tiktok',
  'youtube',
  'google',
  'gmail',
  'android',
  'ios',
  'windows',
  'excel',
  'word',
  'pdf',
  'gps',
  'cctv',
  'wifi',
  'bluetooth',
  'nfc',
  'usb',
  'hdmi',
  'dvd',
  'cd',
  'tv',
  'dj',
  'vip',
  'sim',
  'atm',
  'pin',
  'otp',
  'qr',
  'led',
  'lcd',
  'hd',
  'uhd',
  '4k',
  'ebi',
  'ai',
  'ok',
  'uber',
  'careem',
  'talabat',
  'instapay',
  'vodafone',
  'orange',
  'etisalat',
  'visa',
  'mastercard',
  'espresso',
  'nescafe',
  'starbucks',
  'pepsi',
]);

export type CorruptedTextIssue =
  | 'foreign_script'
  | 'mixed_arabic_latin'
  | 'mid_word_dot';

export function isKnownLatinBrandWord(word: string): boolean {
  const clean = word.trim().toLowerCase();
  if (!clean) return false;
  return KNOWN_LATIN_BRAND_WORDS.has(clean);
}

export function containsForeignScriptCharacters(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  return FOREIGN_SCRIPT_CHAR_REGEX.test(text);
}

export function stripForeignScriptCharacters(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return text.replace(FOREIGN_SCRIPT_GLOBAL_REGEX, '').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Returns true if any word token mixes Arabic and Latin letters together (e.g. "شoukry", "الشamy").
 * Standalone pure-Latin known brand words (e.g. "Rolex", "Mac") have no Arabic letters and pass.
 */
export function containsMixedArabicLatinWord(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  const tokens = text.split(/[\s،؛؟!:"'«»()\[\]{}—–\-/\\|+*=.,]+/);
  for (const raw of tokens) {
    if (!raw) continue;
    if (ARABIC_LETTER_REGEX.test(raw) && LATIN_LETTER_REGEX.test(raw)) {
      return true;
    }
  }
  return false;
}

/** Normalizes "د.أحمد" / "أ.سارة" / "م.كريم" to "د. أحمد" before dot checking. */
export function normalizeArabicAbbreviationSpacing(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return text.replace(
    /(^|[\s،؛:(«"'])([دأم])\.([\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]{2,})/g,
    '$1$2. $3',
  );
}

/**
 * Returns true if any token has a misplaced dot inside a word (e.g. "الس.وهاجي").
 * Decimal numbers (10.5), sentence boundaries ("انتهى. ثم"), honorifics ("د.أحمد"),
 * and ellipses ("...") pass cleanly.
 */
export function containsMidWordDot(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  const normalized = normalizeArabicAbbreviationSpacing(text);
  const tokens = normalized.split(/[\s،؛؟!:"'«»()\[\]{}—–\-/\\|+*=]+/);
  for (const raw of tokens) {
    const trimmed = raw.replace(/^\.+|\.+$/g, '');
    if (!trimmed || trimmed.includes('..')) continue;
    if (MID_WORD_DOT_REGEX.test(trimmed)) {
      if (
        !ARABIC_LETTER_REGEX.test(trimmed) &&
        DOMAIN_TLD_DOT_REGEX.test(trimmed)
      ) {
        continue;
      }
      return true;
    }
  }
  return false;
}

export function findCorruptedAiTextIssues(text: string): CorruptedTextIssue[] {
  const issues: CorruptedTextIssue[] = [];
  if (containsForeignScriptCharacters(text)) {
    issues.push('foreign_script');
  }
  if (containsMixedArabicLatinWord(text)) {
    issues.push('mixed_arabic_latin');
  }
  if (containsMidWordDot(text)) {
    issues.push('mid_word_dot');
  }
  return issues;
}

export function containsCorruptedAiText(text: string): boolean {
  return findCorruptedAiTextIssues(text).length > 0;
}

/**
 * Last-resort cleanup for stray non-Arabic script characters or Arabic mid-word dots
 * if regeneration also contained minor glitches.
 */
export function sanitizeCorruptedAiText(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return normalizeArabicAbbreviationSpacing(text)
    .replace(FOREIGN_SCRIPT_GLOBAL_REGEX, '')
    .replace(
      /([\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF])\.([\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF])/g,
      '$1$2',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface TextFieldRepairResult {
  text: string;
  repaired: boolean;
  unrecoverable: boolean;
  needsNameFallback: boolean;
}

/**
 * Repairs a single AI text field: normalizes "د.أحمد" -> "د. أحمد", strips foreign scripts,
 * removes mid-word dots, and strips stray Latin characters from mixed Arabic/Latin tokens
 * when Latin letters are < 40% of the token's letters.
 */
export function repairCorruptedTextField(raw: string): TextFieldRepairResult {
  if (!raw || typeof raw !== 'string') {
    return { text: '', repaired: false, unrecoverable: false, needsNameFallback: false };
  }
  const original = raw;
  const foreignCharsCount = (original.match(FOREIGN_SCRIPT_GLOBAL_REGEX) ?? []).length;
  const totalNonSpace = original.replace(/\s+/g, '').length;
  if (totalNonSpace > 0 && foreignCharsCount / totalNonSpace > 0.5) {
    return {
      text: original,
      repaired: false,
      unrecoverable: true,
      needsNameFallback: true,
    };
  }

  let needsNameFallback = false;
  let working = normalizeArabicAbbreviationSpacing(original);
  // Process mixed Arabic+Latin tokens
  working = working.replace(/[\u0600-\u06FF\u0750-\u077FA-Za-z]+/g, (token) => {
    const arMatches = token.match(/[\u0600-\u06FF\u0750-\u077F]/g) ?? [];
    const latMatches = token.match(/[A-Za-z]/g) ?? [];
    if (arMatches.length > 0 && latMatches.length > 0) {
      const ratio = latMatches.length / (arMatches.length + latMatches.length);
      if (ratio < 0.4) {
        return token.replace(/[A-Za-z]+/g, '');
      }
      needsNameFallback = true;
      return token.replace(/[A-Za-z]+/g, '');
    }
    return token;
  });

  working = sanitizeCorruptedAiText(working);
  const unrecoverable = original.trim().length > 0 && working.length === 0;
  return {
    text: working,
    repaired: working !== original,
    unrecoverable,
    needsNameFallback,
  };
}

export function containsPlaceholderCharacterLabel(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  return PLACEHOLDER_CHARACTER_REGEX.test(text);
}
