import {
  getPresenceAbsentMs,
  isPlayerAbsent,
  resolveActivePhase,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

export type HolderPresence = {
  state: 'present' | 'absent' | 'unknown';
  ageMs: number | null;
  absentAfterMs: number;
};

/**
 * Pure helper evaluating whether the current turn holder is present, absent, or unknown.
 */
export function getHolderPresence(
  room: RoomState,
  playerId: string,
  serverNow: number,
): HolderPresence {
  const absentAfterMs =
    typeof room.presenceAbsentMs === 'number' &&
    Number.isFinite(room.presenceAbsentMs)
      ? room.presenceAbsentMs
      : getPresenceAbsentMs(resolveActivePhase(room));

  const explicit = room.presenceState?.[playerId];
  const player = room.players.find((p) => p.id === playerId);
  const lastSeen =
    room.presence?.[playerId] ??
    (typeof player?.lastSeenAt === 'number' ? player.lastSeenAt : null);

  if (typeof lastSeen === 'number' && Number.isFinite(lastSeen)) {
    const ageMs = Math.max(0, serverNow - lastSeen);
    if (explicit && (explicit.state === 'away' || explicit.state === 'gone')) {
      return { state: 'absent', ageMs, absentAfterMs };
    }
    return {
      state: isPlayerAbsent(room, playerId, serverNow) ? 'absent' : 'present',
      ageMs,
      absentAfterMs,
    };
  }

  if (explicit && (explicit.state === 'away' || explicit.state === 'gone')) {
    return { state: 'absent', ageMs: null, absentAfterMs };
  }

  if (player?.joinedAt && isPlayerAbsent(room, playerId, serverNow)) {
    return {
      state: 'absent',
      ageMs: Math.max(0, serverNow - player.joinedAt),
      absentAfterMs,
    };
  }

  return {
    state: 'unknown',
    ageMs: null,
    absentAfterMs,
  };
}
