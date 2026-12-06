import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as hintsRoute } from '@/app/api/hints/route';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { buildHintPreviewOffer } from '@/lib/hints/hint-engine';
import { createInitialInvestigationProgress, createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, getStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { HintPreviewOffer, HintRecord, RoomState } from '@/types/game';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.79'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Post-Playtest A3: Server-Persisted Hint Effects & Requester Verification', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('persists confirmed hint effects to the stored room under lock and ignores spoofed online requester', async () => {
    const code = 'HINTLK';
    const hostId = generatePlayerUuid();
    const player2Id = generatePlayerUuid();
    const fullCase = buildFallbackCase({
      seed: 'HINT-PERSIST-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const clientCase = sanitizeCaseForClient(fullCase);
    const caseSeal = sealCaseForServer(fullCase, code);

    const initialRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
    });

    const createRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: initialRoom }),
    );
    expect(createRes.status).toBe(200);
    const { roomToken: hostToken } = (await createRes.json()) as { roomToken: string };

    const joinRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: player2Id, name: 'نور', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(joinRes.status).toBe(200);
    const { room: joinedRoom, roomToken: p2Token } = (await joinRes.json()) as {
      room: RoomState;
      roomToken: string;
    };

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: hostToken,
        room: {
          ...joinedRoom,
          phase: 'interrogation',
          activeCase: clientCase,
          caseSeal,
          updatedAt: Date.now() + 100,
        },
      }),
    );

    // Player 2 previews a tier-3 hint, spoofing requestingPlayerId as hostId — server must use session.playerId (player2Id)
    const previewRes = await hintsRoute(
      makeJsonReq('http://localhost/api/hints', {
        action: 'preview',
        roomCode: code,
        roomToken: p2Token,
        caseId: fullCase.id,
        caseSeal,
        tier: 3,
        requestingPlayerId: hostId,
      }),
    );
    expect(previewRes.status).toBe(200);
    const previewData = (await previewRes.json()) as {
      ok: boolean;
      offer: HintPreviewOffer;
    };
    expect(previewData.ok).toBe(true);
    if (previewData.offer.consequence.affectedPlayerId) {
      expect(previewData.offer.consequence.affectedPlayerId).toBe(player2Id);
    }

    // Player 2 confirms the hint — server must apply consequences and persist to stored room
    const confirmRes = await hintsRoute(
      makeJsonReq('http://localhost/api/hints', {
        action: 'confirm',
        roomCode: code,
        roomToken: p2Token,
        caseId: fullCase.id,
        caseSeal,
        offer: previewData.offer,
        requestingPlayerId: hostId,
        requestingPlayerName: 'كريم',
        forceOffline: true,
      }),
    );
    expect(confirmRes.status).toBe(200);
    const confirmData = (await confirmRes.json()) as {
      ok: boolean;
      hint: HintRecord;
      room?: RoomState;
    };
    expect(confirmData.ok).toBe(true);
    expect(confirmData.hint.requestedByPlayerId).toBe(player2Id);
    expect(confirmData.hint.requestedByPlayerName).toBe('نور');
    expect(confirmData.room?.investigation?.revealedHints).toHaveLength(1);
    expect(confirmData.room?.investigation?.roomPointsPenalty).toBe(
      previewData.offer.consequence.pointsPenalty,
    );

    const storedAfter = await getStoredRoom(code);
    expect(storedAfter?.room.investigation?.revealedHints).toHaveLength(1);
    expect(storedAfter?.room.investigation?.roomPointsPenalty).toBe(
      previewData.offer.consequence.pointsPenalty,
    );
  });

  it('buildHintPreviewOffer never falls back to blaming eligibleVoters[0] when requestingPlayerId is already blocked', () => {
    const fullCase = buildFallbackCase({
      seed: 'HINT-NOBLAME-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const players = [
      { id: 'p1', name: 'أحمد', avatar: DEFAULT_AVATAR_CONFIG, isHost: true, isReady: true, joinedAt: 1, expression: 'neutral' as const },
      { id: 'p2', name: 'باسم', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: 2, expression: 'neutral' as const },
      { id: 'p3', name: 'تامر', avatar: DEFAULT_AVATAR_CONFIG, isHost: false, isReady: true, joinedAt: 3, expression: 'neutral' as const },
    ];
    const investigation = {
      ...createInitialInvestigationProgress(3),
      blockedVoterIds: ['p1'],
    };

    const offer = buildHintPreviewOffer({
      caseData: fullCase,
      tier: 3,
      players,
      investigation,
      refusingSuspectIds: [],
      requestingPlayerId: 'p1',
    });

    expect(offer.consequence.type).not.toBe('block_vote');
    expect(offer.consequence.affectedPlayerId).toBeUndefined();
  });
});
