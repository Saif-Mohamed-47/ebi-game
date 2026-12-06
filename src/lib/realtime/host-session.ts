import type { RoomPhase } from '@/types/game';

export type HostSessionState = 'host' | 'guest' | 'host_lost' | 'unreachable';

export interface ResolveHostSessionInput {
  sessionStatus: number | null;
  sessionRole?: 'host' | 'guest' | null;
  sessionCode?: string | null;
  localPlayerId?: string | null;
  roomHostId?: string | null;
}

/**
 * Pure resolver for the client's authoritative session role.
 * Never derives `host` from `room.hostId === localPlayerId` — only from a verified server `session` response.
 */
export function resolveHostSession(
  input: ResolveHostSessionInput,
): { state: HostSessionState } {
  if (input.sessionStatus === 200) {
    if (input.sessionRole === 'host') {
      return { state: 'host' };
    }
    if (input.sessionRole === 'guest') {
      return { state: 'guest' };
    }
  }

  if (input.sessionCode === 'host_token_required') {
    return { state: 'host_lost' };
  }

  if (
    (input.sessionStatus === 401 || input.sessionStatus === 403) &&
    input.localPlayerId &&
    input.roomHostId &&
    input.localPlayerId === input.roomHostId
  ) {
    return { state: 'host_lost' };
  }

  return { state: 'unreachable' };
}

export type RevealViewState = 'not_reveal' | 'reveal_ready' | 'reveal_loading';

/**
 * Pure resolver for reveal rendering: once `phase === 'reveal'`, never falls back to interrogation.
 */
export function resolveRevealView(params: {
  phase: RoomPhase;
  revealAvailable?: boolean;
  hasSolution: boolean;
}): RevealViewState {
  if (params.phase !== 'reveal') {
    return 'not_reveal';
  }
  if (params.revealAvailable || params.hasSolution) {
    return 'reveal_ready';
  }
  return 'reveal_loading';
}
