/**
 * Guards all AI-generated text against unexpected non-Arabic/Latin scripts
 * (such as Chinese/CJK characters like "بال邮", Japanese Kana, Korean Hangul, Cyrillic, etc.)
 * and mechanical placeholder names (like "المجني عليه (شخصية رقم 1)").
 */

export const FOREIGN_SCRIPT_CHAR_REGEX =
  /[\u0400-\u04FF\u0530-\u05FF\u0900-\u0D7F\u0E00-\u0EFF\u10A0-\u10FF\u1200-\u137F\u1780-\u17FF\u2E80-\u2EFF\u3000-\u30FF\u3100-\u312F\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;

export const FOREIGN_SCRIPT_GLOBAL_REGEX = new RegExp(
  FOREIGN_SCRIPT_CHAR_REGEX.source,
  'g',
);

export const PLACEHOLDER_CHARACTER_REGEX =
  /(شخصية\s*رقم\s*\d+|المجني عليه\s*\(|الضحية\s*\(|الشخصية\s*رقم\s*\d+|الشاهد\s*رقم\s*\d+|شخص\s*رقم\s*\d+|متهم\s*رقم\s*\d+)/i;

export function containsForeignScriptCharacters(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  return FOREIGN_SCRIPT_CHAR_REGEX.test(text);
}

export function stripForeignScriptCharacters(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return text.replace(FOREIGN_SCRIPT_GLOBAL_REGEX, '').replace(/\s{2,}/g, ' ').trim();
}

export function containsPlaceholderCharacterLabel(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  return PLACEHOLDER_CHARACTER_REGEX.test(text);
}
