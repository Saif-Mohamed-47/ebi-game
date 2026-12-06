import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { createInitialDuelState } from '@/lib/duel/duel-engine';
import {
  createInitialInterrogationState,
  createInitialInvestigationProgress,
  createInitialRoomState,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, setStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomPhase, RoomState } from '@/types/game';

function makeJsonReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
    body: JSON.stringify(body),
  });
}

describe('Final3 Batch 3: tokenless rejoin across all active phases', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  const phases: RoomPhase[] = [
    'lobby',
    'case_briefing',
    'interrogation',
    'discussion',
    'voting',
    'reveal',
    'duel',
  ];

  it.each(phases)('allows non-host player to rejoin without token in phase "%s"', async (phase) => {
    const code = 'REJAAA';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const now = Date.now();
    const fullCase = buildFallbackCase({
      seed: `rejoin-${phase}`,
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const publicCase = sanitizeCaseForClient(fullCase);
    const seal = sealCaseForServer(fullCase, code);

    const base = createInitialRoomState({
      code,
      mode: phase === 'duel' ? 'duel' : 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });

    const room: RoomState = {
      ...base,
      phase,
      players: [
        ...base.players,
        {
          id: guestId,
          name: 'مريم',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: false,
          isReady: true,
          expression: 'neutral',
          joinedAt: now + 100,
        },
      ],
      activeCase: phase === 'lobby' ? null : publicCase,
      caseSeal: phase === 'lobby' ? null : seal,
      interrogation:
        phase === 'lobby' || phase === 'duel'
          ? null
          : createInitialInterrogationState(
              publicCase.suspects.map((s) => s.id),
              [hostId, guestId],
            ),
      investigation:
        phase === 'discussion'
          ? createInitialInvestigationProgress(base.settings.discussionMinutes)
          : null,
      duel: phase === 'duel' ? createInitialDuelState([hostId, guestId], now).duel : null,
      updatedAt: now + 200,
    };

    await setStoredRoom(
      code,
      {
        room,
        lastTouched: now,
        votingStartedAt: null,
        votingClosed: false,
        ...(phase === 'duel'
          ? { duelPrivate: createInitialDuelState([hostId, guestId], now).duelPrivate }
          : {}),
      },
      now,
    );

    const res = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'مريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      room?: RoomState;
      roomToken?: string;
    };
    expect(json.ok).toBe(true);
    expect(typeof json.roomToken).toBe('string');
    expect(json.room?.phase).toBe(phase);
    expect(json.room?.players.some((p) => p.id === guestId)).toBe(true);
  });

  it('blocks tokenless host impersonation with 403', async () => {
    const code = 'REJHST';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);

    const rejoinHost = await roomsPost(
      makeJsonReq({
        action: 'join',
        code,
        player: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(rejoinHost.status).toBe(403);
    const json = (await rejoinHost.json()) as { error?: string };
    expect(json.error).toContain('انتحال هوية المضيف');
  });
});
