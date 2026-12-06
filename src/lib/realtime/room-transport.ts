'use client';

import type { RealtimeChannel } from '@supabase/supabase-js';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  CURRENT_ROOM_SNAPSHOT_PREFIX,
  purgeLegacyEbiStorage,
} from '@/lib/security/storage-cleanup';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import type { GeneratedCase } from '@/types/cases';
import type { ConnectionStatus, Player, PlayerTheory, RoomState, TransportMode } from '@/types/game';

export type RoomWireMessage =
  | { type: 'room:state'; room: RoomState; senderId: string }
  | { type: 'room:request_sync'; senderId: string }
  | { type: 'room:refresh_from_server'; senderId: string }
  | { type: 'player:upsert'; player: Omit<Player, 'isHost' | 'joinedAt'>; senderId: string }
  | {
      type: 'player:leave';
      playerId: string;
      senderId: string;
      reason?: 'presence' | 'explicit';
    }
  | { type: 'player:toggle_ready'; playerId: string; senderId: string }
  | { type: 'theory:append'; theory: PlayerTheory; senderId: string }
  | {
      type: 'turn:skipped';
      playerId: string;
      playerName: string;
      at: number;
      turnIndex: number;
      reason: 'absent' | 'manual';
      senderId: string;
    };

export interface RoomTransportOptions {
  code: string;
  localPlayerId: string;
  isSinglePhone: boolean;
  getRoomToken?: () => string | null;
  onTokenReceived?: (token: string) => void;
  onMessage: (msg: RoomWireMessage) => void;
  onStatusChange?: (status: ConnectionStatus, mode: TransportMode) => void;
}

export interface RoomTransportHandle {
  mode: TransportMode;
  send: (msg: RoomWireMessage) => Promise<void>;
  disconnect: () => Promise<void>;
}

const LOCAL_ROOM_STORAGE_PREFIX = CURRENT_ROOM_SNAPSHOT_PREFIX;
const PRESENCE_LEAVE_DEBOUNCE_MS = 9_000;
export const SNAPSHOT_MAX_AGE_MS = 90_000;

export interface SnapshotEnvelope {
  v: 2;
  savedAt: number;
  room: RoomState;
}

function sanitizeRoomForLocalStorage(room: RoomState): RoomState {
  if (!room.activeCase) return room;
  // Never store solution / isCulprit in localStorage pre-reveal; even after reveal, strip raw solution on snapshot
  const safeCase = sanitizeCaseForClient(room.activeCase as GeneratedCase);
  return {
    ...room,
    activeCase: safeCase,
    revealToken: room.phase === 'reveal' ? room.revealToken : null,
  };
}

export function readSnapshotEnvelope(raw: string): SnapshotEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (
      obj.v === 2 &&
      typeof obj.savedAt === 'number' &&
      obj.room &&
      typeof obj.room === 'object'
    ) {
      const candidate = obj.room as RoomState;
      if (typeof candidate.code !== 'string' || !candidate.code) return null;
      const cleanRoom = candidate.activeCase
        ? sanitizeRoomForLocalStorage(candidate)
        : candidate;
      return {
        v: 2,
        savedAt: Number.isFinite(obj.savedAt) ? obj.savedAt : 0,
        room: cleanRoom,
      };
    }
    const legacy = parsed as RoomState;
    if (typeof legacy.code !== 'string' || !legacy.code) return null;
    const cleanLegacy = legacy.activeCase
      ? sanitizeRoomForLocalStorage(legacy)
      : legacy;
    return {
      v: 2,
      savedAt: 0,
      room: cleanLegacy,
    };
  } catch {
    return null;
  }
}

export function isSnapshotTrustworthy(params: {
  savedAt: number;
  phase: RoomState['phase'];
  now?: number;
}): boolean {
  if (params.phase === 'lobby') return true;
  const current =
    typeof params.now === 'number' && Number.isFinite(params.now)
      ? params.now
      : Date.now();
  if (!Number.isFinite(params.savedAt) || params.savedAt <= 0) return false;
  return current - params.savedAt <= SNAPSHOT_MAX_AGE_MS;
}

