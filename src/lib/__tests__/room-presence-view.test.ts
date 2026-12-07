import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { getHolderPresence } from '@/lib/room-presence';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, getStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

describe('F5 Batch 1: room presence projection & getHolderPresence', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('projects players[].lastSeenAt and presenceAbsentMs on GET without storing them', async () => {
    const code = 'PRJAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': roomToken },
      }),
    );
    expect(getRes.status).toBe(200);
    const json = (await getRes.json()) as { room: RoomState };
    expect(json.room.presenceAbsentMs).toBe(25_000);
    expect(json.room.players[0]?.presenceAbsentMs).toBe(25_000);
    expect(typeof json.room.players[0]?.lastSeenAt).toBe('number');

    const stored = await getStoredRoom(code);
    expect(stored?.room.presenceAbsentMs).toBeUndefined();
    expect(stored?.room.players[0]?.lastSeenAt).toBeUndefined();
    expect(stored?.room.players[0]?.presenceAbsentMs).toBeUndefined();
  });

  it('projects presenceAbsentMs on every player and lastSeenAt: null when player has no presence', async () => {
    const code = 'PRJCCC';
    const hostId = generatePlayerUuid();
    const ghostId = generatePlayerUuid();
    const now = Date.now();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };
    const { setStoredRoom } = await import('@/lib/security/room-store');
    const stored = await getStoredRoom(code, now);
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          phase: 'interrogation',
          players: [
            ...stored!.room.players,
            {
              id: ghostId,
              name: 'غائب',
              avatar: DEFAULT_AVATAR_CONFIG,
              isHost: false,
              isReady: true,
              expression: 'neutral',
              joinedAt: now,
            },
          ],
          presence: { [hostId]: now },
        },
      },
      now,
    );

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': roomToken },
      }),
    );
    expect(getRes.status).toBe(200);
    const json = (await getRes.json()) as { room: RoomState };
    expect(json.room.presenceAbsentMs).toBe(15_000);
    const ghost = json.room.players.find((p) => p.id === ghostId);
    expect(ghost?.lastSeenAt).toBeNull();
    expect(ghost?.presenceAbsentMs).toBe(15_000);
  });

  it('getHolderPresence distinguishes present, absent, and unknown', () => {
    const now = 1_000_000;
    const base = createInitialRoomState({
      code: 'PRJBBB',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const interrogationRoom: RoomState = {
      ...base,
      phase: 'interrogation',
      presenceAbsentMs: 15_000,
      presence: { p1: now - 4_000 },
    };
    expect(getHolderPresence(interrogationRoom, 'p1', now)).toEqual({
      state: 'present',
      ageMs: 4_000,
      absentAfterMs: 15_000,
    });

    const staleRoom: RoomState = {
      ...interrogationRoom,
      presence: { p1: now - 16_000 },
    };
    expect(getHolderPresence(staleRoom, 'p1', now)).toEqual({
      state: 'absent',
      ageMs: 16_000,
      absentAfterMs: 15_000,
    });

    const unknownRoom: RoomState = {
      ...interrogationRoom,
      presence: {},
    };
    expect(getHolderPresence(unknownRoom, 'p1', now).state).toBe('unknown');
  });
});
