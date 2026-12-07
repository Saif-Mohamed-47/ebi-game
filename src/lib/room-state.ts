import { sanitizeAvatarConfig } from '@/lib/avatar';
import {
  clampSuspectCount,
  computeInterrogationBudget,
  DEFAULT_SUSPECTS,
} from '@/lib/difficulty';
import { generateCaseSeed, generateId, normalizeRoomCode } from '@/lib/room-code';
import type {
  AvatarConfig,
  AvatarExpression,
  ForensicRequestRecord,
  HintRecord,
  InterrogationMessage,
  InterrogationState,
  InvestigationProgress,
  Player,
  PlayerTheory,
  PlayerVote,
  RevealStep,
  RoomMode,
  RoomPhase,
  RoomSettings,
  RoomState,
} from '@/types/game';

export const MAX_ROOM_PLAYERS = 12;
export const PRESENCE_ABSENT_MS = 25_000;
export const INTERROGATION_PRESENCE_ABSENT_MS = 15_000;
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const INTERROGATION_HEARTBEAT_INTERVAL_MS = 5_000;

export function getPresenceAbsentMs(phase?: RoomPhase): number {
  return phase === 'interrogation'
    ? INTERROGATION_PRESENCE_ABSENT_MS
    : PRESENCE_ABSENT_MS;
}

/**
 * Single source of truth for the effective room phase across server gates and auto-skip.
 * If an activeCase + interrogation state are already initialized during `case_briefing`,
 * treats the effective phase as `'interrogation'` so brief sync lag never causes false 400s.
 */
export function resolveActivePhase(room: RoomState): RoomPhase {
  if (
    room.activeCase &&
    room.interrogation &&
    (room.phase === 'case_briefing' || room.phase === 'interrogation')
  ) {
    return 'interrogation';
  }
  return room.phase;
}

/**
 * Tolerant client render-phase resolver: if an activeCase + interrogation state
 * already exist while `room.phase` lagged at `lobby` or `case_briefing`,
 * renders `'interrogation'` immediately.
 */
export function resolveRenderPhase(room: RoomState): RoomPhase {
  if (room.settings.mode === 'duel') {
    return room.phase;
  }
  if (room.phase === 'duel') {
    return 'duel';
  }
  if (
    room.activeCase &&
    room.interrogation &&
    (room.phase === 'lobby' || room.phase === 'case_briefing')
  ) {
    return 'interrogation';
  }
  return resolveActivePhase(room);
}

export function recordPlayerPresence(
  room: RoomState,
  playerId: string,
  now: number = Date.now(),
  state: 'active' | 'away' | 'gone' = 'active',
): RoomState {
  const cleanId = playerId.trim();
  if (!cleanId) return room;
  return {
    ...room,
    presence: {
      ...(room.presence ?? {}),
      [cleanId]: state === 'active' ? now : (room.presence?.[cleanId] ?? now),
    },
    presenceState: {
      ...(room.presenceState ?? {}),
      [cleanId]: { at: now, state },
    },
  };
}

export function isPlayerAbsent(
  room: RoomState,
  playerId: string,
  now: number = Date.now(),
): boolean {
  if (room.settings.mode === 'single_phone') return false;

  const explicit = room.presenceState?.[playerId];
  if (explicit && (explicit.state === 'away' || explicit.state === 'gone')) {
    return true;
  }

  if (!room.presence) return false;

  const absentThresholdMs = getPresenceAbsentMs(resolveActivePhase(room));
  const phaseStartedAt =
    typeof room.phaseStartedAt === 'number' &&
    Number.isFinite(room.phaseStartedAt)
      ? room.phaseStartedAt
      : 0;
  const graceMs = INTERROGATION_HEARTBEAT_INTERVAL_MS + 10_000;
  const lastSeen = room.presence[playerId];
  if (typeof lastSeen === 'number' && Number.isFinite(lastSeen)) {
    if (
      phaseStartedAt > 0 &&
      lastSeen < phaseStartedAt &&
      now - phaseStartedAt <= graceMs
    ) {
      return false;
    }
    const effectiveLastSeen = Math.max(lastSeen, phaseStartedAt);
    return now - effectiveLastSeen > absentThresholdMs;
  }

  if (phaseStartedAt > 0 && now - phaseStartedAt <= graceMs) {
    return false;
  }
  const player = room.players.find((p) => p.id === playerId);
  const baseline = Math.max(phaseStartedAt, player?.joinedAt ?? room.createdAt);
  return now - baseline > absentThresholdMs;
}

export function getConnectedPlayers(
  room: RoomState,
  now: number = Date.now(),
): Player[] {
  return room.players.filter((p) => !isPlayerAbsent(room, p.id, now));
}

export function handlePeerDisconnect(
  room: RoomState,
  offlinePlayerIds: string[],
  playerId: string,
  reason: 'presence' | 'explicit' = 'presence',
  now: number = Date.now(),
): { room: RoomState; offlinePlayerIds: string[] } {
  if (reason === 'explicit' || room.phase === 'lobby') {
    return {
      room: removePlayerFromRoom(room, playerId, now),
      offlinePlayerIds: offlinePlayerIds.filter((id) => id !== playerId),
    };
  }

  const exists = room.players.some((p) => p.id === playerId);
  if (!exists || offlinePlayerIds.includes(playerId)) {
    return { room, offlinePlayerIds };
  }
  return {
    room,
    offlinePlayerIds: [...offlinePlayerIds, playerId],
  };
}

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
    joinedAt?: number;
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
            avatar: sanitizeAvatarConfig(incoming.avatar),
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

  const preservedJoinedAt =
    room.formerPlayerJoinedAt?.[incoming.id] ?? incoming.joinedAt ?? now;

  const newPlayer: Player = {
    id: incoming.id,
    name: cleanName,
    avatar: sanitizeAvatarConfig(incoming.avatar),
    expression: incoming.expression ?? 'neutral',
    isHost: incoming.id === room.hostId,
    isReady: incoming.isReady ?? false,
    joinedAt: preservedJoinedAt,
  };

  const nextPlayers = [...room.players];
  const turnOrder = room.interrogation?.turnOrder;

  if (turnOrder && turnOrder.includes(incoming.id)) {
    const targetIdx = turnOrder.indexOf(incoming.id);
    const insertBeforeIdx = nextPlayers.findIndex((p) => {
      const pIdx = turnOrder.indexOf(p.id);
      return pIdx !== -1 && pIdx > targetIdx;
    });
    if (insertBeforeIdx >= 0) {
      nextPlayers.splice(insertBeforeIdx, 0, newPlayer);
    } else {
      nextPlayers.push(newPlayer);
    }
  } else {
    const insertBeforeIdx = nextPlayers.findIndex((p) => p.joinedAt > newPlayer.joinedAt);
    if (insertBeforeIdx >= 0) {
      nextPlayers.splice(insertBeforeIdx, 0, newPlayer);
    } else {
      nextPlayers.push(newPlayer);
    }
  }

  return {
    ...room,
    players: nextPlayers,
    updatedAt: now,
  };
}

