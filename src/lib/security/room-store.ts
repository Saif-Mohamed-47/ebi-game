import type { ForensicRequestRecord, InterrogationMessage, RoomState } from '@/types/game';

export interface DuelPlayerPrivateState {
  transcript: InterrogationMessage[];
  questionsUsed: number;
  wrongAccusations: number;
  accusationCooldownUntil: number;
  eliminated: boolean;
  forensicRequests: ForensicRequestRecord[];
  foundContradictionIds: string[];
  lastSeenAt: number;
  solvedAtMs: number | null;
  seq: number;
}

export interface DuelPrivateState {
  players: Record<string, DuelPlayerPrivateState>;
  nextSeq: number;
}

export interface StoredRoomEntry {
  room: RoomState;
  lastTouched: number;
  votingStartedAt: number | null;
  votingClosed: boolean;
  duelPrivate?: DuelPrivateState;
  recentMutationIds?: string[];
}

export type RoomStoreDriver = 'upstash_redis' | 'supabase_db' | 'memory';

const ROOM_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const ROOM_TTL_SECONDS = Math.floor(ROOM_TTL_MS / 1000);

const globalForRooms = globalThis as unknown as {
  __ebiRoomsStore?: Map<string, StoredRoomEntry>;
  __ebiSupabaseSchemaWarned?: boolean;
  __ebiSupabaseDuelPrivateWarned?: boolean;
};

const memoryRoomsStore =
  globalForRooms.__ebiRoomsStore ?? new Map<string, StoredRoomEntry>();
globalForRooms.__ebiRoomsStore = memoryRoomsStore;

function getUpstashConfig(): { url: string; token: string } | null {
  const url =
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim();
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

function getSupabaseRestConfig(): { url: string; key: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !key) return null;
  return { url: url.replace(/\/+$/, ''), key };
}

export function getRoomStoreDriver(): RoomStoreDriver {
  if (getUpstashConfig()) return 'upstash_redis';
  if (getSupabaseRestConfig()) return 'supabase_db';
  return 'memory';
}

function pruneMemoryRooms(now: number): void {
  for (const [code, entry] of memoryRoomsStore.entries()) {
    if (now - entry.lastTouched > ROOM_TTL_MS) {
      memoryRoomsStore.delete(code);
    }
  }
}

