import { clampSuspectCount, DEFAULT_SUSPECTS } from '@/lib/difficulty';
import { generateCaseSeed, generateId, normalizeRoomCode } from '@/lib/room-code';
import type {
  AvatarConfig,
  AvatarExpression,
  HintRecord,
  InterrogationMessage,
  InterrogationState,
  InvestigationProgress,
  Player,
  PlayerTheory,
  PlayerVote,
  RevealStep,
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

export function createInitialInterrogationState(
  suspectIds: string[],
): InterrogationState {
  const suspectExpressions: Record<string, AvatarExpression> = {};
  for (const id of suspectIds) {
    suspectExpressions[id] = 'neutral';
  }
  return {
    turnIndex: 0,
    roundNumber: 1,
    messages: [],
    suspectExpressions,
    refusingSuspectIds: [],
  };
}

export function getCurrentTurnPlayer(room: RoomState): Player | null {
  if (room.players.length === 0) return null;
  const idx = (room.interrogation?.turnIndex ?? 0) % room.players.length;
  return room.players[idx] ?? room.players[0];
}

export function recordInterrogationExchange(
  room: RoomState,
  exchange: Omit<InterrogationMessage, 'id' | 'turnNumber' | 'round' | 'createdAt'>,
  now: number = Date.now(),
): RoomState {
  const current =
    room.interrogation ??
    createInitialInterrogationState(
      (room.activeCase?.suspects ?? []).map((s) => s.id),
    );
  const playerCount = Math.max(1, room.players.length);
  const nextTurnIndex = current.turnIndex + 1;
  const nextRound = Math.floor(nextTurnIndex / playerCount) + 1;

  const entry: InterrogationMessage = {
    ...exchange,
    id: generateId('iq'),
    turnNumber: current.turnIndex + 1,
    round: current.roundNumber,
    createdAt: now,
  };

  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const autoUnlockedRound = Math.min(
    3,
    Math.max(currentInv.unlockedClueRound, nextRound),
  ) as 1 | 2 | 3;

  return {
    ...room,
    interrogation: {
      ...current,
      turnIndex: nextTurnIndex,
      roundNumber: nextRound,
      messages: [...current.messages, entry],
      suspectExpressions: {
        ...current.suspectExpressions,
        [exchange.suspectId]: exchange.suspectExpression,
      },
      // Clear single-turn lawyer refusal after a turn advances
      refusingSuspectIds: [],
    },
    investigation: {
      ...currentInv,
      unlockedClueRound: autoUnlockedRound,
    },
    updatedAt: now,
  };
}

export function skipInterrogationTurn(
  room: RoomState,
  now: number = Date.now(),
): RoomState {
  const current =
    room.interrogation ??
    createInitialInterrogationState(
      (room.activeCase?.suspects ?? []).map((s) => s.id),
    );
  const playerCount = Math.max(1, room.players.length);
  const nextTurnIndex = current.turnIndex + 1;
  const nextRound = Math.floor(nextTurnIndex / playerCount) + 1;

  return {
    ...room,
    interrogation: {
      ...current,
      turnIndex: nextTurnIndex,
      roundNumber: nextRound,
      refusingSuspectIds: [],
    },
    updatedAt: now,
  };
}

export function createInitialInvestigationProgress(
  discussionMinutes: number = 3,
): InvestigationProgress {
  const safeMinutes = Math.max(1, Math.min(10, discussionMinutes || 3));
  return {
    unlockedClueRound: 1,
    lostClueIds: [],
    revealedHints: [],
    roomPointsPenalty: 0,
    blockedVoterIds: [],
    discussionStartedAt: null,
    discussionDurationSeconds: safeMinutes * 60,
    theories: [],
  };
}

export function unlockNextClueRound(
  room: RoomState,
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const nextRound = Math.min(3, currentInv.unlockedClueRound + 1) as 1 | 2 | 3;

  return {
    ...room,
    investigation: {
      ...currentInv,
      unlockedClueRound: nextRound,
    },
    updatedAt: now,
  };
}

export function startDiscussionPhase(
  room: RoomState,
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);

  return {
    ...room,
    phase: 'discussion',
    investigation: {
      ...currentInv,
      discussionStartedAt: currentInv.discussionStartedAt ?? now,
    },
    updatedAt: now,
  };
}

export function adjustDiscussionDuration(
  room: RoomState,
  deltaSeconds: number,
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const nextSeconds = Math.max(30, currentInv.discussionDurationSeconds + deltaSeconds);

  return {
    ...room,
    investigation: {
      ...currentInv,
      discussionDurationSeconds: nextSeconds,
    },
    updatedAt: now,
  };
}

