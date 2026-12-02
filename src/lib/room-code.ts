const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes I and O to avoid visual ambiguity
const SEED_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const ROOM_CODE_LENGTH = 6;

function cryptoRandomInt(maxExclusive: number): number {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    // Rejection sampling avoids modulo bias cleanly
    const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
    const buf = new Uint32Array(1);
    while (true) {
      globalThis.crypto.getRandomValues(buf);
      const val = buf[0];
      if (val < limit) {
        return val % maxExclusive;
      }
    }
  }
  return Math.floor(Math.random() * maxExclusive);
}

/**
 * Generates a cryptographically random 6-letter uppercase room code (e.g., "KMPWRT").
 */
export function generateRoomCode(rng?: () => number): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    const idx = rng
      ? Math.floor(rng() * ROOM_ALPHABET.length)
      : cryptoRandomInt(ROOM_ALPHABET.length);
    code += ROOM_ALPHABET[idx];
  }
  return code;
}

/**
 * Normalizes user-entered room codes by stripping non-letters and uppercasing up to 6 chars.
 */
export function normalizeRoomCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}

/**
 * Validates that a room code is exactly 6 uppercase Latin letters.
 */
export function isValidRoomCode(code: string): boolean {
  return /^[A-Z]{6}$/.test(code);
}

/**
 * Generates a deterministic-looking shareable case seed (e.g., "EBI-7K4M").
 */
export function generateCaseSeed(rng?: () => number): string {
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    const idx = rng
      ? Math.floor(rng() * SEED_ALPHABET.length)
      : cryptoRandomInt(SEED_ALPHABET.length);
    suffix += SEED_ALPHABET[idx];
  }
  return `EBI-${suffix}`;
}

/**
 * Generates a cryptographically random client-safe ID.
 */
export function generateId(prefix = 'p'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}`;
}
