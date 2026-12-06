import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  INTERROGATION_PRESENCE_ABSENT_MS,
  autoSkipAbsentTurnHolder,
  createInitialInterrogationState,
  createInitialRoomState,
  getRawTurnSlotPlayer,
  isPlayerAbsent,
  recordInterrogationExchange,
  restoreSkippedTurnIfEligible,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, setStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.55',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F4 Batch 4: turn fairness & restorable skips', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('player with no presence entry since phase start is not absent', () => {
    const t0 = 1_000_000;
    const base = createInitialRoomState({
      code: 'FRNAAA',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0 - 120_000, // joined 2 minutes ago!
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      phaseStartedAt: t0,
      players: [
        base.players[0]!,
        {
          id: 'p2',
          name: 'ندى',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          expression: 'neutral',
          joinedAt: t0 - 120_000,
        },
      ],
      presence: { p1: t0 },
    };
    expect(isPlayerAbsent(room, 'p2', t0 + 10_000)).toBe(false);
  });

  it('advance_phase seeds presence for every turnOrder player', async () => {
    const code = 'FRNBBB';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const fullCase = buildFallbackCase({
      seed: 'FRN-SEED-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const publicCase = sanitizeCaseForClient(fullCase);
    const seal = sealCaseForServer(fullCase, code);

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };
    await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );

    const adv = await roomsPost(
      makeJsonReq(
        {
          action: 'advance_phase',
          code,
          phase: 'interrogation',
          room: {
            ...hostRoom,
            activeCase: publicCase,
            caseSeal: seal,
            interrogation: createInitialInterrogationState(
              publicCase.suspects.map((s) => s.id),
              [p1, p2],
            ),
          },
        },
        hostTok,
      ),
    );
    expect(adv.status).toBe(200);
    const advJson = (await adv.json()) as { room: RoomState };
    expect(typeof advJson.room.phaseStartedAt).toBe('number');
    expect(typeof advJson.room.presence?.[p1]).toBe('number');
    expect(typeof advJson.room.presence?.[p2]).toBe('number');
  });

  it('server skip is idempotent per player and round', () => {
    const t0 = 2_000_000;
    const base = createInitialRoomState({
      code: 'FRNCCC',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      phaseStartedAt: t0,
      players: [
        base.players[0]!,
        {
          id: 'p2',
          name: 'ندى',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          expression: 'neutral',
          joinedAt: t0,
        },
        {
          id: 'p3',
          name: 'كريم',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          expression: 'neutral',
          joinedAt: t0,
        },
      ],
      presence: {
        p1: t0,
        p2: t0 + INTERROGATION_PRESENCE_ABSENT_MS + 1_000,
        p3: t0 + INTERROGATION_PRESENCE_ABSENT_MS + 1_000,
      },
      interrogation: createInitialInterrogationState(['s1', 's2'], ['p1', 'p2', 'p3']),
    };

    const first = autoSkipAbsentTurnHolder(
      room,
      t0 + INTERROGATION_PRESENCE_ABSENT_MS + 2_000,
    );
    expect(first.skipped).toBe(true);
    expect(first.room.interrogation?.turnIndex).toBe(1);

    // Force turnIndex back to 0 in same round: idempotency prevents double-skip of p1 in round 1
    const resetIndexSameRound: RoomState = {
      ...first.room,
      interrogation: {
        ...first.room.interrogation!,
        turnIndex: 0,
      },
    };
    const second = autoSkipAbsentTurnHolder(
      resetIndexSameRound,
      t0 + INTERROGATION_PRESENCE_ABSENT_MS + 3_000,
    );
    expect(second.skipped).toBe(false);
    expect(second.room.interrogation?.turnIndex).toBe(0);
  });

  it('GET does not advance turnIndex for an absent holder', async () => {
    const code = 'FRNDDD';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const t0 = Date.now() - INTERROGATION_PRESENCE_ABSENT_MS - 10_000;
    const base = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: base }),
    );
    expect(cr.status).toBe(200);
    const jg = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: p2Tok } = (await jg.json()) as { roomToken: string };

    await setStoredRoom(
      code,
      {
        room: {
          ...base,
          phase: 'interrogation',
          phaseStartedAt: t0,
          players: [
            base.players[0]!,
            {
              id: p2,
              name: 'ندى',
              avatar: DEFAULT_AVATAR_CONFIG,
              isHost: false,
              isReady: true,
              expression: 'neutral',
              joinedAt: t0,
            },
          ],
          presence: { [p1]: t0, [p2]: Date.now() },
          interrogation: createInitialInterrogationState(['s1', 's2'], [p1, p2]),
        },
        lastTouched: Date.now(),
        votingStartedAt: null,
        votingClosed: false,
      },
      Date.now(),
    );

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': p2Tok },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { room: RoomState };
    expect(getJson.room.interrogation?.turnIndex).toBe(0);
  });

  it('restored turn is granted when the skipped player returns in the same round', () => {
    const t0 = 3_000_000;
    const base = createInitialRoomState({
      code: 'FRNEEE',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      phaseStartedAt: t0,
      players: [
        base.players[0]!,
        {
          id: 'p2',
          name: 'ندى',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          expression: 'neutral',
          joinedAt: t0,
        },
        {
          id: 'p3',
          name: 'كريم',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          expression: 'neutral',
          joinedAt: t0,
        },
      ],
      presence: {
        p1: t0,
        p2: t0 + INTERROGATION_PRESENCE_ABSENT_MS + 1_000,
        p3: t0 + INTERROGATION_PRESENCE_ABSENT_MS + 1_000,
      },
      interrogation: createInitialInterrogationState(['s1', 's2'], ['p1', 'p2', 'p3']),
    };

    // p1 skipped in round 1
    const skipped = autoSkipAbsentTurnHolder(
      room,
      t0 + INTERROGATION_PRESENCE_ABSENT_MS + 2_000,
    );
    expect(skipped.skipped).toBe(true);
    expect(skipped.room.interrogation?.turnIndex).toBe(1);

    // p1 returns in round 1 -> restored!
    const restored = restoreSkippedTurnIfEligible(
      skipped.room,
      'p1',
      t0 + INTERROGATION_PRESENCE_ABSENT_MS + 4_000,
    );
    expect(restored.restored).toBe(true);
    expect(restored.room.interrogation?.lastAutoSkip?.restoredAt).toBeDefined();

    // p2 asks -> turnIndex 2 (p3)
    const afterP2 = recordInterrogationExchange(restored.room, {
      playerId: 'p2',
      playerName: 'ندى',
      playerAvatar: DEFAULT_AVATAR_CONFIG,
      suspectId: 's1',
      suspectName: 'مشتبه 1',
      question: 'سؤال',
      answer: 'إجابة',
      suspectExpression: 'neutral',
      mode: 'offline_scripted',
    });
    expect(getRawTurnSlotPlayer(afterP2)?.id).toBe('p3');

    // p3 asks -> makeup slot activates for p1 in round 1!
    const afterP3 = recordInterrogationExchange(afterP2, {
      playerId: 'p3',
      playerName: 'كريم',
      playerAvatar: DEFAULT_AVATAR_CONFIG,
      suspectId: 's1',
      suspectName: 'مشتبه 1',
      question: 'سؤال',
      answer: 'إجابة',
      suspectExpression: 'neutral',
      mode: 'offline_scripted',
    });
    expect(afterP3.interrogation?.roundNumber).toBe(1);
    expect(getRawTurnSlotPlayer(afterP3)?.id).toBe('p1');
  });
});