export function upsertPlayerTheory(
  room: RoomState,
  theory: Omit<PlayerTheory, 'updatedAt'>,
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const cleanText = theory.theoryText.trim().slice(0, 400);
  if (!cleanText) return room;

  const nextEntry: PlayerTheory = {
    ...theory,
    theoryText: cleanText,
    updatedAt: now,
  };

  const existingIdx = currentInv.theories.findIndex(
    (t) => t.playerId === theory.playerId,
  );
  const nextTheories =
    existingIdx >= 0
      ? currentInv.theories.map((t, i) => (i === existingIdx ? nextEntry : t))
      : [...currentInv.theories, nextEntry];

  return {
    ...room,
    investigation: {
      ...currentInv,
      theories: nextTheories,
    },
    updatedAt: now,
  };
}

export function applyConfirmedHintToRoom(
  room: RoomState,
  hint: HintRecord,
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const currentInt =
    room.interrogation ??
    createInitialInterrogationState(
      (room.activeCase?.suspects ?? []).map((s) => s.id),
    );

  const { consequence } = hint;

  const nextRefusing =
    consequence.affectedSuspectId &&
    !currentInt.refusingSuspectIds.includes(consequence.affectedSuspectId)
      ? [...currentInt.refusingSuspectIds, consequence.affectedSuspectId]
      : currentInt.refusingSuspectIds;

  const nextLostClues =
    consequence.affectedClueId &&
    !currentInv.lostClueIds.includes(consequence.affectedClueId)
      ? [...currentInv.lostClueIds, consequence.affectedClueId]
      : currentInv.lostClueIds;

  const nextBlockedVoters =
    consequence.affectedPlayerId &&
    !currentInv.blockedVoterIds.includes(consequence.affectedPlayerId)
      ? [...currentInv.blockedVoterIds, consequence.affectedPlayerId]
      : currentInv.blockedVoterIds;

  const nextDuration = Math.max(
    45,
    currentInv.discussionDurationSeconds - consequence.timeCutSeconds,
  );

  return {
    ...room,
    interrogation: {
      ...currentInt,
      refusingSuspectIds: nextRefusing,
    },
    investigation: {
      ...currentInv,
      lostClueIds: nextLostClues,
      blockedVoterIds: nextBlockedVoters,
      roomPointsPenalty:
        currentInv.roomPointsPenalty + consequence.pointsPenalty,
      discussionDurationSeconds: nextDuration,
      revealedHints: [...currentInv.revealedHints, hint],
    },
    updatedAt: now,
  };
}

export function startVotingPhase(
  room: RoomState,
  now: number = Date.now(),
): RoomState {
  const blocked = room.investigation?.blockedVoterIds ?? [];
  return {
    ...room,
    phase: 'voting',
    players: room.players.map((p) => ({
      ...p,
      expression: blocked.includes(p.id) ? 'shocked' : 'nervous',
    })),
    voting: {
      startedAt: now,
      votes: [],
      closedAt: null,
    },
    revealStep: 1,
    updatedAt: now,
  };
}

export function castPlayerVote(
  room: RoomState,
  vote: {
    playerId: string;
    playerName: string;
    suspectId: string;
    suspectName: string;
    reactionMs?: number;
  },
  now: number = Date.now(),
): RoomState {
  const blocked = room.investigation?.blockedVoterIds ?? [];
  if (blocked.includes(vote.playerId)) {
    return room;
  }

  const currentVoting = room.voting ?? {
    startedAt: now,
    votes: [],
    closedAt: null,
  };

  const computedReaction = Math.max(
    100,
    vote.reactionMs ?? now - currentVoting.startedAt,
  );

  const entry: PlayerVote = {
    playerId: vote.playerId,
    playerName: vote.playerName,
    suspectId: vote.suspectId,
    suspectName: vote.suspectName,
    votedAt: now,
    reactionMs: computedReaction,
  };

  const existingIdx = currentVoting.votes.findIndex(
    (v) => v.playerId === vote.playerId,
  );
  const nextVotes =
    existingIdx >= 0
      ? currentVoting.votes.map((v, i) => (i === existingIdx ? entry : v))
      : [...currentVoting.votes, entry];

  return {
    ...room,
    players: room.players.map((p) =>
      p.id === vote.playerId ? { ...p, expression: 'confident' } : p,
    ),
    voting: {
      ...currentVoting,
      votes: nextVotes,
    },
    updatedAt: now,
  };
}

export function closeVotingAndStartReveal(
  room: RoomState,
  now: number = Date.now(),
): RoomState {
  const culpritId = room.activeCase?.solution?.culpritId;
  const votes = room.voting?.votes ?? [];

  const updatedPlayers = room.players.map((p) => {
    const vote = votes.find((v) => v.playerId === p.id);
    const won = Boolean(culpritId && vote?.suspectId === culpritId);
    return {
      ...p,
      expression: won ? ('confident' as const) : ('shocked' as const),
    };
  });

  return {
    ...room,
    phase: 'reveal',
    players: updatedPlayers,
    voting: {
      startedAt: room.voting?.startedAt ?? now,
      votes,
      closedAt: now,
    },
    revealStep: 1,
    updatedAt: now,
  };
}

export function setRevealStep(
  room: RoomState,
  step: RevealStep,
  now: number = Date.now(),
): RoomState {
  return {
    ...room,
    revealStep: step,
    updatedAt: now,
  };
}
