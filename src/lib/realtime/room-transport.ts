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
  | { type: 'player:upsert'; player: Omit<Player, 'isHost' | 'joinedAt'>; senderId: string }
  | { type: 'player:leave'; playerId: string; senderId: string }
  | { type: 'player:toggle_ready'; playerId: string; senderId: string }
  | { type: 'theory:append'; theory: PlayerTheory; senderId: string };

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

export function saveRoomSnapshotLocal(room: RoomState): void {
  if (typeof window === 'undefined') return;
  try {
    purgeLegacyEbiStorage();
    const cleanRoom = sanitizeRoomForLocalStorage(room);
    window.localStorage.setItem(
      `${LOCAL_ROOM_STORAGE_PREFIX}${room.code}`,
      JSON.stringify(cleanRoom),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadRoomSnapshotLocal(code: string): RoomState | null {
  if (typeof window === 'undefined') return null;
  try {
    purgeLegacyEbiStorage();
    const raw = window.localStorage.getItem(`${LOCAL_ROOM_STORAGE_PREFIX}${code}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RoomState;
    return parsed?.activeCase ? sanitizeRoomForLocalStorage(parsed) : parsed;
  } catch {
    return null;
  }
}

export async function fetchRoomFromLocalServer(
  code: string,
  roomToken?: string | null,
): Promise<RoomState | null> {
  if (!roomToken) return null;
  const maxAttempts = 3; // Initial attempt + 2 retries for serverless cold-start propagation
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`/api/rooms?code=${encodeURIComponent(code)}`, {
        cache: 'no-store',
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
    }
    if (attempt < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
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

    channel
      .on('broadcast', { event: 'ebi_msg' }, ({ payload }) => {
        if (payload && typeof payload === 'object') {
          onMessage(payload as RoomWireMessage);
        }
      })
      .on('presence', { event: 'leave' }, ({ key }) => {
        if (key && key !== localPlayerId) {
          onMessage({ type: 'player:leave', playerId: key, senderId: key });
        }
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
      },
      disconnect: async () => {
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
    return `${r.updatedAt}:${r.players.length}:${r.phase}:${r.hostId}:${r.voting?.votes?.length ?? 0}:${r.interrogation?.messages?.length ?? 0}:${theories.length}:${lastTheoryId}`;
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
