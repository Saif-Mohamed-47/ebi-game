import type { RoomMode, RoomState } from '@/types/game';

export function resolveRoomMode(params: {
  urlMode: RoomMode;
  roomMode?: RoomMode | null;
}): RoomMode {
  return params.roomMode ?? params.urlMode;
}

export function resolveStartAction(
  room: Pick<RoomState, 'settings'>,
): 'duel_start' | 'interrogation' {
  return room.settings.mode === 'duel' ? 'duel_start' : 'interrogation';
}

export function shouldSkipBriefing(room: Pick<RoomState, 'settings'>): boolean {
  return room.settings.mode !== 'duel';
}

export function resolveInviteMode(
  mode: RoomMode,
): 'duel' | 'online' | 'single_phone' {
  if (mode === 'duel') return 'duel';
  if (mode === 'single_phone') return 'single_phone';
  return 'online';
}
