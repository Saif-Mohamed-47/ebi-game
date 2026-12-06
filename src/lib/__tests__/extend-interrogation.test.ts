import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { resolveExtendButtonState } from '@/components/interrogation/InterrogationRoom';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  extendInterrogationBudget,
  getInterrogationBudgetStatus,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(url: string, body: unknown, token?: string): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.88',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

function makeRoom(mode: 'online' | 'single_phone', hostId: string): RoomState {
  const base = createInitialRoomState({
    code: mode === 'online' ? 'EXTONL' : 'EXTSPH',
    mode,
    hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now: 100_000,
  });
  const fullCase = buildFallbackCase({
    seed: `EXTEND-${mode}`,
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 5,
  });
  const clientCase = sanitizeCaseForClient(fullCase);
  const seal = sealCaseForServer(fullCase, base.code);
  const withP2 = upsertPlayerInRoom(
    base,
    { id: 'p2', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
    100_000,
  );
  const withP3 = upsertPlayerInRoom(
    withP2,
    { id: 'p3', name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
    100_500,
  );
  return {
    ...withP3,
    phase: 'interrogation',
    activeCase: clientCase,
    caseSeal: seal,
    interrogation: createInitialInterrogationState(
      clientCase.suspects.map((s) => s.id),
      [hostId, 'p2', 'p3'],
      9,
    ),
  };
}

describe('Batch E: Extend interrogation button & persistence', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('resolveExtendButtonState handles remaining budget, exhausted budget, and non-host', () => {
    const remaining = resolveExtendButtonState({
      isHost: true,
      canAskMore: true,
      hasHandler: true,
    });
    expect(remaining.visible).toBe(true);
    expect(remaining.disabled).toBe(true);
    expect(remaining.reason).toContain('متاح لما الميزانية تخلص');
    expect(remaining.reason).not.toContain('دورين');

    const exhausted = resolveExtendButtonState({
      isHost: true,
      canAskMore: false,
      hasHandler: true,
    });
    expect(exhausted.visible).toBe(true);
    expect(exhausted.disabled).toBe(false);
    expect(exhausted.reason).toBeNull();

    const guest = resolveExtendButtonState({
      isHost: false,
      canAskMore: false,
      hasHandler: true,
    });
    expect(guest.visible).toBe(false);
  });

  it('online extend_interrogation returns 200 and updates budget +2 and penalty +2 for all players', async () => {
    const hostId = generatePlayerUuid();
    const room = makeRoom('online', hostId);

    const createRes = await roomsPost(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'create',
        code: room.code,
        room,
      }),
    );
    const { roomToken: hostToken } = (await createRes.json()) as {
      roomToken: string;
    };
    await roomsPost(
      makeJsonReq(
        'http://localhost/api/rooms',
        { action: 'sync', code: room.code, room },
        hostToken,
      ),
    );

    const extRes = await roomsPost(
      makeJsonReq(
        'http://localhost/api/rooms',
        { action: 'extend_interrogation', code: room.code },
        hostToken,
      ),
    );
    expect(extRes.status).toBe(200);
    const extJson = (await extRes.json()) as { ok: boolean; room: RoomState };
    expect(extJson.ok).toBe(true);
    expect(extJson.room.interrogation?.turnIndex).toBe(0);
    expect(getInterrogationBudgetStatus(extJson.room).budget).toBe(11);
    expect(extJson.room.investigation?.roomPointsPenalty).toBe(2);

    // Non-host cannot extend (403)
    const joinRes = await roomsPost(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code: room.code,
        player: { id: 'p2', name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: guestToken } = (await joinRes.json()) as {
      roomToken: string;
    };
    const guestExtRes = await roomsPost(
      makeJsonReq(
        'http://localhost/api/rooms',
        { action: 'extend_interrogation', code: room.code },
        guestToken,
      ),
    );
    expect(guestExtRes.status).toBe(403);

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${room.code}`, {
        headers: { 'x-ebi-room-token': hostToken },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { room: RoomState };
    expect(getInterrogationBudgetStatus(getJson.room).budget).toBe(11);
    expect(getJson.room.investigation?.roomPointsPenalty).toBe(2);
  });

  it('single_phone extendInterrogationBudget persists via sync and survives reload', async () => {
    const hostId = generatePlayerUuid();
    const room = makeRoom('single_phone', hostId);

    const createRes = await roomsPost(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'create',
        code: room.code,
        room,
      }),
    );
    const { roomToken: hostToken } = (await createRes.json()) as {
      roomToken: string;
    };

    const extended = extendInterrogationBudget(room, 2, 2);
    expect(getInterrogationBudgetStatus(extended).budget).toBe(11);
    expect(extended.investigation?.roomPointsPenalty).toBe(2);

    const syncRes = await roomsPost(
      makeJsonReq(
        'http://localhost/api/rooms',
        { action: 'sync', code: room.code, room: extended },
        hostToken,
      ),
    );
    expect(syncRes.status).toBe(200);

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${room.code}`, {
        headers: { 'x-ebi-room-token': hostToken },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { room: RoomState };
    expect(getInterrogationBudgetStatus(getJson.room).budget).toBe(11);
    expect(getJson.room.investigation?.roomPointsPenalty).toBe(2);
  });
});
