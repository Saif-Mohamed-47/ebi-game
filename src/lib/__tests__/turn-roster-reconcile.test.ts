import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  alignTurnIndexToPlayer,
  createInitialInterrogationState,
  createInitialRoomState,
  reconcileInterrogationRoster,
  recordInterrogationExchange,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function make3PlayerRoom(opts?: {
  suspectCount?: number;
  turnOrder?: string[];
  questionsUsed?: number;
  questionBudget?: number;
}): RoomState {
  const t0 = 100_000;
  let room = createInitialRoomState({
    code: 'RECON1',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
    now: t0,
  });
  room = {
    ...room,
    settings: { ...room.settings, suspectCount: opts?.suspectCount ?? 5 },
  };
  room = upsertPlayerInRoom(
    room,
    { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
    t0 + 1_000,
  );
  room = upsertPlayerInRoom(
    room,
    { id: 'p3', name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
    t0 + 2_000,
  );
  const interrogation = createInitialInterrogationState(
    ['s1', 's2', 's3'],
    opts?.turnOrder ?? ['p1', 'p2'],
    opts?.questionBudget,
  );
  if (opts?.questionsUsed !== undefined) {
    interrogation.questionsUsed = opts.questionsUsed;
  }
  return {
    ...room,
    phase: 'interrogation',
    interrogation,
  };
}

describe('F3 Batch 1: reconcileInterrogationRoster & turnOrder/budget invariants', () => {
  it('1) appends missing 3rd player at the end while preserving existing 1st and 2nd order', () => {
    const room = make3PlayerRoom({ turnOrder: ['p1', 'p2'] });
    const res = reconcileInterrogationRoster(room);
    expect(res.changed).toBe(true);
    expect(res.addedIds).toEqual(['p3']);
    expect(res.removedIds).toEqual([]);
    expect(res.room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3']);
  });

  it('2) removes ghost ids not in players and deduplicates turnOrder', () => {
    const room = make3PlayerRoom({ turnOrder: ['p1', 'ghost', 'p1', 'p2'] });
    const res = reconcileInterrogationRoster(room);
    expect(res.changed).toBe(true);
    expect(res.removedIds).toEqual(['ghost']);
    expect(res.addedIds).toEqual(['p3']);
    expect(res.room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3']);
  });

  it('3) sets exact computed budget when questionsUsed === 0 (6 for 2, 9 for 3, 12 for 7 suspects + 3 players)', () => {
    const base2 = createInitialRoomState({
      code: 'BUDG02',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1_000,
    });
    const r2 = upsertPlayerInRoom(
      base2,
      { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
      2_000,
    );
    const r2WithInt: RoomState = {
      ...r2,
      phase: 'interrogation',
      interrogation: createInitialInterrogationState(['s1'], ['p1', 'p2'], 99),
    };
    expect(reconcileInterrogationRoster(r2WithInt).room.interrogation?.questionBudget).toBe(6);

    const r3 = make3PlayerRoom({ turnOrder: ['p1', 'p2'], questionBudget: 6, questionsUsed: 0 });
    expect(reconcileInterrogationRoster(r3).room.interrogation?.questionBudget).toBe(9);

    const r7s = make3PlayerRoom({
      suspectCount: 7,
      turnOrder: ['p1', 'p2'],
      questionBudget: 6,
      questionsUsed: 0,
    });
    expect(reconcileInterrogationRoster(r7s).room.interrogation?.questionBudget).toBe(12);
  });

  it('4) never shrinks questionBudget after first question when a player leaves', () => {
    const room = make3PlayerRoom({
      turnOrder: ['p1', 'p2', 'p3'],
      questionBudget: 9,
      questionsUsed: 1,
    });
    const afterLeave: RoomState = {
      ...room,
      players: room.players.filter((p) => p.id !== 'p3'),
    };
    const res = reconcileInterrogationRoster(afterLeave);
    expect(res.room.interrogation?.turnOrder).toEqual(['p1', 'p2']);
    expect(res.room.interrogation?.questionBudget).toBe(9);
  });

  it('5) preserves extended budget (11) after reconciliation', () => {
    const room = make3PlayerRoom({
      turnOrder: ['p1', 'p2', 'p3'],
      questionBudget: 11,
      questionsUsed: 9,
    });
    const res = reconcileInterrogationRoster(room);
    expect(res.changed).toBe(false);
    expect(res.room.interrogation?.questionBudget).toBe(11);
  });

  it('6) all 3 players take turns in the first 3 recordInterrogationExchange calls after reconciliation', () => {
    let room = reconcileInterrogationRoster(make3PlayerRoom({ turnOrder: ['p1', 'p2'] })).room;
    const askedBy: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const slotId = room.interrogation!.turnOrder[room.interrogation!.turnIndex % 3]!;
      const player = room.players.find((p) => p.id === slotId)!;
      askedBy.push(player.id);
      room = recordInterrogationExchange(room, {
        playerId: player.id,
        playerName: player.name,
        playerAvatar: player.avatar,
        suspectId: 's1',
        suspectName: 'مشتبه',
        question: `سؤال ${i + 1}`,
        answer: `جواب ${i + 1}`,
        suspectExpression: 'neutral',
        mode: 'offline_scripted',
      });
    }
    expect(askedBy).toEqual(['p1', 'p2', 'p3']);
  });

  it('7) alignTurnIndexToPlayer moves turnIndex to a player that was missing from turnOrder', () => {
    const room = make3PlayerRoom({ turnOrder: ['p1', 'p2'] });
    const aligned = alignTurnIndexToPlayer(room, 'p3');
    expect(aligned.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3']);
    expect(aligned.interrogation?.turnIndex).toBe(2);
  });

  it('8) upsertPlayerInRoom + reconcileInterrogationRoster during interrogation adds player without changing questionsUsed', () => {
    const room = make3PlayerRoom({
      turnOrder: ['p1', 'p2', 'p3'],
      questionBudget: 9,
      questionsUsed: 2,
    });
    const withP4 = upsertPlayerInRoom(
      room,
      { id: 'p4', name: 'دينا', avatar: DEFAULT_AVATAR_CONFIG },
      200_000,
    );
    const res = reconcileInterrogationRoster(withP4);
    expect(res.room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(res.room.interrogation?.questionsUsed).toBe(2);
    expect(res.room.interrogation?.questionBudget).toBe(12);
  });
});