export function saveRoomSnapshotLocal(
  room: RoomState,
  savedAt: number = Date.now(),
): void {
  if (typeof window === 'undefined') return;
  try {
    purgeLegacyEbiStorage();
    const cleanRoom = sanitizeRoomForLocalStorage(room);
    const envelope: SnapshotEnvelope = {
      v: 2,
      savedAt: Number.isFinite(savedAt) ? savedAt : Date.now(),
      room: cleanRoom,
    };
    window.localStorage.setItem(
      `${LOCAL_ROOM_STORAGE_PREFIX}${room.code}`,
      JSON.stringify(envelope),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadRoomSnapshotEnvelopeLocal(
  code: string,
): SnapshotEnvelope | null {
  if (typeof window === 'undefined') return null;
  try {
    purgeLegacyEbiStorage();
    const raw = window.localStorage.getItem(`${LOCAL_ROOM_STORAGE_PREFIX}${code}`);
    if (!raw) return null;
    return readSnapshotEnvelope(raw);
  } catch {
    return null;
  }
}

export function loadRoomSnapshotLocal(code: string): RoomState | null {
  return loadRoomSnapshotEnvelopeLocal(code)?.room ?? null;
}

export function clearRoomLocalState(code: string, playerId?: string): void {
  if (typeof window === 'undefined' || !code) return;
  const upper = code.trim().toUpperCase();
  try {
    window.localStorage.removeItem(`${LOCAL_ROOM_STORAGE_PREFIX}${upper}`);
  } catch {
    // Ignore storage errors
  }
  if (playerId) {
    const tokenKey = `ebi_room_token_v1_${upper}_${playerId}`;
    try {
      window.sessionStorage.removeItem(tokenKey);
    } catch {
      // Ignore storage errors
    }
    try {
      window.localStorage.removeItem(tokenKey);
    } catch {
      // Ignore storage errors
    }
  }
}

export async function fetchRoomFromLocalServer(
  code: string,
  roomToken?: string | null,
  timeoutMs: number = 8_000,
): Promise<RoomState | null> {
  if (!roomToken) return null;
  const maxAttempts = 3; // Initial attempt + 2 retries for serverless cold-start propagation
  const deadlineAt = Date.now() + timeoutMs;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 200) return null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), remaining);
    try {
      const res = await fetch(`/api/rooms?code=${encodeURIComponent(code)}`, {
        cache: 'no-store',
        signal: ac.signal,
        headers: {
          'x-ebi-room-token': roomToken,
        },
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; room?: RoomState | null };
        return data.room ?? null;
      }
      if (res.status !== 404 && res.status < 500) {
        return null;
      }
    } catch {
      // Transient network error: retry below
    } finally {
      clearTimeout(timer);
    }
    if (attempt < maxAttempts - 1) {
      const sleepMs = Math.min(350 * (attempt + 1), Math.max(0, deadlineAt - Date.now()));
      if (sleepMs > 0) {
        await new Promise((r) => setTimeout(r, sleepMs));
      }
    }
  }
  return null;
}

/**
 * Connects a room to either:
 * 1) Single-device local mode (pass-and-play)
 * 2) Supabase Realtime Broadcast + Presence (when env keys exist)
 * 3) Authenticated Local Server (/api/rooms) + BroadcastChannel fallback
 */
