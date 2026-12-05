import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.78'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Post-Playtest A2: Locked Voting Mutations, Idempotent start_voting, and 0-vote close_voting Guard', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('preserves concurrent votes alongside GET presence updates, guards 0-vote close_voting with 409, and keeps start_voting idempotent', async () => {
    const code = 'VOTELK';
    const hostId = generatePlayerUuid();
    const player2Id = generatePlayerUuid();
    const fullCase = buildFallbackCase({
      seed: 'VOTE-LOCK-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const clientCase = sanitizeCaseForClient(fullCase);
    const caseSeal = sealCaseForServer(fullCase, code);

    let room = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG },
    });

    const createRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room }),
    );
    expect(createRes.status).toBe(200);
    const { roomToken: hostToken } = (await createRes.json()) as { roomToken: string };

    const joinRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: player2Id, name: 'منة', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(joinRes.status).toBe(200);
    const joinPayload = (await joinRes.json()) as {
      room: typeof room;
      roomToken: string;
    };
    room = joinPayload.room;
    const p2Token = joinPayload.roomToken;

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: hostToken,
        room: {
          ...room,
          phase: 'discussion',
          activeCase: clientCase,
          caseSeal,
          updatedAt: Date.now() + 100,
        },
      }),
    );

    const start1 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'start_voting',
        code,
        roomToken: hostToken,
      }),
    );
    expect(start1.status).toBe(200);

    // Closing with 0 server votes must return 409
    const earlyClose = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'close_voting',
        code,
        roomToken: hostToken,
        caseId: fullCase.id,
        caseSeal,
      }),
    );
    expect(earlyClose.status).toBe(409);
    const earlyPayload = (await earlyClose.json()) as {
      ok: boolean;
      votesOnServer: number;
    };
    expect(earlyPayload.ok).toBe(false);
    expect(earlyPayload.votesOnServer).toBe(0);

    // Concurrent cast_vote from both players + concurrent GET presence
    const suspectA = fullCase.suspects[0]!.id;
    const suspectB = fullCase.suspects[1]!.id;
    const [vote1Res, getRes, vote2Res] = await Promise.all([
      roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'cast_vote',
          code,
          roomToken: hostToken,
          suspectId: suspectA,
        }),
      ),
      getRoomsRoute(
        new NextRequest(`http://localhost/api/rooms?code=${code}`, {
          method: 'GET',
          headers: {
            'x-ebi-room-token': hostToken,
            'x-forwarded-for': '198.51.100.78',
          },
        }),
      ),
      roomsRoute(
        makeJsonReq('http://localhost/api/rooms', {
          action: 'cast_vote',
          code,
          roomToken: p2Token,
          suspectId: suspectB,
        }),
      ),
    ]);

    expect(vote1Res.status).toBe(200);
    expect(getRes.status).toBe(200);
    expect(vote2Res.status).toBe(200);

    // Idempotent start_voting must NOT wipe existing votes
    const start2 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'start_voting',
        code,
        roomToken: hostToken,
      }),
    );
    expect(start2.status).toBe(200);
    const start2Data = (await start2.json()) as {
      room: { voting?: { votes: Array<{ playerId: string; suspectId: string }> } };
    };
    expect(start2Data.room.voting?.votes).toHaveLength(2);
    expect(
      start2Data.room.voting?.votes.find((v) => v.playerId === hostId)?.suspectId,
    ).toBe(suspectA);
    expect(
      start2Data.room.voting?.votes.find((v) => v.playerId === player2Id)?.suspectId,
    ).toBe(suspectB);

    // Now close_voting succeeds cleanly
    const closeRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'close_voting',
        code,
        roomToken: hostToken,
        caseId: fullCase.id,
        caseSeal,
      }),
    );
    expect(closeRes.status).toBe(200);
    const closeData = (await closeRes.json()) as {
      ok: boolean;
      votes: unknown[];
      revealToken: string;
    };
    expect(closeData.ok).toBe(true);
    expect(closeData.votes).toHaveLength(2);
    expect(closeData.revealToken).toBeTruthy();
  });
});
