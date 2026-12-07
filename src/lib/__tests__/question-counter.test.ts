import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  getPlayerFacingProgress,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.71',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F5 Batch 2: player-facing question counter', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('getPlayerFacingProgress tracks asked questions against budget and clamps at budget', () => {
    const base = createInitialRoomState({
      code: 'QCTAAA',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      interrogation: {
        ...createInitialInterrogationState(['s1', 's2'], ['p1', 'p2']),
        questionBudget: 9,
        questionsUsed: 0,
        turnIndex: 25,
        roundNumber: 13,
      },
    };
    expect(getPlayerFacingProgress(room)).toEqual({
      asked: 0,
      questionNumber: 1,
      budget: 9,
      remaining: 9,
      canAskMore: true,
    });

    const partial: RoomState = {
      ...room,
      interrogation: { ...room.interrogation!, questionsUsed: 3 },
    };
    expect(getPlayerFacingProgress(partial)).toEqual({
      asked: 3,
      questionNumber: 4,
      budget: 9,
      remaining: 6,
      canAskMore: true,
    });

    const exhausted: RoomState = {
      ...room,
      interrogation: { ...room.interrogation!, questionsUsed: 9 },
    };
    expect(getPlayerFacingProgress(exhausted)).toEqual({
      asked: 9,
      questionNumber: 9,
      budget: 9,
      remaining: 0,
      canAskMore: false,
    });
  });

  it('5 skips + 2 real questions yields asked=2, questionNumber=3, remaining=7', async () => {
    const code = 'QCTBBB';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const p3 = generatePlayerUuid();
    const p4 = generatePlayerUuid();
    const now = Date.now();
    const fullCase = buildFallbackCase({
      seed: 'QCT-SEED-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const publicCase = sanitizeCaseForClient(fullCase);
    const seal = sealCaseForServer(fullCase, code);

    const base = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const cr = await roomsPost(makeJsonReq({ action: 'create', code, room: base }));
    const { roomToken: t1 } = (await cr.json()) as { roomToken: string };
    const j2 = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: t2 } = (await j2.json()) as { roomToken: string };
    const j3 = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p3, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: t3 } = (await j3.json()) as { roomToken: string };
    const j4 = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p4, name: 'ريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: t4 } = (await j4.json()) as { roomToken: string };

    const stored = await getStoredRoom(code, now);
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          phase: 'interrogation',
          phaseStartedAt: now,
          activeCase: publicCase,
          caseSeal: seal,
          interrogation: {
            ...createInitialInterrogationState(
              publicCase.suspects.map((s) => s.id),
              [p1, p2, p3, p4],
            ),
            questionBudget: 9,
          },
        },
      },
      now,
    );

    const tokens = [t1, t2, t3, t4];
    for (let i = 0; i < 5; i += 1) {
      const skipRes = await roomsPost(
        makeJsonReq({ action: 'skip_turn', code }, tokens[i % 4]),
      );
      expect(skipRes.status).toBe(200);
    }

    // After 5 skips, turnIndex=5 -> holder is tokens[5 % 4] = t2
    const ask1 = await roomsPost(
      makeJsonReq(
        {
          action: 'record_exchange',
          code,
          exchange: {
            playerId: p2,
            playerName: 'ندى',
            playerAvatar: DEFAULT_AVATAR_CONFIG,
            suspectId: publicCase.suspects[0]!.id,
            suspectName: publicCase.suspects[0]!.name,
            question: 'سؤال 1',
            answer: 'إجابة 1',
            suspectExpression: 'neutral',
            mode: 'offline_scripted',
          },
        },
        t2,
      ),
    );
    expect(ask1.status).toBe(200);

    const ask2 = await roomsPost(
      makeJsonReq(
        {
          action: 'record_exchange',
          code,
          exchange: {
            playerId: p3,
            playerName: 'كريم',
            playerAvatar: DEFAULT_AVATAR_CONFIG,
            suspectId: publicCase.suspects[0]!.id,
            suspectName: publicCase.suspects[0]!.name,
            question: 'سؤال 2',
            answer: 'إجابة 2',
            suspectExpression: 'neutral',
            mode: 'offline_scripted',
          },
        },
        t3,
      ),
    );
    expect(ask2.status).toBe(200);
    const { room: finalRoom } = (await ask2.json()) as { room: RoomState };
    expect(getPlayerFacingProgress(finalRoom)).toEqual({
      asked: 2,
      questionNumber: 3,
      budget: 9,
      remaining: 7,
      canAskMore: true,
    });
  });
});
