import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { buildFallbackCase } from '@/data/fallback-cases';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { mutateRoomRequest } from '@/lib/realtime/room-sync';
import {
  applyHeartbeatSnapshot,
  createInitialInterrogationState,
  createInitialRoomState,
  isIncomingStateRevOlder,
} from '@/lib/room-state';
import type { RoomState } from '@/types/game';

function makeOnlineRoom(turnIndex = 0, questionsUsed = 0): RoomState {
  const base = createInitialRoomState({
    code: 'MUTATE',
    mode: 'online',
    hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: 100_000,
  });
  const c = sanitizeCaseForClient(
    buildFallbackCase({
      seed: 'MUTATE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    }),
  );
  return {
    ...base,
    phase: 'interrogation',
    activeCase: c,
    interrogation: {
      ...createInitialInterrogationState(
        c.suspects.map((s) => s.id),
        ['p1', 'p2'],
        9,
      ),
      turnIndex,
      questionsUsed,
    },
  };
}

describe('Batch C: mutateRoomRequest & stateRev monotonicity', () => {
  it('retries once (total 2 requests) on 409 stale_room after syncing server room', async () => {
    const localRoom = makeOnlineRoom(0, 0);
    const syncedRoom = makeOnlineRoom(1, 1);
    const finalRoom = makeOnlineRoom(2, 2);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: false,
            code: 'stale_room',
            room: syncedRoom,
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            room: finalRoom,
            serverNow: 200_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const applied: RoomState[] = [];
    const res = await mutateRoomRequest({
      action: 'record_exchange',
      code: 'MUTATE',
      token: 'tok-1',
      room: localRoom,
      payload: { exchange: { question: 'سؤال' } },
      fetchFn: fetchMock,
      onApplyServerRoom: (r) => applied.push(r),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.ok).toBe(true);
    expect(res.attempts).toBe(2);
    expect(applied).toHaveLength(2);
    expect(applied[1]!.interrogation?.turnIndex).toBe(2);
  });

  it('stops after 2 attempts on repeated 409 stale_room and returns visible message', async () => {
    const localRoom = makeOnlineRoom(0, 0);
    const syncedRoom = makeOnlineRoom(1, 1);

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          ok: false,
          code: 'stale_room',
          room: syncedRoom,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await mutateRoomRequest({
      action: 'forensic_request',
      code: 'MUTATE',
      token: 'tok-1',
      room: localRoom,
      payload: { testId: 'forensic-test-1' },
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(409);
    expect(res.attempts).toBe(2);
    expect(res.errorMessage).toBe('الحالة اتزامنت، جرّب تاني');
  });

  it('isIncomingStateRevOlder rejects older turnIndex/usedQuestions and accepts newer', () => {
    const current = makeOnlineRoom(3, 4);
    const older = makeOnlineRoom(2, 4);
    older.activeCase = current.activeCase;
    const olderUsed = makeOnlineRoom(3, 3);
    olderUsed.activeCase = current.activeCase;
    const newer = makeOnlineRoom(4, 5);
    newer.activeCase = current.activeCase;

    expect(isIncomingStateRevOlder(current, older)).toBe(true);
    expect(isIncomingStateRevOlder(current, olderUsed)).toBe(true);
    expect(isIncomingStateRevOlder(current, newer)).toBe(false);
  });

  it('applyHeartbeatSnapshot triggers needsFullFetch when stateRev.usedQuestions is ahead', () => {
    const current = makeOnlineRoom(1, 1);
    const hb = applyHeartbeatSnapshot(current, {
      stateRev: {
        turnIndex: 1,
        usedQuestions: 3,
        updatedAt: current.updatedAt,
      },
    });
    expect(hb.needsFullFetch).toBe(true);
  });
});
