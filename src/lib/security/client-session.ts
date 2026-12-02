'use client';

const ROOM_TOKEN_PREFIX = 'ebi_room_token_v1_';

export function saveRoomTokenLocal(
  code: string,
  playerId: string,
  token: string,
): void {
  if (typeof window === 'undefined' || !code || !playerId || !token) return;
  const key = `${ROOM_TOKEN_PREFIX}${code.toUpperCase()}_${playerId}`;
  try {
    window.sessionStorage.setItem(key, token);
  } catch {
    // Ignore storage errors
  }
  try {
    window.localStorage.setItem(key, token);
  } catch {
    // Ignore storage errors
  }
}

export function loadRoomTokenLocal(
  code: string,
  playerId: string,
): string | null {
  if (typeof window === 'undefined' || !code || !playerId) return null;
  const key = `${ROOM_TOKEN_PREFIX}${code.toUpperCase()}_${playerId}`;
  try {
    const s = window.sessionStorage.getItem(key);
    if (s) return s;
  } catch {
    // Ignore storage errors
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
