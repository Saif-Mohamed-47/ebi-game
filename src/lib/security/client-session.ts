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

export function findAnyRoomTokenForCode(
  code: string,
): { playerId: string; token: string } | null {
  if (typeof window === 'undefined' || !code) return null;
  const prefix = `${ROOM_TOKEN_PREFIX}${code.trim().toUpperCase()}_`;
  const storages: Storage[] = [];
  try {
    if (window.sessionStorage) storages.push(window.sessionStorage);
  } catch {
    // Ignore storage errors
  }
  try {
    if (window.localStorage) storages.push(window.localStorage);
  } catch {
    // Ignore storage errors
  }
  for (const store of storages) {
    try {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (!key || !key.startsWith(prefix)) continue;
        const token = store.getItem(key);
        const playerId = key.slice(prefix.length);
        if (token && playerId) {
          return { playerId, token };
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
  return null;
}