function redisKey(code: string): string {
  return `ebi:room:${code.trim().toUpperCase()}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = 2800,
): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ac.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function getFromUpstash(code: string): Promise<StoredRoomEntry | null | undefined> {
  const cfg = getUpstashConfig();
  if (!cfg) return undefined;
  try {
    const res = await fetchWithTimeout(
      `${cfg.url}/get/${encodeURIComponent(redisKey(code))}`,
      { headers: { Authorization: `Bearer ${cfg.token}` } },
    );
    if (!res.ok) {
      console.warn(`[EBI RoomStore] Upstash GET HTTP ${res.status}`);
      return undefined;
    }
    const payload = (await res.json()) as { result?: string | null };
    if (!payload.result) return null;
    return JSON.parse(payload.result) as StoredRoomEntry;
  } catch (err) {
    console.warn('[EBI RoomStore] Upstash GET failed:', err);
    return undefined;
  }
}

async function setInUpstash(code: string, entry: StoredRoomEntry): Promise<boolean> {
  const cfg = getUpstashConfig();
  if (!cfg) return false;
  try {
    const res = await fetchWithTimeout(
      `${cfg.url}/set/${encodeURIComponent(redisKey(code))}?EX=${ROOM_TTL_SECONDS}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(entry),
      },
    );
    if (!res.ok) {
      console.warn(`[EBI RoomStore] Upstash SET HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[EBI RoomStore] Upstash SET failed:', err);
    return false;
  }
}

async function deleteFromUpstash(code: string): Promise<void> {
  const cfg = getUpstashConfig();
  if (!cfg) return;
  try {
    await fetchWithTimeout(
      `${cfg.url}/del/${encodeURIComponent(redisKey(code))}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.token}` },
      },
    );
  } catch {
    // Best-effort delete
  }
}

function supabaseHeaders(key: string): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };
}

function logSupabaseMissingTableOnce(detail: string): void {
  if (globalForRooms.__ebiSupabaseSchemaWarned) return;
  globalForRooms.__ebiSupabaseSchemaWarned = true;
  console.warn(
    `[EBI RoomStore] Supabase table "ebi_rooms" is unavailable (${detail}). Run supabase/schema.sql in Supabase SQL Editor for cross-instance room persistence.`,
  );
}

function logSupabaseMissingDuelPrivateOnce(detail: string): void {
  if (globalForRooms.__ebiSupabaseDuelPrivateWarned) return;
  globalForRooms.__ebiSupabaseDuelPrivateWarned = true;
  console.warn(
    `[EBI RoomStore] Supabase column "duel_private" is missing (${detail}). Run "alter table public.ebi_rooms add column if not exists duel_private jsonb null;" in Supabase SQL Editor.`,
  );
}

async function getFromSupabase(
  code: string,
  now: number,
  includeDuelPrivate: boolean = true,
): Promise<StoredRoomEntry | null | undefined> {
  const cfg = getSupabaseRestConfig();
  if (!cfg) return undefined;
  try {
    const cleanCode = code.trim().toUpperCase();
    const selectCols = includeDuelPrivate
      ? 'state_json,last_touched,voting_started_at,voting_closed,expires_at,duel_private'
      : 'state_json,last_touched,voting_started_at,voting_closed,expires_at';
    const res = await fetchWithTimeout(
      `${cfg.url}/rest/v1/ebi_rooms?code=eq.${encodeURIComponent(cleanCode)}&select=${selectCols}&limit=1`,
      { headers: supabaseHeaders(cfg.key) },
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      if (includeDuelPrivate && errBody.includes('duel_private')) {
        logSupabaseMissingDuelPrivateOnce(`${res.status} ${errBody.slice(0, 120)}`);
        return getFromSupabase(code, now, false);
      }
      if (res.status === 404 || errBody.includes('PGRST205') || errBody.includes('ebi_rooms')) {
        logSupabaseMissingTableOnce(`${res.status} ${errBody.slice(0, 120)}`);
      } else {
        console.warn(`[EBI RoomStore] Supabase GET HTTP ${res.status}: ${errBody.slice(0, 160)}`);
      }
      return undefined;
    }
    const rows = (await res.json()) as Array<{
      state_json?: RoomState;
      last_touched?: number;
      voting_started_at?: number | null;
      voting_closed?: boolean;
      expires_at?: number;
      duel_private?: DuelPrivateState | null;
    }>;
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const row = rows[0];
    if (!row.state_json) return null;
    const lastTouched = Number(row.last_touched ?? row.state_json.updatedAt ?? now);
    if (now - lastTouched > ROOM_TTL_MS) {
      void deleteFromSupabase(cleanCode);
      return null;
    }
    return {
      room: row.state_json,
      lastTouched,
      votingStartedAt: row.voting_started_at ?? null,
      votingClosed: Boolean(row.voting_closed),
      ...(row.duel_private ? { duelPrivate: row.duel_private } : {}),
    };
  } catch (err) {
    console.warn('[EBI RoomStore] Supabase GET failed:', err);
    return undefined;
  }
}

async function setInSupabase(
  code: string,
  entry: StoredRoomEntry,
  now: number,
  includeDuelPrivate: boolean = true,
): Promise<boolean> {
  const cfg = getSupabaseRestConfig();
  if (!cfg) return false;
  try {
    const cleanCode = code.trim().toUpperCase();
    const rowPayload: Record<string, unknown> = {
      code: cleanCode,
      state_json: entry.room,
      last_touched: entry.lastTouched,
      voting_started_at: entry.votingStartedAt,
      voting_closed: entry.votingClosed,
      expires_at: now + ROOM_TTL_MS,
    };
    if (includeDuelPrivate) {
      rowPayload.duel_private = entry.duelPrivate ?? null;
    }
    const res = await fetchWithTimeout(
      `${cfg.url}/rest/v1/ebi_rooms?on_conflict=code`,
      {
        method: 'POST',
        headers: {
          ...supabaseHeaders(cfg.key),
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(rowPayload),
      },
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      if (includeDuelPrivate && errBody.includes('duel_private')) {
        logSupabaseMissingDuelPrivateOnce(`${res.status} ${errBody.slice(0, 120)}`);
        return setInSupabase(code, entry, now, false);
      }
      if (res.status === 404 || errBody.includes('PGRST205') || errBody.includes('ebi_rooms')) {
        logSupabaseMissingTableOnce(`${res.status} ${errBody.slice(0, 120)}`);
      } else {
        console.warn(`[EBI RoomStore] Supabase UPSERT HTTP ${res.status}: ${errBody.slice(0, 160)}`);
      }
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[EBI RoomStore] Supabase UPSERT failed:', err);
    return false;
  }
}

async function deleteFromSupabase(code: string): Promise<void> {
  const cfg = getSupabaseRestConfig();
  if (!cfg) return;
  try {
    const cleanCode = code.trim().toUpperCase();
    await fetchWithTimeout(
      `${cfg.url}/rest/v1/ebi_rooms?code=eq.${encodeURIComponent(cleanCode)}`,
      {
        method: 'DELETE',
        headers: supabaseHeaders(cfg.key),
      },
    );
  } catch {
    // Best-effort delete
  }
}

/**
 * Fetches a room from shared persistent storage (Upstash Redis / Supabase DB) when configured,
 * updating the L1 memory cache, or falls back safely to in-memory storage in local/test runs.
 */
export async function getStoredRoom(
  code: string,
  now: number = Date.now(),
): Promise<StoredRoomEntry | null> {
  const cleanCode = code.trim().toUpperCase();
  pruneMemoryRooms(now);

  const upstashResult = await getFromUpstash(cleanCode);
  if (upstashResult !== undefined) {
    if (upstashResult) {
      if (now - upstashResult.lastTouched > ROOM_TTL_MS) {
        memoryRoomsStore.delete(cleanCode);
        await deleteFromUpstash(cleanCode);
        return null;
      }
      memoryRoomsStore.set(cleanCode, upstashResult);
      return upstashResult;
    }
    memoryRoomsStore.delete(cleanCode);
    return null;
  }

  const supabaseResult = await getFromSupabase(cleanCode, now);
  if (supabaseResult !== undefined) {
    if (supabaseResult) {
      memoryRoomsStore.set(cleanCode, supabaseResult);
      return supabaseResult;
    }
    memoryRoomsStore.delete(cleanCode);
    return null;
  }

  return memoryRoomsStore.get(cleanCode) ?? null;
}

export class StoreWriteError extends Error {
  readonly code = 'store_write_failed';
  readonly retryable = true;

  constructor(message: string) {
    super(message);
    this.name = 'StoreWriteError';
  }
}

/**
 * Persists room state to L1 memory cache and shared persistent storage (Upstash Redis / Supabase DB).
 */
export async function setStoredRoom(
  code: string,
  entry: StoredRoomEntry,
  now: number = Date.now(),
): Promise<void> {
  const cleanCode = code.trim().toUpperCase();
  pruneMemoryRooms(now);

  if (getUpstashConfig()) {
    const ok = await setInUpstash(cleanCode, entry);
    if (!ok) {
      throw new StoreWriteError('Failed to persist room to Upstash');
    }
    memoryRoomsStore.set(cleanCode, entry);
    return;
  }
  if (getSupabaseRestConfig()) {
    const ok = await setInSupabase(cleanCode, entry, now);
    if (!ok) {
      throw new StoreWriteError('Failed to persist room to Supabase');
    }
    memoryRoomsStore.set(cleanCode, entry);
    return;
  }

  memoryRoomsStore.set(cleanCode, entry);
}

/**
 * Removes a room from both L1 memory and shared persistent storage.
 */
export async function deleteStoredRoom(code: string): Promise<void> {
  const cleanCode = code.trim().toUpperCase();
  memoryRoomsStore.delete(cleanCode);
  await Promise.all([deleteFromUpstash(cleanCode), deleteFromSupabase(cleanCode)]);
}

export function clearMemoryRoomStoreForTests(): void {
  memoryRoomsStore.clear();
  globalForRooms.__ebiSupabaseSchemaWarned = false;
  globalForRooms.__ebiSupabaseDuelPrivateWarned = false;
}
