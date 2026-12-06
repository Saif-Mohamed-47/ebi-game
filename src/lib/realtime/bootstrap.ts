import type { RoomState } from '@/types/game';

export type BootstrapSource = 'server' | 'snapshot' | 'blocked';

export const BOOTSTRAP_RETRY_BACKOFFS_MS = [
  1_000,
  2_000,
  4_000,
  8_000,
  8_000,
] as const;

/**
 * Pure resolver deciding how `RoomLobby` bootstraps an existing room code.
 * Never fabricates a new lobby room when both server and snapshot are missing.
 */
export function resolveBootstrapSource(params: {
  serverRoom: RoomState | null;
  localEnvelope: { room: RoomState; savedAt: number } | null;
  hasToken: boolean;
  now: number;
}): { source: BootstrapSource; room: RoomState | null } {
  void params.hasToken;
  void params.now;
  if (params.serverRoom) {
    return { source: 'server', room: params.serverRoom };
  }
  if (params.localEnvelope?.room?.code) {
    return { source: 'snapshot', room: params.localEnvelope.room };
  }
  return { source: 'blocked', room: null };
}
