import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as interrogateRoute } from '@/app/api/interrogate/route';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { ensureDuelPrivateState } from '@/lib/duel/duel-engine';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.77'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Post-Playtest A1: Duel Private State Persistence & Reconstruction', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('rebuilds missing duelPrivate lazily via ensureDuelPrivateState and keeps duel_view, interrogate, duel_accuse, and duel_forfeit working', async () => {
    const baseNow = 2_000_000;
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);
    try {
    const code = 'DUELRV';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const fullCase = buildFallbackCase({
      seed: 'DUEL-RECOVER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const clientCase = sanitizeCaseForClient(fullCase);
    const caseSeal = sealCaseForServer(fullCase, code);

    let room = createInitialRoomState({
      code,
      mode: 'duel',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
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
        player: { id: guestId, name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(joinRes.status).toBe(200);
    const joinPayload = (await joinRes.json()) as {
      room: typeof room;
      roomToken: string;
    };
    room = joinPayload.room;
    const guestToken = joinPayload.roomToken;

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: hostToken,
        room: {
          ...room,
          activeCase: clientCase,
          caseSeal,
          updatedAt: Date.now() + 100,
        },
      }),
    );

    const startRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'duel_start',
        code,
        roomToken: hostToken,
      }),
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as { room: typeof room };
    const duelStartsAt = started.room.duel!.startsAt;

    // Simulate duelPrivate missing (e.g. legacy DB row without duel_private column)
    const storedBefore = await getStoredRoom(code);
    expect(storedBefore?.duelPrivate).toBeDefined();
    await setStoredRoom(code, {
      ...storedBefore!,
      duelPrivate: undefined,
    });

    const rebuilt = ensureDuelPrivateState(
      { ...storedBefore!, duelPrivate: undefined },
      duelStartsAt + 500,
    );
    expect(rebuilt.recovered).toBe(true);
    expect(rebuilt.entry.duelPrivate?.players[hostId]).toBeDefined();
    expect(rebuilt.entry.duelPrivate?.players[guestId]).toBeDefined();

    // duel_view should recover instead of returning 404
    const viewRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'duel_view',
        code,
        roomToken: guestToken,
      }),
    );
    expect(viewRes.status).toBe(200);
    const viewData = (await viewRes.json()) as {
      ok: boolean;
      duel: { status: string; playerIds: string[] };
      questionsUsed: number;
    };
    expect(viewData.ok).toBe(true);
    expect(viewData.duel.playerIds).toContain(guestId);
    expect(viewData.questionsUsed).toBe(0);

    // Drop duelPrivate again and verify /api/interrogate also recovers cleanly (advance past countdown)
    dateSpy.mockReturnValue(duelStartsAt + 500);
    const storedBeforeInt = await getStoredRoom(code);
    await setStoredRoom(code, {
      ...storedBeforeInt!,
      duelPrivate: undefined,
    });

    const intRes = await interrogateRoute(
      makeJsonReq('http://localhost/api/interrogate', {
        roomCode: code,
        roomToken: hostToken,
        caseId: fullCase.id,
        caseSeal,
        suspectId: fullCase.suspects[0]!.id,
        question: 'كنت فين وقت الحادث؟',
        playerId: hostId,
        playerName: 'سيف',
        forceOffline: true,
      }),
    );
    expect(intRes.status).toBe(200);

    // Presence GET must preserve duelPrivate
    const getRes = await getRoomsRoute(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        method: 'GET',
        headers: {
          'x-ebi-room-token': hostToken,
          'x-forwarded-for': '198.51.100.77',
        },
      }),
    );
    expect(getRes.status).toBe(200);
    const storedAfterGet = await getStoredRoom(code);
    expect(storedAfterGet?.duelPrivate?.players[hostId]?.questionsUsed).toBe(1);

    // Wrong accusation recovers if duelPrivate is missing
    await setStoredRoom(code, {
      ...storedAfterGet!,
      duelPrivate: undefined,
    });
    const innocent = fullCase.suspects.find(
      (s) => s.id !== fullCase.solution.culpritId,
    )!;
    const accRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'duel_accuse',
        code,
        roomToken: guestToken,
        suspectId: innocent.id,
        caseId: fullCase.id,
        caseSeal,
      }),
    );
    expect(accRes.status).toBe(200);

    // Forfeit recovers if duelPrivate is missing
    const storedBeforeForfeit = await getStoredRoom(code);
    await setStoredRoom(code, {
      ...storedBeforeForfeit!,
      duelPrivate: undefined,
    });
    const forfeitRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'duel_forfeit',
        code,
        roomToken: hostToken,
      }),
    );
    expect(forfeitRes.status).toBe(200);
    const forfeitData = (await forfeitRes.json()) as {
      duel?: { status: string; result?: { winnerId: string | null } };
    };
    expect(forfeitData.duel?.status).toBe('finished');
    expect(forfeitData.duel?.result?.winnerId).toBe(guestId);
    } finally {
      dateSpy.mockRestore();
    }
  });
});
