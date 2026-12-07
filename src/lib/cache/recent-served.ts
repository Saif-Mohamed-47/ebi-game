export const RECENT_SERVE_WINDOW_MS = 10 * 60_000;
const RECENT_SERVE_TTL_SECONDS = 600;
const MAX_RECENT = 200;
const UPSTASH_RECENT_KEY = 'ebi:recent_served_v1';
const RECENT_READ_TIMEOUT_MS = 600;

export type RecentServeEntry = {
  caseId: string;
  seed: string;
  roomCode: string;
  at: number;
};

const globalForRecent = globalThis as unknown as {
  __ebiRecentServedMap?: Map<string, RecentServeEntry>;
};

function getL1Map(): Map<string, RecentServeEntry> {
  if (!globalForRecent.__ebiRecentServedMap) {
    globalForRecent.__ebiRecentServedMap = new Map();
  }
  return globalForRecent.__ebiRecentServedMap;
}

function getUpstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

function pruneL1(now: number): void {
  const map = getL1Map();
  for (const [key, entry] of map.entries()) {
    if (now - entry.at > RECENT_SERVE_WINDOW_MS) {
      map.delete(key);
    }
  }
  if (map.size > MAX_RECENT) {
    const sorted = Array.from(map.entries()).sort((a, b) => a[1].at - b[1].at);
    const toRemove = sorted.length - MAX_RECENT;
    for (let i = 0; i < toRemove; i += 1) {
      map.delete(sorted[i]![0]);
    }
  }
}

/**
 * Records a served case in the cross-room 10-minute guard (L1 + fire-and-forget Upstash HSET).
 * Never throws.
 */
export function recordServedCase(entry: RecentServeEntry): void {
  try {
    const cleanId = entry.caseId?.trim();
    const cleanRoom = entry.roomCode?.trim().toUpperCase();
    if (!cleanId || !cleanRoom) return;
    const normalized: RecentServeEntry = {
      caseId: cleanId,
      seed: entry.seed?.trim().toUpperCase() || 'EBI-DEFAULT',
      roomCode: cleanRoom,
      at: Number.isFinite(entry.at) ? entry.at : Date.now(),
    };
    const fieldKey = `${cleanRoom}::${cleanId}`;
    const map = getL1Map();
    map.set(fieldKey, normalized);
    pruneL1(normalized.at);

    const cfg = getUpstashConfig();
    if (!cfg) return;

    const encodedKey = encodeURIComponent(UPSTASH_RECENT_KEY);
    const encodedField = encodeURIComponent(fieldKey);
    const encodedVal = encodeURIComponent(JSON.stringify(normalized));

    void fetch(`${cfg.url}/hset/${encodedKey}/${encodedField}/${encodedVal}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}` },
    })
      .then(() =>
        fetch(`${cfg.url}/expire/${encodedKey}/${RECENT_SERVE_TTL_SECONDS}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cfg.token}` },
        }),
      )
      .catch(() => {
        // Fire-and-forget: never throws
      });
  } catch {
    // Never throws
  }
}

/**
 * Reads cross-room served case exclusions within the 10-minute window.
 * Fail-open with a 600ms timeout; never excludes entries from the requesting `roomCode`.
 */
export async function getRecentServedExclusions(params: {
  roomCode: string;
  now: number;
}): Promise<{
  ids: string[];
  seeds: string[];
  ok: boolean;
  guard: 'ok' | 'timeout' | 'disabled';
}> {
  const cleanRoom = params.roomCode.trim().toUpperCase();
  const now = Number.isFinite(params.now) ? params.now : Date.now();
  pruneL1(now);

  const entries = new Map<string, RecentServeEntry>(getL1Map());
  const cfg = getUpstashConfig();
  let guard: 'ok' | 'timeout' | 'disabled' = 'ok';
  let ok = true;

  if (cfg) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RECENT_READ_TIMEOUT_MS);
    try {
      const res = await fetch(
        `${cfg.url}/hgetall/${encodeURIComponent(UPSTASH_RECENT_KEY)}`,
        {
          headers: { Authorization: `Bearer ${cfg.token}` },
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        ok = false;
        guard = 'timeout';
      } else {
        const json = (await res.json()) as { result?: unknown };
        const raw = json?.result;
        if (Array.isArray(raw)) {
          for (let i = 0; i + 1 < raw.length; i += 2) {
            const fKey = String(raw[i]);
            try {
              const parsed = JSON.parse(String(raw[i + 1])) as RecentServeEntry;
              if (parsed && parsed.caseId && now - parsed.at <= RECENT_SERVE_WINDOW_MS) {
                entries.set(fKey, parsed);
              }
            } catch {
              // Ignore malformed entry
            }
          }
        } else if (raw && typeof raw === 'object') {
          for (const [fKey, val] of Object.entries(raw as Record<string, unknown>)) {
            try {
              const parsed = JSON.parse(String(val)) as RecentServeEntry;
              if (parsed && parsed.caseId && now - parsed.at <= RECENT_SERVE_WINDOW_MS) {
                entries.set(fKey, parsed);
              }
            } catch {
              // Ignore malformed entry
            }
          }
        }
      }
    } catch {
      ok = false;
      guard = 'timeout';
    } finally {
      clearTimeout(timer);
    }
  }

  const ids = new Set<string>();
  const seeds = new Set<string>();
  for (const entry of entries.values()) {
    if (now - entry.at > RECENT_SERVE_WINDOW_MS) continue;
    if (entry.roomCode === cleanRoom) continue;
    if (entry.caseId) ids.add(entry.caseId);
    if (entry.seed) seeds.add(entry.seed.toUpperCase());
  }

  return {
    ids: Array.from(ids),
    seeds: Array.from(seeds),
    ok,
    guard,
  };
}

export function clearRecentServedForTests(): void {
  getL1Map().clear();
}