export function connectRoomTransport(options: RoomTransportOptions): RoomTransportHandle {
  const {
    code,
    localPlayerId,
    isSinglePhone,
    getRoomToken,
    onTokenReceived,
    onMessage,
    onStatusChange,
  } = options;

  if (isSinglePhone) {
    onStatusChange?.('connected', 'single_device');
    return {
      mode: 'single_device',
      send: async () => {},
      disconnect: async () => {},
    };
  }

  const supabase = getSupabaseBrowserClient();

  if (supabase) {
    onStatusChange?.('connecting', 'supabase');
    const channel: RealtimeChannel = supabase.channel(`ebi-room:${code}`, {
      config: {
        broadcast: { self: false },
        presence: { key: localPlayerId },
      },
    });

    let disposed = false;
    const pendingLeaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

    const cancelPendingLeave = (playerId: string) => {
      const existingTimer = pendingLeaveTimers.get(playerId);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
        pendingLeaveTimers.delete(playerId);
      }
    };

    channel
      .on('broadcast', { event: 'ebi_msg' }, ({ payload }) => {
        if (payload && typeof payload === 'object') {
          onMessage(payload as RoomWireMessage);
        }
      })
      .on('presence', { event: 'join' }, ({ key }) => {
        if (key) {
          cancelPendingLeave(key);
        }
      })
      .on('presence', { event: 'leave' }, ({ key, currentPresences }) => {
        if (!key || key === localPlayerId || disposed) return;
        // Never remove player if another browser tab with the same playerId is still present
        if (Array.isArray(currentPresences) && currentPresences.length > 0) {
          cancelPendingLeave(key);
          return;
        }
        const presentState = channel.presenceState()?.[key];
        if (Array.isArray(presentState) && presentState.length > 0) {
          cancelPendingLeave(key);
          return;
        }

        cancelPendingLeave(key);
        const timer = setTimeout(() => {
          pendingLeaveTimers.delete(key);
          if (disposed) return;
          const stillPresent = channel.presenceState()?.[key];
          if (Array.isArray(stillPresent) && stillPresent.length > 0) {
            return;
          }
          onMessage({
            type: 'player:leave',
            playerId: key,
            senderId: key,
            reason: 'presence',
          });
          const token = getRoomToken?.();
          if (token) {
            void fetch('/api/rooms', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-ebi-room-token': token,
              },
              body: JSON.stringify({
                action: 'leave',
                code,
                roomToken: token,
                playerId: key,
                reason: 'presence',
              }),
            }).catch(() => {});
          }
        }, PRESENCE_LEAVE_DEBOUNCE_MS);
        pendingLeaveTimers.set(key, timer);
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await channel.track({ playerId: localPlayerId, onlineAt: Date.now() });
          onStatusChange?.('connected', 'supabase');
          await channel.send({
            type: 'broadcast',
            event: 'ebi_msg',
            payload: { type: 'room:request_sync', senderId: localPlayerId },
          });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          onStatusChange?.('offline', 'supabase');
        }
      });

    return {
      mode: 'supabase',
      send: async (msg) => {
        await channel.send({
          type: 'broadcast',
          event: 'ebi_msg',
          payload: msg,
        });
        if (msg.type === 'player:leave') {
          const token = getRoomToken?.();
          if (token) {
            void fetch('/api/rooms', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-ebi-room-token': token,
              },
              body: JSON.stringify({
                action: 'leave',
                code,
                roomToken: token,
                playerId: msg.playerId,
                reason: msg.reason ?? 'explicit',
              }),
            }).catch(() => {});
          }
        }
      },
      disconnect: async () => {
        disposed = true;
        for (const timer of pendingLeaveTimers.values()) {
          clearTimeout(timer);
        }
        pendingLeaveTimers.clear();
        await supabase.removeChannel(channel);
      },
    };
  }

  // Fallback: BroadcastChannel (same-profile instant) + authenticated /api/rooms polling
  onStatusChange?.('connected', 'local_broadcast');
  const bc =
    typeof window !== 'undefined' && 'BroadcastChannel' in window
      ? new BroadcastChannel(`ebi-room:${code}`)
      : null;

  let disposed = false;
  let lastSeenHash = '';

  if (bc) {
    bc.onmessage = (event) => {
      const msg = event.data as RoomWireMessage | undefined;
      if (msg && msg.senderId !== localPlayerId) {
        onMessage(msg);
      }
    };
    bc.postMessage({ type: 'room:request_sync', senderId: localPlayerId } satisfies RoomWireMessage);
  }

  const computeRoomStateHash = (r: RoomState): string => {
    const theories = r.investigation?.theories ?? [];
    const lastTheoryId = theories[theories.length - 1]?.id ?? '';
    return `${r.updatedAt}:${r.players.length}:${r.phase}:${r.hostId}:${r.voting?.votes?.length ?? 0}:${r.interrogation?.turnIndex ?? 0}:${r.interrogation?.messages?.length ?? 0}:${theories.length}:${lastTheoryId}`;
  };

  const pollServerRoom = async () => {
    if (disposed) return;
    const token = getRoomToken?.() ?? null;
    if (!token) return;
    const serverRoom = await fetchRoomFromLocalServer(code, token);
    if (disposed || !serverRoom) return;
    const hash = computeRoomStateHash(serverRoom);
    if (hash !== lastSeenHash) {
      lastSeenHash = hash;
      onMessage({
        type: 'room:state',
        room: serverRoom,
        senderId: '__local_server__',
      });
    }
  };

  const pollTimer =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          void pollServerRoom();
        }, 1200)
      : null;

  // Trigger an immediate initial poll
  void pollServerRoom();

  return {
    mode: 'local_broadcast',
    send: async (msg) => {
      if (typeof window === 'undefined') {
        bc?.postMessage(msg);
        return;
      }

      const token = getRoomToken?.() ?? null;

      try {
        if (msg.type === 'room:state') {
          bc?.postMessage(msg);
          if (!token) return;
          lastSeenHash = computeRoomStateHash(msg.room);
          await fetch('/api/rooms', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-ebi-room-token': token,
            },
            body: JSON.stringify({
              action: 'sync',
              code,
              room: msg.room,
              roomToken: token,
            }),
          });
        } else if (msg.type === 'player:upsert') {
          // Always verify join authorization on the server BEFORE broadcasting player:upsert
          const res = await fetch('/api/rooms', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'x-ebi-room-token': token } : {}),
            },
            body: JSON.stringify({
              action: 'join',
              code,
              roomToken: token ?? undefined,
              player: msg.player,
            }),
          });
          if (res.ok) {
            bc?.postMessage(msg);
            const payload = (await res.json()) as {
              room?: RoomState | null;
              roomToken?: string;
            };
            if (payload.roomToken) {
              onTokenReceived?.(payload.roomToken);
            }
            if (payload.room) {
              onMessage({
                type: 'room:state',
                room: payload.room,
                senderId: '__local_server__',
              });
            }
          }
        } else if (msg.type === 'player:leave') {
          bc?.postMessage(msg);
          if (!token) return;
          await fetch('/api/rooms', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-ebi-room-token': token,
            },
            body: JSON.stringify({
              action: 'leave',
              code,
              roomToken: token,
              playerId: msg.playerId,
            }),
          });
        } else {
          bc?.postMessage(msg);
        }
      } catch {
        // Ignore transient network errors
      }
    },
    disconnect: async () => {
      disposed = true;
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
      bc?.close();
    },
  };
}
