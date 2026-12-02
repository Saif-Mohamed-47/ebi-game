import { clampSuspectCount, DEFAULT_SUSPECTS } from '@/lib/difficulty';
import { generateCaseSeed, generateId, normalizeRoomCode } from '@/lib/room-code';
import type {
  AvatarConfig,
  AvatarExpression,
  Player,
  RoomMode,
  RoomSettings,
  RoomState,
} from '@/types/game';

export const MAX_ROOM_PLAYERS = 12;

export function createInitialRoomState(params: {
  code: string;
  hostPlayer: Omit<Player, 'isHost' | 'isReady' | 'expression' | 'joinedAt'>;
  mode: RoomMode;
  now?: number;
}): RoomState {
  const now = params.now ?? Date.now();
  const code = normalizeRoomCode(params.code);

  const settings: RoomSettings = {
    mode: params.mode,
    suspectCount: DEFAULT_SUSPECTS,
    category: 'fictional',
    egyptianSetting: 'random',
    seed: generateCaseSeed(),
    discussionMinutes: 3,
  };

  const host: Player = {
    ...params.hostPlayer,
    isHost: true,
    isReady: true,
    expression: 'confident',
    joinedAt: now,
  };

  return {
    code,
    phase: 'lobby',
    hostId: host.id,
    settings,
    players: [host],
    createdAt: now,
    updatedAt: now,
  };
}

export function upsertPlayerInRoom(
  room: RoomState,
  incoming: {
    id: string;
    name: string;
    avatar: AvatarConfig;
    expression?: AvatarExpression;
    isReady?: boolean;
  },
  now: number = Date.now(),
): RoomState {
  const cleanName = incoming.name.trim().slice(0, 24) || 'محقق';
  const existingIdx = room.players.findIndex((p) => p.id === incoming.id);

  if (existingIdx >= 0) {
    const nextPlayers = room.players.map((p, idx) =>
      idx === existingIdx
        ? {
            ...p,
            name: cleanName,
            avatar: incoming.avatar,
            expression: incoming.expression ?? p.expression,
            isReady: incoming.isReady ?? p.isReady,
          }
        : p,
    );
    return {
      ...room,
      players: nextPlayers,
      updatedAt: now,
    };
  }

  if (room.players.length >= MAX_ROOM_PLAYERS) {
    return room;
  }

  const newPlayer: Player = {
    id: incoming.id,
    name: cleanName,
    avatar: incoming.avatar,
    expression: incoming.expression ?? 'neutral',
    isHost: incoming.id === room.hostId,
    isReady: incoming.isReady ?? false,
    joinedAt: now,
  };

  return {
    ...room,
    players: [...room.players, newPlayer],
    updatedAt: now,
  };
}

export function removePlayerFromRoom(
  room: RoomState,
  playerId: string,
  now: number = Date.now(),
): RoomState {
  const remaining = room.players.filter((p) => p.id !== playerId);
  if (remaining.length === room.players.length) return room;

  let nextHostId = room.hostId;
  const patched = remaining.map((p, idx) => {
    if (playerId === room.hostId && idx === 0) {
      nextHostId = p.id;
      return { ...p, isHost: true, isReady: true };
    }
    return p;
  });

  return {
    ...room,
    hostId: nextHostId,
    players: patched,
    updatedAt: now,
  };
}

export function updateRoomSettings(
  room: RoomState,
  patch: Partial<RoomSettings>,
  now: number = Date.now(),
): RoomState {
  const nextSuspects =
    patch.suspectCount !== undefined
      ? clampSuspectCount(patch.suspectCount)
      : room.settings.suspectCount;

  return {
    ...room,
    settings: {
      ...room.settings,
      ...patch,
      suspectCount: nextSuspects,
    },
    updatedAt: now,
  };
}

export function setPlayerExpression(
  room: RoomState,
  playerId: string,
  expression: AvatarExpression,
  now: number = Date.now(),
): RoomState {
  return {
    ...room,
    players: room.players.map((p) =>
      p.id === playerId ? { ...p, expression } : p,
    ),
    updatedAt: now,
  };
}

export function setAllPlayersExpression(
  room: RoomState,
  expression: AvatarExpression,
  now: number = Date.now(),
): RoomState {
  return {
    ...room,
    players: room.players.map((p) => ({ ...p, expression })),
    updatedAt: now,
  };
}

export function togglePlayerReady(
  room: RoomState,
  playerId: string,
  now: number = Date.now(),
): RoomState {
  return {
    ...room,
    players: room.players.map((p) =>
      p.id === playerId ? { ...p, isReady: !p.isReady } : p,
    ),
    updatedAt: now,
  };
}

export function addLocalPassAndPlayPlayer(
  room: RoomState,
  name: string,
  avatar: AvatarConfig,
  now: number = Date.now(),
): RoomState {
  return upsertPlayerInRoom(
    room,
    {
      id: generateId('local'),
      name,
      avatar,
      expression: 'neutral',
      isReady: true,
    },
    now,
  );
}