export function removePlayerFromRoom(
  room: RoomState,
  playerId: string,
  now: number = Date.now(),
): RoomState {
  const removedPlayer = room.players.find((p) => p.id === playerId);
  if (!removedPlayer) return room;

  const remaining = room.players.filter((p) => p.id !== playerId);

  let nextHostId = room.hostId;
  const patched = remaining.map((p, idx) => {
    if (playerId === room.hostId && idx === 0) {
      nextHostId = p.id;
      return { ...p, isHost: true, isReady: true };
    }
    return p;
  });

  let nextPresence = room.presence;
  if (nextPresence && Object.prototype.hasOwnProperty.call(nextPresence, playerId)) {
    nextPresence = { ...nextPresence };
    delete nextPresence[playerId];
  }

  return {
    ...room,
    hostId: nextHostId,
    players: patched,
    presence: nextPresence,
    formerPlayerJoinedAt: {
      ...(room.formerPlayerJoinedAt ?? {}),
      [removedPlayer.id]:
        room.formerPlayerJoinedAt?.[removedPlayer.id] ?? removedPlayer.joinedAt,
    },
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
  playerIds: string[] = [],
  questionBudget?: number,
): InterrogationState {
  const suspectExpressions: Record<string, AvatarExpression> = {};
  for (const id of suspectIds) {
    suspectExpressions[id] = 'neutral';
  }
  const budget =
    questionBudget ??
    computeInterrogationBudget({
      playerCount: Math.max(1, playerIds.length),
      suspectCount: Math.max(3, suspectIds.length),
    });
  return {
    turnIndex: 0,
    roundNumber: 1,
    turnOrder: [...playerIds],
    questionBudget: budget,
    questionsUsed: 0,
    foundContradictionIds: [],
    messages: [],
    suspectExpressions,
    refusingSuspectIds: [],
  };
}

export function computeClueUnlock(params: {
  questionsUsed: number;
  questionBudget: number;
  foundContradictions: number;
}): 1 | 2 | 3 {
  const budget = Math.max(6, params.questionBudget || 6);
  if (
    params.foundContradictions >= 2 ||
    params.questionsUsed >= Math.ceil(budget * 0.8)
  ) {
    return 3;
  }
  if (
    params.foundContradictions >= 1 ||
    params.questionsUsed >= Math.ceil(budget * 0.45)
  ) {
    return 2;
  }
  return 1;
}

export function getInterrogationBudgetStatus(room: RoomState): {
  budget: number;
  used: number;
  remaining: number;
  canAskMore: boolean;
} {
  const fallbackBudget = computeInterrogationBudget({
    playerCount: Math.max(1, room.players.length),
    suspectCount: room.activeCase?.suspects.length ?? room.settings.suspectCount,
  });
  const budget = room.interrogation?.questionBudget ?? fallbackBudget;
  const used =
    room.interrogation?.questionsUsed ??
    room.interrogation?.messages.length ??
    0;
  const remaining = Math.max(0, budget - used);
  return {
    budget,
    used,
    remaining,
    canAskMore: remaining > 0,
  };
}

/**
 * Player-facing question counter derived strictly from real questions asked vs budget
 * (never from internal `turnIndex` / `roundNumber` which advance on skips).
 */
export function getPlayerFacingProgress(room: RoomState): {
  asked: number;
  questionNumber: number;
  budget: number;
  remaining: number;
  canAskMore: boolean;
} {
  const s = getInterrogationBudgetStatus(room);
  return {
    asked: s.used,
    questionNumber: s.used >= s.budget ? s.budget : s.used + 1,
    budget: s.budget,
    remaining: s.remaining,
    canAskMore: s.canAskMore,
  };
}

export function getMaxForensicRequests(suspectCount: number): number {
  return suspectCount >= 7 ? 3 : 2;
}

export function recordForensicRequestInRoom(
  room: RoomState,
  params: {
    testId: string;
    requestedByPlayerId: string;
    requestedByName: string;
    resultAr: string;
    questionCost: number;
  },
  now: number = Date.now(),
): RoomState {
  const current =
    room.interrogation ??
    createInitialInterrogationState(
      (room.activeCase?.suspects ?? []).map((s) => s.id),
      room.players.map((p) => p.id),
    );
  const budgetStatus = getInterrogationBudgetStatus(room);
  const used = Math.max(budgetStatus.used, current.messages.length);
  const nextUsed = used + Math.max(1, params.questionCost);
  const entry = {
    testId: params.testId,
    requestedByPlayerId: params.requestedByPlayerId,
    requestedByName: params.requestedByName,
    turnNumber: current.turnIndex + 1,
    resultAr: params.resultAr,
    at: now,
  };

  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const computedRound = computeClueUnlock({
    questionsUsed: nextUsed,
    questionBudget: budgetStatus.budget,
    foundContradictions: (current.foundContradictionIds ?? []).length,
  });
  const autoUnlockedRound = Math.min(
    3,
    Math.max(currentInv.unlockedClueRound, computedRound),
  ) as 1 | 2 | 3;

  return {
    ...room,
    interrogation: {
      ...current,
      questionBudget: budgetStatus.budget,
      questionsUsed: nextUsed,
      forensicRequests: [...(current.forensicRequests ?? []), entry],
    },
    investigation: {
      ...currentInv,
      unlockedClueRound: autoUnlockedRound,
    },
    updatedAt: now,
  };
}

export function extendInterrogationBudget(
  room: RoomState,
  extraTurns: number = 2,
  penaltyPoints: number = 2,
  now: number = Date.now(),
): RoomState {
  const current =
    room.interrogation ??
    createInitialInterrogationState(
      (room.activeCase?.suspects ?? []).map((s) => s.id),
      room.players.map((p) => p.id),
    );
  const currentStatus = getInterrogationBudgetStatus(room);
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  return {
    ...room,
    interrogation: {
      ...current,
      questionBudget: currentStatus.budget + extraTurns,
    },
    investigation: {
      ...currentInv,
      roomPointsPenalty: currentInv.roomPointsPenalty + penaltyPoints,
    },
    updatedAt: now,
  };
}

export function getRawTurnSlotPlayer(room: RoomState): Player | null {
  if (room.players.length === 0) return null;
  if (room.interrogation?.activeMakeupPlayerId) {
    const makeupPlayer = room.players.find(
      (p) => p.id === room.interrogation!.activeMakeupPlayerId,
    );
    if (makeupPlayer) return makeupPlayer;
  }
  const order =
    room.interrogation?.turnOrder && room.interrogation.turnOrder.length > 0
      ? room.interrogation.turnOrder
      : room.players.map((p) => p.id);

  if (order.length === 0) return room.players[0] ?? null;

  const turnIndex = room.interrogation?.turnIndex ?? 0;
  const startOffset = ((turnIndex % order.length) + order.length) % order.length;

  for (let i = 0; i < order.length; i++) {
    const candidateId = order[(startOffset + i) % order.length];
    const player = room.players.find((p) => p.id === candidateId);
    if (player) {
      return player;
    }
  }

  return room.players[0] ?? null;
}

export function getCurrentTurnPlayer(
  room: RoomState,
  now: number = Date.now(),
): Player | null {
  if (room.players.length === 0) return null;
  if (room.players.length === 1) return room.players[0] ?? null;

  if (room.settings.mode !== 'single_phone' && room.presence) {
    const connected = getConnectedPlayers(room, now);
    if (connected.length === 1) {
      return connected[0] ?? null;
    }
  }

  return getRawTurnSlotPlayer(room);
}

export function reconcileInterrogationRoster(
  room: RoomState,
  now: number = Date.now(),
): {
  room: RoomState;
  changed: boolean;
  addedIds: string[];
  removedIds: string[];
} {
  const current = room.interrogation;
  if (!current) {
    return { room, changed: false, addedIds: [], removedIds: [] };
  }

  const playerSet = new Set(room.players.map((p) => p.id));
  const seen = new Set<string>();
  const kept: string[] = [];
  const removedIds: string[] = [];

  for (const id of current.turnOrder ?? []) {
    if (!id) continue;
    if (!playerSet.has(id)) {
      if (!removedIds.includes(id)) removedIds.push(id);
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      kept.push(id);
    }
  }

  const missingPlayers = room.players
    .filter((p) => !seen.has(p.id))
    .sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  const addedIds = missingPlayers.map((p) => p.id);
  const nextOrder = [...kept, ...addedIds];

  const computed = computeInterrogationBudget({
    playerCount: Math.max(1, nextOrder.length),
    suspectCount:
      room.activeCase?.suspects.length ?? room.settings.suspectCount,
  });
  const used = current.questionsUsed ?? current.messages.length;
  const hasExtendedOrPenalty = (room.investigation?.roomPointsPenalty ?? 0) > 0;
  const started = used > 0 || current.messages.length > 0 || hasExtendedOrPenalty;
  const nextBudget = started ? (current.questionBudget ?? computed) : computed;

  const prevOrder = current.turnOrder ?? [];
  const orderChanged =
    prevOrder.length !== nextOrder.length ||
    prevOrder.some((id, idx) => id !== nextOrder[idx]);
  const budgetChanged = current.questionBudget !== nextBudget;
  const changed = orderChanged || budgetChanged;

  if (!changed) {
    return { room, changed: false, addedIds: [], removedIds: [] };
  }

  void now;
  return {
    room: {
      ...room,
      interrogation: {
        ...current,
        turnOrder: nextOrder,
        questionBudget: nextBudget,
      },
    },
    changed: true,
    addedIds,
    removedIds,
  };
}

export function alignTurnIndexToPlayer(
  room: RoomState,
  targetPlayerId: string,
  now: number = Date.now(),
): RoomState {
  const reconciledRoom = room.interrogation
    ? reconcileInterrogationRoster(room, now).room
    : room;
  const current =
    reconciledRoom.interrogation ??
    createInitialInterrogationState(
      (reconciledRoom.activeCase?.suspects ?? []).map((s) => s.id),
      reconciledRoom.players.map((p) => p.id),
    );
  const order =
    current.turnOrder && current.turnOrder.length > 0
      ? current.turnOrder
      : reconciledRoom.players.map((p) => p.id);
  if (order.length <= 1 || !order.includes(targetPlayerId)) {
    return reconciledRoom;
  }

  const orderCount = order.length;
  for (let step = 0; step < orderCount; step += 1) {
    const candidateIndex = current.turnIndex + step;
    const candidateId =
      order[((candidateIndex % orderCount) + orderCount) % orderCount];
    if (candidateId === targetPlayerId) {
      if (step === 0) return reconciledRoom;
      const nextRound = Math.floor(candidateIndex / orderCount) + 1;
      return {
        ...reconciledRoom,
        interrogation: {
          ...current,
          turnOrder:
            current.turnOrder && current.turnOrder.length > 0
              ? current.turnOrder
              : order,
          turnIndex: candidateIndex,
          roundNumber: nextRound,
        },
        updatedAt: now,
      };
    }
  }

  return room;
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
      room.players.map((p) => p.id),
    );
  const order =
    current.turnOrder && current.turnOrder.length > 0
      ? current.turnOrder
      : (room.players.length > 0 ? room.players.map((p) => p.id) : [exchange.playerId]);
  const orderCount = Math.max(1, order.length);
  let nextTurnIndex = current.turnIndex + 1;
  let nextRound = Math.floor(nextTurnIndex / orderCount) + 1;
  const nextMakeupQueue = [...(current.makeupQueue ?? [])];
  let nextActiveMakeup: string | null = null;

  if (current.activeMakeupPlayerId) {
    if (nextMakeupQueue.length > 0) {
      nextActiveMakeup = nextMakeupQueue.shift() ?? null;
      nextTurnIndex = current.turnIndex;
      nextRound = current.roundNumber;
    }
  } else if (
    (current.turnIndex + 1) % orderCount === 0 &&
    nextMakeupQueue.length > 0
  ) {
    nextActiveMakeup = nextMakeupQueue.shift() ?? null;
    nextTurnIndex = current.turnIndex;
    nextRound = current.roundNumber;
  }

  const entry: InterrogationMessage = {
    ...exchange,
    id: generateId('iq'),
    turnNumber: current.turnIndex + 1,
    round: current.roundNumber,
    createdAt: now,
  };

  const nextQuestionsUsed =
    (current.questionsUsed ?? current.messages.length) + 1;
  const nextFoundIds =
    exchange.contradictionId &&
    !(current.foundContradictionIds ?? []).includes(exchange.contradictionId)
      ? [...(current.foundContradictionIds ?? []), exchange.contradictionId]
      : [...(current.foundContradictionIds ?? [])];

  const budget =
    current.questionBudget ??
    computeInterrogationBudget({
      playerCount: Math.max(1, room.players.length),
      suspectCount:
        room.activeCase?.suspects.length ?? room.settings.suspectCount,
    });

  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const computedRound = computeClueUnlock({
    questionsUsed: nextQuestionsUsed,
    questionBudget: budget,
    foundContradictions: nextFoundIds.length,
  });
  const autoUnlockedRound = Math.min(
    3,
    Math.max(currentInv.unlockedClueRound, computedRound),
  ) as 1 | 2 | 3;

  return {
    ...room,
    interrogation: {
      ...current,
      turnOrder: current.turnOrder && current.turnOrder.length > 0 ? current.turnOrder : order,
      turnIndex: nextTurnIndex,
      roundNumber: nextRound,
      makeupQueue: nextMakeupQueue,
      activeMakeupPlayerId: nextActiveMakeup,
      questionBudget: budget,
      questionsUsed: nextQuestionsUsed,
      foundContradictionIds: nextFoundIds,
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
      room.players.map((p) => p.id),
    );
  const order =
    current.turnOrder && current.turnOrder.length > 0
      ? current.turnOrder
      : (room.players.length > 0 ? room.players.map((p) => p.id) : []);
  const orderCount = Math.max(1, order.length);

  let stepToTake = 1;
  if (order.length > 1) {
    let foundConnected = false;
    for (let step = 1; step <= orderCount; step += 1) {
      const candidateIndex = current.turnIndex + step;
      const candidateId =
        order[((candidateIndex % orderCount) + orderCount) % orderCount];
      const inRoom = room.players.some((p) => p.id === candidateId);
      if (inRoom && !isPlayerAbsent(room, candidateId, now)) {
        stepToTake = step;
        foundConnected = true;
        break;
      }
    }
    if (!foundConnected) {
      for (let step = 1; step <= orderCount; step += 1) {
        const candidateIndex = current.turnIndex + step;
        const candidateId =
          order[((candidateIndex % orderCount) + orderCount) % orderCount];
        if (room.players.some((p) => p.id === candidateId)) {
          stepToTake = step;
          break;
        }
      }
    }
  }

  let nextTurnIndex = current.turnIndex + stepToTake;
  let nextRound = Math.floor(nextTurnIndex / orderCount) + 1;
  const nextMakeupQueue = [...(current.makeupQueue ?? [])];
  let nextActiveMakeup: string | null = null;
  if (current.activeMakeupPlayerId) {
    if (nextMakeupQueue.length > 0) {
      nextActiveMakeup = nextMakeupQueue.shift() ?? null;
      nextTurnIndex = current.turnIndex;
      nextRound = current.roundNumber;
    } else {
      nextTurnIndex = current.turnIndex + 1;
      nextRound = Math.floor(nextTurnIndex / orderCount) + 1;
    }
  }

  return {
    ...room,
    interrogation: {
      ...current,
      turnOrder: current.turnOrder && current.turnOrder.length > 0 ? current.turnOrder : order,
      turnIndex: nextTurnIndex,
      roundNumber: nextRound,
      makeupQueue: nextMakeupQueue,
      activeMakeupPlayerId: nextActiveMakeup,
      refusingSuspectIds: [],
    },
    updatedAt: now,
  };
}

export interface ResolvedTurnState {
  slotPlayerId: string | null;
  activePlayerId: string | null;
  absentPlayerIds: string[];
  canAutoSkip: boolean;
}

/**
 * Unified turn-ownership & auto-skip eligibility check shared by server and client.
 */
export function resolveTurnState(
  room: RoomState,
  now: number = Date.now(),
  options?: { isHydrating?: boolean },
): ResolvedTurnState {
  const slotPlayer = getRawTurnSlotPlayer(room);
  if (options?.isHydrating) {
    return {
      slotPlayerId: slotPlayer?.id ?? null,
      activePlayerId: slotPlayer?.id ?? null,
      absentPlayerIds: [],
      canAutoSkip: false,
    };
  }
  const activePlayer = getCurrentTurnPlayer(room, now);
  const absentPlayerIds = room.players
    .filter((p) => isPlayerAbsent(room, p.id, now))
    .map((p) => p.id);
  const connected = getConnectedPlayers(room, now);
  const canAutoSkip =
    resolveActivePhase(room) === 'interrogation' &&
    room.settings.mode !== 'single_phone' &&
    room.players.length > 1 &&
    Boolean(slotPlayer) &&
    isPlayerAbsent(room, slotPlayer!.id, now) &&
    connected.length > 0;

  return {
    slotPlayerId: slotPlayer?.id ?? null,
    activePlayerId: activePlayer?.id ?? null,
    absentPlayerIds,
    canAutoSkip,
  };
}

/**
 * Automatically skips the current turn holder if they are absent (stale presence)
 * in online/duel mode and at least one connected player remains.
 */
export function autoSkipAbsentTurnHolder(
  room: RoomState,
  now: number = Date.now(),
): { room: RoomState; skipped: boolean; skippedPlayer?: Player } {
  if (resolveActivePhase(room) !== 'interrogation') {
    return { room, skipped: false };
  }
  if (room.settings.mode === 'single_phone') {
    return { room, skipped: false };
  }
  if (!room.interrogation || room.players.length <= 1) {
    return { room, skipped: false };
  }

  const slotPlayer = getRawTurnSlotPlayer(room);
  if (!slotPlayer || !isPlayerAbsent(room, slotPlayer.id, now)) {
    return { room, skipped: false };
  }

  const currentRound = room.interrogation.roundNumber;
  const alreadySkippedThisRound = (room.interrogation.skippedSlots ?? []).some(
    (s) => s.playerId === slotPlayer.id && s.roundNumber === currentRound,
  );
  if (alreadySkippedThisRound) {
    return { room, skipped: false };
  }

  const connected = getConnectedPlayers(room, now);
  if (connected.length === 0) {
    return { room, skipped: false };
  }

  const next = skipInterrogationTurn(room, now);
  if (
    !next.interrogation ||
    next.interrogation.turnIndex === room.interrogation.turnIndex
  ) {
    return { room, skipped: false };
  }

  const nextSkippedSlots = [
    ...(next.interrogation.skippedSlots ?? []),
    { playerId: slotPlayer.id, roundNumber: currentRound },
  ];

  return {
    room: {
      ...next,
      interrogation: {
        ...next.interrogation,
        skippedSlots: nextSkippedSlots,
        lastAutoSkip: {
          playerId: slotPlayer.id,
          playerName: slotPlayer.name,
          at: now,
          turnIndex: next.interrogation.turnIndex,
          roundNumber: currentRound,
        },
      },
    },
    skipped: true,
    skippedPlayer: slotPlayer,
  };
}

/**
 * Seeds `phaseStartedAt` and presence for every player in `turnOrder` at phase start.
 */
export function seedInterrogationPhasePresence(
  room: RoomState,
  now: number = Date.now(),
): RoomState {
  const order =
    room.interrogation?.turnOrder && room.interrogation.turnOrder.length > 0
      ? room.interrogation.turnOrder
      : room.players.map((p) => p.id);
  let seeded: RoomState = {
    ...room,
    phaseStartedAt: now,
  };
  for (const pid of order) {
    seeded = recordPlayerPresence(seeded, pid, now);
  }
  return seeded;
}

/**
 * Grants a makeup slot at the end of the current round when a previously skipped
 * player sends an authenticated request while the room is still in the same round.
 */
export function restoreSkippedTurnIfEligible(
  room: RoomState,
  playerId: string,
  now: number = Date.now(),
): { room: RoomState; restored: boolean } {
  if (resolveActivePhase(room) !== 'interrogation' || !room.interrogation) {
    return { room, restored: false };
  }
  if (room.settings.mode === 'single_phone') {
    return { room, restored: false };
  }
  const currentRound = room.interrogation.roundNumber;
  const skippedSlots = room.interrogation.skippedSlots ?? [];
  const targetIdx = skippedSlots.findIndex(
    (s) =>
      s.playerId === playerId &&
      s.roundNumber === currentRound &&
      s.restoredAt === undefined,
  );
  if (targetIdx === -1) {
    return { room, restored: false };
  }

  const orderCount = Math.max(1, room.interrogation.turnOrder.length || room.players.length);
  const restoredTurnIndex = currentRound * orderCount - 1;
  const nextSkippedSlots = skippedSlots.map((s, idx) =>
    idx === targetIdx
      ? { ...s, restoredAt: now, restoredTurnIndex }
      : s,
  );
  const existingQueue = room.interrogation.makeupQueue ?? [];
  const nextMakeupQueue =
    existingQueue.includes(playerId) ||
    room.interrogation.activeMakeupPlayerId === playerId
      ? existingQueue
      : [...existingQueue, playerId];

  const prevSkip = room.interrogation.lastAutoSkip;
  const nextLastAutoSkip =
    prevSkip &&
    prevSkip.playerId === playerId &&
    (prevSkip.roundNumber === undefined || prevSkip.roundNumber === currentRound)
      ? {
          ...prevSkip,
          restoredAt: now,
          restoredTurnIndex,
        }
      : prevSkip;

  return {
    room: {
      ...room,
      interrogation: {
        ...room.interrogation,
        skippedSlots: nextSkippedSlots,
        makeupQueue: nextMakeupQueue,
        ...(nextLastAutoSkip ? { lastAutoSkip: nextLastAutoSkip } : {}),
      },
    },
    restored: true,
  };
}

export interface TurnSkippedPayload {
  playerId: string;
  playerName: string;
  at: number;
  turnIndex: number;
  reason: 'absent' | 'manual';
}

export function buildSkipEventKey(skip: {
  playerId: string;
  turnIndex: number;
}): string {
  return `${skip.playerId}:${skip.turnIndex}`;
}

/**
 * Applies an explicit `turn:skipped` event once per (playerId, turnIndex).
 */
export function applyTurnSkippedEvent(
  room: RoomState,
  event: TurnSkippedPayload,
): { room: RoomState; applied: boolean } {
  if (room.phase !== 'interrogation' || !room.interrogation) {
    return { room, applied: false };
  }
  const prev = room.interrogation.lastAutoSkip;
  if (
    prev &&
    prev.playerId === event.playerId &&
    event.turnIndex <= room.interrogation.turnIndex
  ) {
    return { room, applied: false };
  }
  const nextTurnIndex = Math.max(room.interrogation.turnIndex, event.turnIndex);
  return {
    room: {
      ...room,
      interrogation: {
        ...room.interrogation,
        turnIndex: nextTurnIndex,
        lastAutoSkip: {
          playerId: event.playerId,
          playerName: event.playerName,
          at: event.at,
          turnIndex: nextTurnIndex,
          ...(event.reason === 'manual' ? { reason: 'manual' as const } : {}),
        },
      },
      updatedAt: Math.max(room.updatedAt, event.at),
    },
    applied: true,
  };
}

export const AUTO_SKIP_BANNER_WINDOW_MS = 12_000;
export const AUTO_SKIP_BANNER_MAX_AGE_MS = 10 * 60_000;

export interface AutoSkipAnnouncement {
  key: string;
  text: string;
  persistent: boolean;
}

export function isAutoSkipSeen(key: string, seenKeys: Set<string>): boolean {
  return seenKeys.has(key);
}

export function markAutoSkipSeen(key: string, seenKeys: Set<string>): void {
  seenKeys.add(key);
}

/**
 * Pure room-wide skip announcement resolver derived directly from room state.
 * Visible while `lastAutoSkip` is the latest transition in the room and < 10 minutes old.
 */
export function resolveAutoSkipAnnouncement(input: {
  room: RoomState;
  localPlayerId: string;
  nowEst: number;
}): AutoSkipAnnouncement | null {
  const { room, localPlayerId, nowEst } = input;
  if (room.settings.mode === 'single_phone') return null;
  if (room.phase !== 'interrogation') return null;
  const interrogation = room.interrogation;
  const skip = interrogation?.lastAutoSkip;
  if (!interrogation || !skip) return null;

  const eventTurnIndex =
    typeof skip.turnIndex === 'number' && Number.isFinite(skip.turnIndex)
      ? skip.turnIndex
      : interrogation.turnIndex;

  // Hide once a newer question or turn transition has moved past this skip event.
  if (interrogation.turnIndex > eventTurnIndex) {
    return null;
  }
  const latestMessage =
    interrogation.messages[interrogation.messages.length - 1];
  if (latestMessage && latestMessage.createdAt > skip.at) {
    return null;
  }

  if (nowEst - skip.at >= AUTO_SKIP_BANNER_MAX_AGE_MS) {
    return null;
  }

  const key = buildSkipEventKey({
    playerId: skip.playerId,
    turnIndex: eventTurnIndex,
  });

  const nextHolder =
    getRawTurnSlotPlayer(room) ?? getCurrentTurnPlayer(room, nowEst);
  const nextName = nextHolder?.name ?? 'المحقق التالي';
  const isManual = skip.reason === 'manual';

  if (skip.playerId === localPlayerId) {
    return {
      key,
      text: isManual
        ? `اتخطى دورك، الدور بقى على ${nextName}`
        : `دورك اتخطى وانت غايب، الدور بقى على ${nextName}`,
      persistent: true,
    };
  }

  return {
    key,
    text: isManual
      ? `اتخطى دور ${skip.playerName}`
      : `تم تخطي ${skip.playerName} لأنه غايب`,
    persistent: false,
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

function resolveTheoryKey(t: PlayerTheory): string {
  return t.id?.trim() || `${t.playerId}:${t.timestamp ?? t.updatedAt ?? 0}`;
}

/**
 * Merges two theory arrays append-only by unique theory `id` (preserving chronological order).
 */
export function mergeTheoriesById(
  baseList: PlayerTheory[] = [],
  incomingList: PlayerTheory[] = [],
): PlayerTheory[] {
  const byKey = new Map<string, PlayerTheory>();
  for (const item of [...baseList, ...incomingList]) {
    if (!item || !item.theoryText?.trim()) continue;
    const normalized: PlayerTheory = {
      ...item,
      id: resolveTheoryKey(item),
      timestamp: item.timestamp ?? item.updatedAt ?? 0,
      updatedAt: item.updatedAt ?? item.timestamp ?? 0,
    };
    const key = normalized.id;
    const prev = byKey.get(key);
    if (!prev || normalized.updatedAt >= prev.updatedAt) {
      byKey.set(key, normalized);
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) => (a.timestamp ?? a.updatedAt) - (b.timestamp ?? b.updatedAt),
  );
}

/**
 * Appends a theory entry with unique `id` and `timestamp` without overwriting other concurrent submissions.
 */
export function appendPlayerTheory(
  room: RoomState,
  theory: Omit<PlayerTheory, 'id' | 'timestamp' | 'updatedAt'> & {
    id?: string;
    timestamp?: number;
  },
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const cleanText = theory.theoryText.trim().slice(0, 400);
  if (!cleanText) return room;

  const ts = theory.timestamp ?? now;
  const entry: PlayerTheory = {
    id: theory.id?.trim() || generateId('th'),
    playerId: theory.playerId,
    playerName: theory.playerName,
    playerAvatar: theory.playerAvatar,
    suspectedId: theory.suspectedId,
    suspectedName: theory.suspectedName,
    theoryText: cleanText,
    timestamp: ts,
    updatedAt: ts,
  };

  return {
    ...room,
    investigation: {
      ...currentInv,
      theories: mergeTheoriesById(currentInv.theories, [entry]),
    },
    updatedAt: now,
  };
}

export function upsertPlayerTheory(
  room: RoomState,
  theory: Omit<PlayerTheory, 'id' | 'timestamp' | 'updatedAt'> & {
    id?: string;
    timestamp?: number;
  },
  now: number = Date.now(),
): RoomState {
  const currentInv =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const cleanText = theory.theoryText.trim().slice(0, 400);
  if (!cleanText) return room;

  const existingIdx = currentInv.theories.findIndex(
    (t) =>
      (theory.id && t.id === theory.id) ||
      (!theory.id && t.playerId === theory.playerId),
  );
  const ts = theory.timestamp ?? now;
  const nextEntry: PlayerTheory = {
    ...theory,
    id:
      theory.id?.trim() ||
      (existingIdx >= 0 ? currentInv.theories[existingIdx].id : undefined) ||
      generateId('th'),
    theoryText: cleanText,
    timestamp:
      existingIdx >= 0
        ? currentInv.theories[existingIdx].timestamp ?? ts
        : ts,
    updatedAt: ts,
  };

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

export interface VoteConfirmationState {
  eligibleIds: string[];
  confirmedIds: string[];
  allVoted: boolean;
  canClose: boolean;
}

/**
 * Pure selector computing voting confirmation state from `room.voting.votes`
 * and `room.investigation.blockedVoterIds`.
 */
export function getVoteConfirmationState(
  room: RoomState,
): VoteConfirmationState {
  const blocked = room.investigation?.blockedVoterIds ?? [];
  const eligibleIds = room.players
    .filter((p) => !blocked.includes(p.id))
    .map((p) => p.id);
  const eligibleSet = new Set(eligibleIds);
  const confirmedIds = Array.from(
    new Set(
      (room.voting?.votes ?? [])
        .map((v) => v.playerId)
        .filter((id) => eligibleSet.has(id)),
    ),
  );
  const allVoted =
    eligibleIds.length > 0 &&
    eligibleIds.every((id) => confirmedIds.includes(id));
  const canClose = eligibleIds.length === 0 || confirmedIds.length > 0;
  return {
    eligibleIds,
    confirmedIds,
    allVoted,
    canClose,
  };
}

export interface HeartbeatSnapshotPayload {
  hostId?: string;
  presence?: Record<string, number>;
  turnIndex?: number;
  lastAutoSkip?: {
    playerId: string;
    playerName: string;
    at: number;
    turnIndex?: number;
    reason?: 'absent' | 'manual';
  } | null;
  stateRev?: {
    updatedAt?: number;
    phase?: RoomPhase;
    turnIndex?: number;
    roundNumber?: number;
    usedQuestions?: number;
    votesCount?: number;
    closedAt?: number | null;
    lastAutoSkipAt?: number | null;
  };
}

export interface RoomStateRev {
  turnIndex: number;
  roundNumber: number;
  usedQuestions: number;
  updatedAt: number;
}

export function buildRoomStateRev(room: RoomState): RoomStateRev {
  return {
    turnIndex: room.interrogation?.turnIndex ?? 0,
    roundNumber: room.interrogation?.roundNumber ?? 1,
    usedQuestions:
      room.interrogation?.questionsUsed ??
      room.interrogation?.messages.length ??
      0,
    updatedAt: room.updatedAt ?? 0,
  };
}

export function isIncomingStateRevOlder(
  localRoom: RoomState,
  incomingRoom: RoomState,
): boolean {
  if (localRoom.code !== incomingRoom.code) return false;
  if (
    !localRoom.activeCase?.id ||
    incomingRoom.activeCase?.id !== localRoom.activeCase.id
  ) {
    return false;
  }
  const localPhaseIdx = phaseOrderIndex(localRoom.phase);
  const incomingPhaseIdx = phaseOrderIndex(incomingRoom.phase);
  if (incomingPhaseIdx < localPhaseIdx) return true;
  if (incomingPhaseIdx > localPhaseIdx) return false;
  const localRev = buildRoomStateRev(localRoom);
  const incomingRev = buildRoomStateRev(incomingRoom);
  return (
    incomingRev.turnIndex < localRev.turnIndex ||
    incomingRev.usedQuestions < localRev.usedQuestions
  );
}

/**
 * Pure helper applying lightweight heartbeat metadata (`presence`, `hostId`,
 * monotonic `turnIndex`/`roundNumber`/`lastAutoSkip`) and signaling whether a
 * full `GET /api/rooms` refresh is needed.
 */
export function applyHeartbeatSnapshot(
  room: RoomState,
  payload: HeartbeatSnapshotPayload,
): { room: RoomState; needsFullFetch: boolean } {
  const nextHostId = payload.hostId ?? room.hostId;
  const nextPlayers =
    nextHostId !== room.hostId
      ? room.players.map((p) => ({
          ...p,
          isHost: p.id === nextHostId,
        }))
      : room.players;

  const mergedPresence: Record<string, number> = { ...(room.presence ?? {}) };
  if (payload.presence) {
    for (const [id, ts] of Object.entries(payload.presence)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        mergedPresence[id] = Math.max(mergedPresence[id] ?? 0, ts);
      }
    }
  }
  const incomingTurnIndex = payload.stateRev?.turnIndex ?? payload.turnIndex;
  const currentTurnIndex = room.interrogation?.turnIndex ?? 0;

  let nextInterrogation = room.interrogation ?? null;
  if (
    nextInterrogation &&
    typeof incomingTurnIndex === 'number' &&
    Number.isFinite(incomingTurnIndex) &&
    incomingTurnIndex >= currentTurnIndex
  ) {
    const orderCount = Math.max(
      1,
      nextInterrogation.turnOrder?.length || room.players.length || 1,
    );
    const nextRound =
      typeof payload.stateRev?.roundNumber === 'number' &&
      Number.isFinite(payload.stateRev.roundNumber)
        ? payload.stateRev.roundNumber
        : Math.floor(incomingTurnIndex / orderCount) + 1;

    const incomingSkip = payload.lastAutoSkip ?? undefined;
    const prevSkipAt = nextInterrogation.lastAutoSkip?.at ?? 0;
    const nextAutoSkip =
      incomingSkip && incomingSkip.at > prevSkipAt
        ? {
            ...incomingSkip,
            turnIndex: incomingSkip.turnIndex ?? incomingTurnIndex,
          }
        : nextInterrogation.lastAutoSkip
          ? {
              ...nextInterrogation.lastAutoSkip,
              turnIndex:
                nextInterrogation.lastAutoSkip.turnIndex ?? incomingTurnIndex,
            }
          : undefined;

    nextInterrogation = {
      ...nextInterrogation,
      turnIndex: incomingTurnIndex,
      roundNumber: Math.max(nextInterrogation.roundNumber ?? 1, nextRound),
      ...(nextAutoSkip ? { lastAutoSkip: nextAutoSkip } : {}),
    };
  }

  const rev = payload.stateRev;
  const phaseAhead = Boolean(
    rev?.phase && phaseOrderIndex(rev.phase) > phaseOrderIndex(room.phase),
  );
  const currentUsedQuestions =
    room.interrogation?.questionsUsed ??
    room.interrogation?.messages.length ??
    0;
  const needsFullFetch = Boolean(
    phaseAhead ||
      (typeof rev?.votesCount === 'number' &&
        rev.votesCount !== (room.voting?.votes.length ?? 0)) ||
      (rev?.closedAt && rev.closedAt !== (room.voting?.closedAt ?? null)) ||
      (typeof incomingTurnIndex === 'number' &&
        incomingTurnIndex > currentTurnIndex) ||
      (typeof rev?.usedQuestions === 'number' &&
        rev.usedQuestions > currentUsedQuestions) ||
      (typeof rev?.lastAutoSkipAt === 'number' &&
        rev.lastAutoSkipAt > (room.interrogation?.lastAutoSkip?.at ?? 0)) ||
      (typeof rev?.updatedAt === 'number' && rev.updatedAt > room.updatedAt + 1),
  );

  return {
    room: {
      ...room,
      hostId: nextHostId,
      players: nextPlayers,
      presence: mergedPresence,
      ...(room.interrogation !== undefined
        ? { interrogation: nextInterrogation }
        : {}),
    },
    needsFullFetch,
  };
}

/**
 * Determines whether an auto-skip event timestamp should be announced to the player.
 */
export function shouldAnnounceAutoSkip(
  prevSeenAt: number | null | undefined,
  nextAt: number | null | undefined,
  _playerId?: string,
): boolean {
  void _playerId;
  if (typeof nextAt !== 'number' || !Number.isFinite(nextAt) || nextAt <= 0) {
    return false;
  }
  return !prevSeenAt || nextAt > prevSeenAt;
}

const PHASE_ORDER: readonly RoomPhase[] = [
  'lobby',
  'briefing_preview',
  'case_briefing',
  'interrogation',
  'duel',
  'discussion',
  'voting',
  'reveal',
];

function phaseOrderIndex(phase: RoomPhase): number {
  const idx = PHASE_ORDER.indexOf(phase);
  return idx >= 0 ? idx : 0;
}

function mergePresenceMonotonic(
  localPresence?: Record<string, number>,
  serverPresence?: Record<string, number>,
): Record<string, number> | undefined {
  if (!localPresence && !serverPresence) return undefined;
  const merged: Record<string, number> = { ...(localPresence ?? {}) };
  if (serverPresence) {
    for (const [id, ts] of Object.entries(serverPresence)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        merged[id] = Math.max(merged[id] ?? 0, ts);
      }
    }
  }
  return merged;
}

/**
 * Pure monotonic merge of an incoming server snapshot onto the local room state.
 * Prevents stale server snapshots (still in lobby or lower phase) from rolling back
 * a freshly started local case.
 */
const MERGE_SNAPSHOT_MAX_AGE_MS = 90_000;

function normalizeInterrogationAutoSkip(
  interrogation: InterrogationState | null | undefined,
): InterrogationState | null | undefined {
  if (!interrogation?.lastAutoSkip) return interrogation;
  if (typeof interrogation.lastAutoSkip.turnIndex === 'number') {
    return interrogation;
  }
  return {
    ...interrogation,
    lastAutoSkip: {
      ...interrogation.lastAutoSkip,
      turnIndex: interrogation.turnIndex,
    },
  };
}

export function mergeInterrogationProgress(
  local: InterrogationState | null | undefined,
  server: InterrogationState | null | undefined,
): InterrogationState | null {
  if (!local) return normalizeInterrogationAutoSkip(server) ?? null;
  if (!server) return normalizeInterrogationAutoSkip(local) ?? null;
  const msgMap = new Map<string, InterrogationMessage>();
  for (const m of [...local.messages, ...server.messages]) {
    if (m?.id) msgMap.set(m.id, m);
  }
  const messages = [...msgMap.values()].sort(
    (a, b) => a.turnNumber - b.turnNumber || a.createdAt - b.createdAt,
  );
  const forensicMap = new Map<string, ForensicRequestRecord>();
  for (const f of [
    ...(local.forensicRequests ?? []),
    ...(server.forensicRequests ?? []),
  ]) {
    if (f?.testId) forensicMap.set(f.testId, f);
  }
  const union = (a?: string[], b?: string[]) => [
    ...new Set([...(a ?? []), ...(b ?? [])]),
  ];
  const rawLastAutoSkip =
    (server.lastAutoSkip?.at ?? 0) > (local.lastAutoSkip?.at ?? 0)
      ? server.lastAutoSkip
      : local.lastAutoSkip;
  const turnIndex = Math.max(local.turnIndex ?? 0, server.turnIndex ?? 0);
  const lastAutoSkip = rawLastAutoSkip
    ? {
        ...rawLastAutoSkip,
        turnIndex: rawLastAutoSkip.turnIndex ?? turnIndex,
      }
    : undefined;
  return {
    ...server,
    turnOrder: server.turnOrder?.length ? server.turnOrder : local.turnOrder,
    turnIndex,
    roundNumber: Math.max(local.roundNumber ?? 1, server.roundNumber ?? 1),
    questionBudget:
      (server.questionsUsed ?? server.messages.length) > 0 &&
      server.questionBudget !== undefined
        ? server.questionBudget
        : Math.max(local.questionBudget ?? 0, server.questionBudget ?? 0) ||
          undefined,
    questionsUsed: Math.max(
      local.questionsUsed ?? local.messages.length,
      server.questionsUsed ?? server.messages.length,
      messages.length,
    ),
    messages,
    forensicRequests: [...forensicMap.values()].sort((a, b) => a.at - b.at),
    foundContradictionIds: union(
      local.foundContradictionIds,
      server.foundContradictionIds,
    ),
    suspectExpressions: {
      ...server.suspectExpressions,
      ...local.suspectExpressions,
    },
    refusingSuspectIds: union(
      local.refusingSuspectIds,
      server.refusingSuspectIds,
    ),
    ...(lastAutoSkip ? { lastAutoSkip } : {}),
  };
}

export function mergeInvestigationProgress(
  local: InvestigationProgress | null | undefined,
  server: InvestigationProgress | null | undefined,
): InvestigationProgress | undefined {
  if (!local) return server ?? undefined;
  if (!server) return local;
  const hintMap = new Map<string, HintRecord>();
  for (const h of [...local.revealedHints, ...server.revealedHints]) {
    if (h?.id) hintMap.set(h.id, h);
  }
  const union = (a?: string[], b?: string[]) => [
    ...new Set([...(a ?? []), ...(b ?? [])]),
  ];
  return {
    ...server,
    unlockedClueRound: Math.max(
      local.unlockedClueRound,
      server.unlockedClueRound,
    ) as 1 | 2 | 3,
    revealedHints: [...hintMap.values()],
    lostClueIds: union(local.lostClueIds, server.lostClueIds),
    theories: mergeTheoriesById(local.theories, server.theories),
    blockedVoterIds: union(local.blockedVoterIds, server.blockedVoterIds),
    roomPointsPenalty: Math.max(
      local.roomPointsPenalty ?? 0,
      server.roomPointsPenalty ?? 0,
    ),
  };
}

export function mergeServerSnapshot(
  local: RoomState,
  server: RoomState,
  options?: { localSavedAt?: number; now?: number },
): RoomState {
  if (server.code !== local.code) {
    return server;
  }

  const mergedPresence = mergePresenceMonotonic(
    local.presence,
    server.presence,
  );

  const now =
    typeof options?.now === 'number' && Number.isFinite(options.now)
      ? options.now
      : Date.now();
  const isLocalSnapshotStale =
    options?.localSavedAt !== undefined &&
    (!Number.isFinite(options.localSavedAt) ||
      options.localSavedAt <= 0 ||
      now - options.localSavedAt > MERGE_SNAPSHOT_MAX_AGE_MS);

  const resolvedSettings =
    !isLocalSnapshotStale && local.updatedAt > server.updatedAt
      ? { ...local.settings, mode: server.settings.mode }
      : server.settings;

  const resolvedNonce =
    local.caseNonce !== undefined || server.caseNonce !== undefined
      ? Math.max(local.caseNonce ?? 0, server.caseNonce ?? 0)
      : undefined;

  // If local already has an active case and server is behind without one, keep local case & phase
  // unless the local snapshot is stale (> 90s old or legacy without savedAt).
  if (
    !isLocalSnapshotStale &&
    local.activeCase &&
    !server.activeCase &&
    server.updatedAt <= local.updatedAt
  ) {
    return {
      ...local,
      hostId: server.hostId,
      players: server.players,
      settings: resolvedSettings,
      ...(resolvedNonce !== undefined ? { caseNonce: resolvedNonce } : {}),
      presence: mergedPresence,
    };
  }

  // Same active case: server is authoritative for progress, but never move phase backwards
  if (
    local.activeCase?.id &&
    server.activeCase?.id === local.activeCase.id
  ) {
    const safePhase =
      phaseOrderIndex(server.phase) < phaseOrderIndex(local.phase)
        ? local.phase
        : server.phase;
    return {
      ...server,
      settings: resolvedSettings,
      ...(resolvedNonce !== undefined ? { caseNonce: resolvedNonce } : {}),
      phase: safePhase,
      interrogation: mergeInterrogationProgress(
        local.interrogation,
        server.interrogation,
      ),
      investigation: mergeInvestigationProgress(
        local.investigation,
        server.investigation,
      ),
      presence: mergedPresence,
    };
  }

  return {
    ...server,
    settings: resolvedSettings,
    ...(resolvedNonce !== undefined ? { caseNonce: resolvedNonce } : {}),
    interrogation: normalizeInterrogationAutoSkip(server.interrogation) ?? null,
    presence: mergedPresence,
  };
}

/**
 * Pure monotonic merge for incoming `room:state` peer broadcasts.
 * Never moves `phase` backwards for the same activeCase.
 */
export function mergeBroadcastRoom(
  local: RoomState,
  incoming: RoomState,
  now: number = Date.now(),
): RoomState {
  if (incoming.code !== local.code) {
    return incoming;
  }
  if (
    local.activeCase?.id &&
    incoming.activeCase?.id === local.activeCase.id &&
    phaseOrderIndex(incoming.phase) < phaseOrderIndex(local.phase)
  ) {
    console.warn('[EBI broadcast] ignored backward phase broadcast', {
      localPhase: local.phase,
      incomingPhase: incoming.phase,
      caseId: local.activeCase.id,
    });
  }
  return mergeServerSnapshot(local, incoming, { now });
}
