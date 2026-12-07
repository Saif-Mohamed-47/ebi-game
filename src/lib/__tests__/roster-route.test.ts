import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { computeInterrogationBudget } from '@/lib/difficulty';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  getCurrentTurnPlayer,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import {
  resetServerVaultForTests,
  sealCaseForServer,
} from '@/lib/security/server-vault';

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

describe('F8 Batch 5: interrogation turnOrder & roster route-level coverage', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('enforces join-order turnOrder, budget=9/12, record_exchange rotation, late-join append, sync preservation, and non-shrinking budget on leave', async () => {
    const code = 'RSTAAA';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const p3 = generatePlayerUuid();
    const p4 = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsRoute(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    const { roomToken: tok1 } = (await cr.json()) as { roomToken: string };

    const j2 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p2, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: tok2 } = (await j2.json()) as { roomToken: string };

    const j3 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p3, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: tok3, room: room3 } = (await j3.json()) as {
      roomToken: string;
      room: typeof hostRoom;
    };

    const fb5 = buildFallbackCase({
      seed: 'ROSTER-5',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const stored = await getStoredRoom(code, Date.now());
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...room3,
          activeCase: sanitizeCaseForClient(fb5),
          caseSeal: sealCaseForServer(fb5, code),
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    const advRes = await roomsRoute(
      makeJsonReq(
        {
          action: 'advance_phase',
          code,
          phase: 'interrogation',
          room: {
            ...room3,
            activeCase: sanitizeCaseForClient(fb5),
            caseSeal: sealCaseForServer(fb5, code),
            interrogation: createInitialInterrogationState(
              fb5.suspects.map((s) => s.id),
              [p1, p2, p3],
              computeInterrogationBudget({ playerCount: 3, suspectCount: 5 }),
            ),
          },
        },
        tok1,
      ),
    );
    expect(advRes.status).toBe(200);
    const advJson = (await advRes.json()) as {
      room: {
        interrogation: {
          turnOrder: string[];
          turnIndex: number;
          questionBudget: number;
          questionsUsed: number;
        };
      };
    };
    expect(advJson.room.interrogation.turnOrder).toEqual([p1, p2, p3]);
    expect(advJson.room.interrogation.questionBudget).toBe(9);
    expect(advJson.room.interrogation.turnIndex).toBe(0);

    // 3 record_exchange calls -> each player takes 1 turn and turnIndex wraps to 0
    const suspect = fb5.suspects[0]!;
    for (const [idx, tok] of [tok1, tok2, tok3].entries()) {
      const exRes = await roomsRoute(
        makeJsonReq(
          {
            action: 'record_exchange',
            code,
            exchange: {
              suspectId: suspect.id,
              suspectName: suspect.name,
              question: `سؤال ${idx + 1}`,
              answer: `رد ${idx + 1}`,
              mode: 'scripted',
            },
          },
          tok,
        ),
      );
      expect(exRes.status).toBe(200);
    }

    const after3 = await getStoredRoom(code, Date.now());
    expect(after3?.room.interrogation?.questionsUsed).toBe(3);
    expect(after3?.room.interrogation?.turnIndex).toBe(3);
    expect(getCurrentTurnPlayer(after3!.room)?.id).toBe(p1);

    // 4th player joins during interrogation -> appended at END of turnOrder, questionsUsed & budget unchanged
    const j4 = await roomsRoute(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: p4, name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(j4.status).toBe(200);
    const j4Json = (await j4.json()) as {
      room: {
        interrogation: {
          turnOrder: string[];
          questionsUsed: number;
          questionBudget: number;
        };
      };
    };
    expect(j4Json.room.interrogation.turnOrder).toEqual([p1, p2, p3, p4]);
    expect(j4Json.room.interrogation.questionsUsed).toBe(3);
    expect(j4Json.room.interrogation.questionBudget).toBeGreaterThanOrEqual(9);

    // Client sync with reordered turnOrder -> server preserves [p1, p2, p3, p4]
    const syncRes = await roomsRoute(
      makeJsonReq(
        {
          action: 'sync',
          code,
          room: {
            ...j4Json.room,
            interrogation: {
              ...j4Json.room.interrogation,
              turnOrder: [p4, p3, p2, p1],
            },
            updatedAt: Date.now() + 200,
          },
        },
        tok1,
      ),
    );
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      room: { interrogation: { turnOrder: string[] } };
    };
    expect(syncJson.room.interrogation.turnOrder).toEqual([p1, p2, p3, p4]);

    // Player leaves -> questionBudget does NOT shrink
    const leaveRes = await roomsRoute(
      makeJsonReq({ action: 'leave', code, playerId: p3 }, tok3),
    );
    expect(leaveRes.status).toBe(200);
    const leaveJson = (await leaveRes.json()) as {
      room: { interrogation: { questionBudget: number } };
    };
    expect(leaveJson.room.interrogation.questionBudget).toBe(
      j4Json.room.interrogation.questionBudget,
    );

    // Verify 7-suspect room budget = 12
    const code7 = 'RSTSVN';
    const room7 = createInitialRoomState({
      code: code7,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr7 = await roomsRoute(
      makeJsonReq({ action: 'create', code: code7, room: room7 }),
    );
    const { roomToken: tok7 } = (await cr7.json()) as { roomToken: string };
    await roomsRoute(
      makeJsonReq({
        action: 'join',
        code: code7,
        player: { id: p2, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    await roomsRoute(
      makeJsonReq({
        action: 'join',
        code: code7,
        player: { id: p3, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const fb7 = buildFallbackCase({
      seed: 'ROSTER-7',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 7,
    });
    const stored7 = await getStoredRoom(code7, Date.now());
    await setStoredRoom(
      code7,
      {
        ...stored7!,
        room: {
          ...stored7!.room,
          activeCase: sanitizeCaseForClient(fb7),
          caseSeal: sealCaseForServer(fb7, code7),
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );
    const adv7 = await roomsRoute(
      makeJsonReq(
        {
          action: 'advance_phase',
          code: code7,
          phase: 'interrogation',
          room: {
            ...stored7!.room,
            settings: { ...stored7!.room.settings, suspectCount: 7 },
            activeCase: sanitizeCaseForClient(fb7),
            caseSeal: sealCaseForServer(fb7, code7),
            interrogation: createInitialInterrogationState(
              fb7.suspects.map((s) => s.id),
              [p1, p2, p3],
              computeInterrogationBudget({ playerCount: 3, suspectCount: 7 }),
            ),
          },
        },
        tok7,
      ),
    );
    expect(adv7.status).toBe(200);
    const adv7Json = (await adv7.json()) as {
      room: { interrogation: { questionBudget: number } };
    };
    expect(adv7Json.room.interrogation.questionBudget).toBe(12);
  });
});
