import type {
  DuelPlayerPrivateState,
  DuelPrivateState,
  StoredRoomEntry,
} from '@/lib/security/room-store';
import type {
  DuelFinishReason,
  DuelPlayerOutcome,
  DuelPublicState,
  DuelResult,
} from '@/types/game';

export const DUEL_TIME_LIMIT_MS = 15 * 60_000;
export const DUEL_COUNTDOWN_MS = 5_000;
export const DUEL_WRONG_COOLDOWN_MS = 30_000;
export const DUEL_MAX_WRONG = 2;
export const DUEL_QUESTION_BUDGET = 12;
export const DUEL_ROUND2_MS = 4 * 60_000;
export const DUEL_ROUND3_MS = 8 * 60_000;
export const DUEL_FORFEIT_ABSENT_MS = 120_000;

export function createInitialDuelPlayerPrivateState(
  now: number,
  seq: number,
): DuelPlayerPrivateState {
  return {
    transcript: [],
    questionsUsed: 0,
    wrongAccusations: 0,
    accusationCooldownUntil: 0,
    eliminated: false,
    forensicRequests: [],
    foundContradictionIds: [],
    lastSeenAt: now,
    solvedAtMs: null,
    seq,
  };
}

export function ensureDuelPrivateState(
  entry: StoredRoomEntry,
  now: number = Date.now(),
): { entry: StoredRoomEntry; recovered: boolean } {
  const duel = entry.room.duel;
  if (!duel) return { entry, recovered: false };
  const hasAll =
    entry.duelPrivate &&
    duel.playerIds.every((pid) => Boolean(entry.duelPrivate?.players[pid]));
  if (hasAll) return { entry, recovered: false };

  console.warn(
    `[EBI Duel] Rebuilding missing duelPrivate state for room ${entry.room.code} (safety fallback).`,
  );
  const existingPlayers = entry.duelPrivate?.players ?? {};
  const players: Record<string, DuelPlayerPrivateState> = {};
  duel.playerIds.forEach((pid, idx) => {
    players[pid] =
      existingPlayers[pid] ?? createInitialDuelPlayerPrivateState(now, idx + 1);
  });
  return {
    recovered: true,
    entry: {
      ...entry,
      duelPrivate: {
        players,
        nextSeq: Math.max(entry.duelPrivate?.nextSeq ?? 3, duel.playerIds.length + 1),
      },
    },
  };
}

export function createInitialDuelState(
  playerIds: [string, string],
  now: number = Date.now(),
): { duel: DuelPublicState; duelPrivate: DuelPrivateState } {
  const startsAt = now + DUEL_COUNTDOWN_MS;
  const endsAt = startsAt + DUEL_TIME_LIMIT_MS;
  return {
    duel: {
      status: 'countdown',
      playerIds,
      startsAt,
      endsAt,
    },
    duelPrivate: {
      players: {
        [playerIds[0]]: createInitialDuelPlayerPrivateState(now, 1),
        [playerIds[1]]: createInitialDuelPlayerPrivateState(now, 2),
      },
      nextSeq: 3,
    },
  };
}

export function computeDuelUnlockedClueRound(
  startsAt: number,
  now: number = Date.now(),
): 1 | 2 | 3 {
  const elapsed = Math.max(0, now - startsAt);
  if (elapsed >= DUEL_ROUND3_MS) return 3;
  if (elapsed >= DUEL_ROUND2_MS) return 2;
  return 1;
}

export function resolveDuelStatus(
  duel: DuelPublicState,
  now: number = Date.now(),
): DuelPublicState['status'] {
  if (duel.status === 'finished' || duel.result) return 'finished';
  if (duel.status === 'waiting') return 'waiting';
  if (now < duel.startsAt) return 'countdown';
  if (now >= duel.endsAt) return 'finished';
  return 'running';
}

export function toPublicDuel(
  duel: DuelPublicState,
  now: number = Date.now(),
): DuelPublicState {
  const status = resolveDuelStatus(duel, now);
  return {
    status,
    playerIds: [duel.playerIds[0], duel.playerIds[1]],
    startsAt: duel.startsAt,
    endsAt: duel.endsAt,
    ...(status === 'finished' && duel.result ? { result: duel.result } : {}),
  };
}

export interface DuelOutcomeComparable {
  playerId: string;
  solvedAtMs: number | null;
  wrongAccusations: number;
  questionsUsed: number;
  seq: number;
}

/**
 * Deterministic tie-breaker:
 * 1) solvedAtMs (lower is better; non-null beats null)
 * 2) wrongAccusations (lower is better)
 * 3) questionsUsed (lower is better)
 * 4) seq (lower is better)
 */
export function compareDuelOutcomes(
  a: DuelOutcomeComparable,
  b: DuelOutcomeComparable,
): number {
  const aSolved = a.solvedAtMs !== null;
  const bSolved = b.solvedAtMs !== null;
  if (aSolved !== bSolved) return aSolved ? -1 : 1;
  if (a.solvedAtMs !== null && b.solvedAtMs !== null && a.solvedAtMs !== b.solvedAtMs) {
    return a.solvedAtMs - b.solvedAtMs;
  }
  if (a.wrongAccusations !== b.wrongAccusations) {
    return a.wrongAccusations - b.wrongAccusations;
  }
  if (a.questionsUsed !== b.questionsUsed) {
    return a.questionsUsed - b.questionsUsed;
  }
  return a.seq - b.seq;
}

export function finalizeDuel(
  entry: StoredRoomEntry,
  reason: DuelFinishReason,
  winnerId: string | null,
  now: number = Date.now(),
): { entry: StoredRoomEntry; alreadyFinished: boolean } {
  const duel = entry.room.duel;
  if (!duel) return { entry, alreadyFinished: true };
  if (duel.status === 'finished' && duel.result) {
    return { entry, alreadyFinished: true };
  }

  const outcomes: DuelPlayerOutcome[] = duel.playerIds.map((pid) => {
    const pRoom = entry.room.players.find((p) => p.id === pid);
    const priv = entry.duelPrivate?.players[pid];
    return {
      playerId: pid,
      playerName: pRoom?.name ?? 'محقق',
      solvedAtMs: priv?.solvedAtMs ?? null,
      wrongAccusations: priv?.wrongAccusations ?? 0,
      questionsUsed: priv?.questionsUsed ?? 0,
      eliminated: priv?.eliminated ?? false,
    };
  });

  const result: DuelResult = {
    winnerId,
    reason,
    finishedAt: now,
    outcomes,
  };

  const nextEntry: StoredRoomEntry = {
    ...entry,
    room: {
      ...entry.room,
      duel: {
        ...duel,
        status: 'finished',
        result,
      },
      updatedAt: now,
    },
    lastTouched: now,
  };

  return { entry: nextEntry, alreadyFinished: false };
}

export function evaluateDuelTimeoutLazily(
  entry: StoredRoomEntry,
  now: number = Date.now(),
): StoredRoomEntry {
  const duel = entry.room.duel;
  if (!duel || duel.status === 'finished' || duel.result) return entry;
  if (now >= duel.endsAt) {
    return finalizeDuel(entry, 'timeout', null, now).entry;
  }
  return entry;
}
