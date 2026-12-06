import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { resolveRevealView } from '@/lib/realtime/host-session';
import {
  createInitialInterrogationState,
  createInitialRoomState,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, setStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.13',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F4 Batch 1: reveal gate & view resolution', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('reveal phase returns revealAvailable and solution', async () => {
    const code = 'REVAAA';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const now = Date.now();
    const fullCase = buildFallbackCase({
      seed: 'REV-GATE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const publicCase = sanitizeCaseForClient(fullCase);
    const seal = sealCaseForServer(fullCase, code);

    const base = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: base }),
    );
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };
    const jg = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: guestTok } = (await jg.json()) as { roomToken: string };

    await setStoredRoom(
      code,
      {
        room: {
          ...base,
          players: [
            ...base.players,
            {
              id: guestId,
              name: 'ندى',
              avatar: DEFAULT_AVATAR_CONFIG,
              isHost: false,
              isReady: true,
              expression: 'neutral',
              joinedAt: now + 10,
            },
          ],
          phase: 'voting',
          activeCase: publicCase,
          caseSeal: seal,
          interrogation: createInitialInterrogationState(
            publicCase.suspects.map((s) => s.id),
            [hostId, guestId],
          ),
          voting: {
            votes: [
              {
                playerId: hostId,
                playerName: 'سيف',
                suspectId: fullCase.solution.culpritId,
                suspectName: 'المشتبه',
                votedAt: now,
                reactionMs: 5000,
              },
            ],
            startedAt: now,
            closedAt: null,
          },
          updatedAt: now + 50,
        },
        lastTouched: now,
        votingStartedAt: now,
        votingClosed: false,
      },
      now,
    );

    const closeRes = await roomsPost(
      makeJsonReq({ action: 'close_voting', code }, hostTok),
    );
    expect(closeRes.status).toBe(200);

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': guestTok },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      revealAvailable?: boolean;
      room: { phase: string; activeCase?: { solution?: { culpritId?: string } } };
    };
    expect(getJson.room.phase).toBe('reveal');
    expect(getJson.revealAvailable).toBe(true);
    expect(getJson.room.activeCase?.solution?.culpritId).toBe(
      fullCase.solution.culpritId,
    );
  });

  it('resolveRevealView returns reveal_loading when payload missing, never interrogation', () => {
    expect(
      resolveRevealView({
        phase: 'reveal',
        revealAvailable: false,
        hasSolution: false,
      }),
    ).toBe('reveal_loading');

    expect(
      resolveRevealView({
        phase: 'reveal',
        revealAvailable: true,
        hasSolution: true,
      }),
    ).toBe('reveal_ready');

    expect(
      resolveRevealView({
        phase: 'interrogation',
        revealAvailable: false,
        hasSolution: false,
      }),
    ).toBe('not_reveal');
  });

  it('advance_phase cannot move to reveal', async () => {
    const code = 'REVBBB';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };

    const advRes = await roomsPost(
      makeJsonReq({ action: 'advance_phase', code, phase: 'reveal' }, hostTok),
    );
    expect(advRes.status).toBe(403);
    const advJson = (await advRes.json()) as { code?: string };
    expect(advJson.code).toBe('phase_not_allowed');
  });
});
