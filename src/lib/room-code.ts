const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes I and O to avoid confusion in group hangouts
const SEED_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/**
 * Generates a 4-letter uppercase room code (e.g., "KMPW").
 */
export function generateRoomCode(rng: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    const idx = Math.floor(rng() * ROOM_ALPHABET.length);
    code += ROOM_ALPHABET[idx];
  }
  return code;
}

/**
 * Normalizes user-entered room codes by stripping whitespace and uppercasing.
 */
export function normalizeRoomCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 4);
}

/**
 * Validates that a room code is exactly 4 uppercase Latin letters.
 */
export function isValidRoomCode(code: string): boolean {
  return /^[A-Z]{4}$/.test(code);
}

/**
 * Generates a deterministic-looking shareable case seed (e.g., "EBI-7K4M").
 */
export function generateCaseSeed(rng: () => number = Math.random): string {
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    const idx = Math.floor(rng() * SEED_ALPHABET.length);
    suffix += SEED_ALPHABET[idx];
  }
  return `EBI-${suffix}`;
}

/**
 * Generates a short random client-safe ID without external dependencies.
 */
export function generateId(prefix = 'p'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
