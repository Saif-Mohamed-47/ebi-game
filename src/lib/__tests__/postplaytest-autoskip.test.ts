import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as interrogateRoute } from '@/app/api/interrogate/route';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  PRESENCE_ABSENT_MS,
  autoSkipAbsentTurnHolder,
  createInitialInterrogationState,
  createInitialRoomState,
  getCurrentTurnPlayer,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.80'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Post-Playtest Batch B: Auto-Skip Absent Turn Holder', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('autoSkipAbsentTurnHolder skips absent slot holder only when online and at least one player is connected', () => {
    const t0 = 1_000_000;
    const base = createInitialRoomState({
      code: 'ASKIP1',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
      now: t0,
    });
    const room: RoomState = {
      ...base,
      phase: 'interrogation',
      players: [
        base.players[0]!,
        { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0 + 10, expression: 'neutral' },
        { id: 'p3', name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: t0 + 20, expression: 'neutral' },
      ],
      presence: {
        p1: t0,
        p2: t0 + PRESENCE_ABSENT_MS,
        p3: t0 + PRESENCE_ABSENT_MS,
      },
      interrogation: createInitialInterrogationState(['s1', 's2', 's3'], ['p1', 'p2', 'p3']),
    };

    // Not absent yet at t0 + 1000
    expect(autoSkipAbsentTurnHolder(room, t0 + 1000).skipped).toBe(false);

    // At t0 + PRESENCE_ABSENT_MS + 1000, p1 is absent while p2 & p3 are connected
    const res = autoSkipAbsentTurnHolder(room, t0 + PRESENCE_ABSENT_MS + 1000);
    expect(res.skipped).toBe(true);
    expect(res.skippedPlayer?.id).toBe('p1');
    expect(res.room.interrogation?.turnIndex).toBe(1);
    expect(res.room.interrogation?.lastAutoSkip).toEqual({
      playerId: 'p1',
      playerName: 'أحمد',
      at: t0 + PRESENCE_ABSENT_MS + 1000,
    });
    expect(getCurrentTurnPlayer(res.room, t0 + PRESENCE_ABSENT_MS + 1000)?.id).toBe('p2');

    // Single phone never auto-skips
    const singlePhoneRoom: RoomState = {
      ...room,
      settings: { ...room.settings, mode: 'single_phone' },
    };
    expect(autoSkipAbsentTurnHolder(singlePhoneRoom, t0 + PRESENCE_ABSENT_MS + 1000).skipped).toBe(false);

    // All absent does not auto-skip
    const allAbsent = autoSkipAbsentTurnHolder(room, t0 + PRESENCE_ABSENT_MS * 3);
    expect(allAbsent.skipped).toBe(false);
  });

  it('auto-skips absent turn holder during heartbeat and GET /api/rooms so connected player can interrogate immediately', async () => {
    const t0 = 5_000_000;
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const code = 'ASKIPB';
      const p1 = generatePlayerUuid();
      const p2 = generatePlayerUuid();
      const p3 = generatePlayerUuid();

      const fullCase = buildFallbackCase({
        seed: 'AUTO-SKIP-2',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 4,
      });
      const clientCase = sanitizeCaseForClient(fullCase);
      const caseSeal = sealCaseForServer(fullCase, code);

      let room = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: p1, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
        now: t0,
      });
      const cr = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room }),
      );
      const { roomToken: t1 } = (await cr.json()) as { roomToken: string };

      const j2 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: p2, name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { roomToken: t2 } = (await j2.json()) as { roomToken: string };

      const j3 = await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'join',
          code,
          player: { id: p3, name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      const { room: r3, roomToken: t3 } = (await j3.json()) as {
        room: RoomState;
        roomToken: string;
      };
      room = r3;

      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'sync',
          code,
          roomToken: t1,
          room: {
            ...room,
            phase: 'interrogation',
            activeCase: clientCase,
            caseSeal,
            interrogation: createInitialInterrogationState(
              fullCase.suspects.map((s) => s.id),
              [p1, p2, p3],
            ),
            updatedAt: t0 + 100,
          },
        }),
      );

      // Advance time past PRESENCE_ABSENT_MS; p2 & p3 heartbeat while p1 goes dark
      dateSpy.mockReturnValue(t0 + PRESENCE_ABSENT_MS + 5_000);
      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: t2,
        }),
      );
      await roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'heartbeat',
          code,
          roomToken: t3,
        }),
      );

      const getRes = await getRoomsRoute(
        new NextRequest(`http://localhost/api/rooms?code=${code}`, {
          method: 'GET',
          headers: {
            'x-ebi-room-token': t2,
            'x-forwarded-for': '198.51.100.80',
          },
        }),
      );
      expect(getRes.status).toBe(200);
      const getPayload = (await getRes.json()) as { room: RoomState };
      expect(getPayload.room.interrogation?.turnIndex).toBe(1);
      expect(getPayload.room.interrogation?.lastAutoSkip?.playerId).toBe(p1);

      // Now p2 can interrogate on turnIndex=1
      const intRes = await interrogateRoute(
        makeJsonReq('http://localhost/api/interrogate', {
          roomCode: code,
          roomToken: t2,
          caseId: fullCase.id,
          caseSeal,
          suspectId: fullCase.suspects[0]!.id,
          question: 'كنت فين ساعة الحادث؟',
          playerId: p2,
          playerName: 'باسم',
          expectedTurnIndex: 1,
          forceOffline: true,
        }),
      );
      expect(intRes.status).toBe(200);
    } finally {
      dateSpy.mockRestore();
    }
  });
});
