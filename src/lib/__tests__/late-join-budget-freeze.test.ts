import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  extendInterrogationBudget,
  getInterrogationBudgetStatus,
  mergeInterrogationProgress,
  reconcileInterrogationRoster,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function make3PlayerInterrogation(opts: {
  suspectCount?: number;
  questionsUsed: number;
  questionBudget: number;
}): RoomState {
  const t0 = 100_000;
  let room = createInitialRoomState({
    code: 'FRZAAA',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: t0,
  });
  room = {
    ...room,
    settings: { ...room.settings, suspectCount: opts.suspectCount ?? 5 },
  };
  room = upsertPlayerInRoom(
    room,
    { id: 'p2', name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
    t0 + 1_000,
  );
  room = upsertPlayerInRoom(
    room,
    { id: 'p3', name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
    t0 + 2_000,
  );
  const interrogation = createInitialInterrogationState(
    ['s1', 's2', 's3'],
    ['p1', 'p2', 'p3'],
    opts.questionBudget,
  );
  interrogation.questionsUsed = opts.questionsUsed;
  return {
    ...room,
    phase: 'interrogation',
    interrogation,
  };
}

describe('F11 Batch 4: freeze questionBudget on late join', () => {
  it('freezes questionBudget at 9 when 4th player joins after questionsUsed=3 (and 12 for 7 suspects)', () => {
    const r5 = make3PlayerInterrogation({
      suspectCount: 5,
      questionsUsed: 3,
      questionBudget: 9,
    });
    const withP4 = upsertPlayerInRoom(
      r5,
      { id: 'p4', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      200_000,
    );
    const res5 = reconcileInterrogationRoster(withP4);
    expect(res5.room.interrogation?.questionBudget).toBe(9);
    expect(res5.room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(res5.addedIds).toEqual(['p4']);
    expect(res5.room.interrogation?.questionsUsed).toBe(3);

    const status = getInterrogationBudgetStatus(res5.room);
    expect(status.budget).toBe(9);
    expect(status.remaining).toBe(6);

    // 7 suspects -> 12 for 3 players, remains 12 after 4th joins
    const r7 = make3PlayerInterrogation({
      suspectCount: 7,
      questionsUsed: 1,
      questionBudget: 12,
    });
    const r7WithP4 = upsertPlayerInRoom(
      r7,
      { id: 'p4', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      200_000,
    );
    const res7 = reconcileInterrogationRoster(r7WithP4);
    expect(res7.room.interrogation?.questionBudget).toBe(12);
  });

  it('still scales questionBudget to 12 before the first question (questionsUsed=0, messages=[])', () => {
    const r0 = make3PlayerInterrogation({
      suspectCount: 5,
      questionsUsed: 0,
      questionBudget: 9,
    });
    const withP4 = upsertPlayerInRoom(
      r0,
      { id: 'p4', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      200_000,
    );
    const res0 = reconcileInterrogationRoster(withP4);
    expect(res0.room.interrogation?.questionBudget).toBe(12);
  });

  it('preserves extendInterrogationBudget (+2) and freezes against subsequent 5th player join', () => {
    const r = make3PlayerInterrogation({
      suspectCount: 5,
      questionsUsed: 9,
      questionBudget: 9,
    });
    const extended = extendInterrogationBudget(r, 2);
    expect(extended.interrogation?.questionBudget).toBe(11);

    const withP4 = upsertPlayerInRoom(
      extended,
      { id: 'p4', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      200_000,
    );
    const res = reconcileInterrogationRoster(withP4);
    expect(res.room.interrogation?.questionBudget).toBe(11);
  });

  it('mergeInterrogationProgress adopts server questionBudget=9 over inflated local=12 when server.questionsUsed > 0', () => {
    const base = createInitialInterrogationState(['s1'], ['p1', 'p2', 'p3'], 12);
    const local = { ...base, questionBudget: 12, questionsUsed: 3 };
    const server = { ...base, questionBudget: 9, questionsUsed: 3 };
    const merged = mergeInterrogationProgress(local, server);
    expect(merged?.questionBudget).toBe(9);
  });
});
