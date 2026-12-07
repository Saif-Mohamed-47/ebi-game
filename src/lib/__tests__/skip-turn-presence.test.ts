import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import {
  createInitialInterrogationState,
  createInitialRoomState,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.61',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F5 Batch 1: skip_turn holder presence guard', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  async function setupInterrogationRoom(mode: 'online' | 'single_phone' = 'online') {
    const code = mode === 'single_phone' ? 'SKPSPH' : 'SKPONL';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const now = Date.now();
    const base = createInitialRoomState({
      code,
      mode,
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });
    const cr = await roomsPost(
      makeJsonReq({ action: 'create', code, room: base }),
    );
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };

    let guestTok = '';
    if (mode === 'online') {
      const jg = await roomsPost(
        makeJsonReq({
          action: 'join',
          code,
          player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      );
      guestTok = ((await jg.json()) as { roomToken: string }).roomToken;
    }

    const stored = await getStoredRoom(code, now);
    const players =
      mode === 'online'
        ? stored!.room.players
        : [
            ...stored!.room.players,
            {
              id: guestId,
              name: 'ندى',
              avatar: DEFAULT_AVATAR_CONFIG,
              isHost: false,
              isReady: true,
              expression: 'neutral' as const,
              joinedAt: now,
            },
          ];

    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          players,
          phase: 'interrogation',
          phaseStartedAt: now,
          presence: { [hostId]: now, [guestId]: now },
          interrogation: {
            ...createInitialInterrogationState(['s1', 's2'], [hostId, guestId]),
            turnIndex: 1, // guest's turn
          },
        },
      },
      now,
    );

    return { code, hostId, guestId, hostTok, guestTok, now };
  }

  it('rejects host skip_turn when turn holder is present (403 holder_present) and keeps turnIndex unchanged', async () => {
    const { code, hostTok } = await setupInterrogationRoom('online');
    const res = await roomsPost(
      makeJsonReq({ action: 'skip_turn', code }, hostTok),
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as {
      ok: boolean;
      code: string;
      holderPresence?: { ageMs: number | null; absentAfterMs: number };
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('holder_present');
    expect(json.holderPresence?.absentAfterMs).toBe(15_000);

    const stored = await getStoredRoom(code);
    expect(stored?.room.interrogation?.turnIndex).toBe(1);
    expect(stored?.room.interrogation?.lastAutoSkip).toBeUndefined();
  });

  it('allows host skip_turn when turn holder presence is >15s stale (200, reason=manual)', async () => {
    const { code, guestId, hostTok, now } = await setupInterrogationRoom('online');
    const stored = await getStoredRoom(code, now);
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          phaseStartedAt: now - 20_000,
          presence: {
            ...(stored!.room.presence ?? {}),
            [guestId]: now - 16_000,
          },
        },
      },
      now,
    );

    const res = await roomsPost(
      makeJsonReq({ action: 'skip_turn', code }, hostTok),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; room: RoomState };
    expect(json.ok).toBe(true);
    expect(json.room.interrogation?.turnIndex).toBe(2);
    expect(json.room.interrogation?.lastAutoSkip?.reason).toBe('manual');
  });

  it('allows turn holder to skip their own turn (self-skip -> 200)', async () => {
    const { code, guestTok } = await setupInterrogationRoom('online');
    const res = await roomsPost(
      makeJsonReq({ action: 'skip_turn', code }, guestTok),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { room: RoomState };
    expect(json.room.interrogation?.turnIndex).toBe(2);
  });

  it('rejects guest skip_turn when holder is present (403)', async () => {
    const { code, hostId, guestTok, now } = await setupInterrogationRoom('online');
    const stored = await getStoredRoom(code, now);
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          interrogation: {
            ...stored!.room.interrogation!,
            turnIndex: 0, // host's turn
          },
          presence: {
            ...(stored!.room.presence ?? {}),
            [hostId]: now,
          },
        },
      },
      now,
    );
    const res = await roomsPost(
      makeJsonReq({ action: 'skip_turn', code }, guestTok),
    );
    expect(res.status).toBe(403);
  });

  it('allows host skip_turn in single_phone mode (200)', async () => {
    const { code, hostTok } = await setupInterrogationRoom('single_phone');
    const res = await roomsPost(
      makeJsonReq({ action: 'skip_turn', code }, hostTok),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { room: RoomState };
    expect(json.room.interrogation?.turnIndex).toBe(2);
  });
});
