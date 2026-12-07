import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import {
  DEFAULT_AVATAR_CONFIG,
  generatePlayerUuid,
  sanitizeAvatarConfig,
} from '@/lib/avatar';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  reconcileInterrogationRoster,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { AvatarConfig } from '@/types/game';

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.140',
    },
    body: JSON.stringify(body),
  });
}

const AVATAR_KEYS: Array<keyof AvatarConfig> = [
  'faceShape',
  'skinTone',
  'hairStyle',
  'hairColor',
  'eyeStyle',
  'accessory',
  'bgColor',
];

function expectValidAvatar(avatar: unknown) {
  expect(avatar).toBeDefined();
  expect(typeof avatar).toBe('object');
  const rec = avatar as Record<string, unknown>;
  for (const key of AVATAR_KEYS) {
    expect(typeof rec[key], key).toBe('string');
    expect((rec[key] as string).length, key).toBeGreaterThan(0);
  }
}

describe('F11 Batch 5: late-join render safety & avatar sanitization', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('POST /api/rooms join sanitizes missing, malformed, and null avatars without throwing', async () => {
    const code = 'RNDAAA';
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: {
        id: generatePlayerUuid(),
        name: 'سيف',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);

    // 1) Missing avatar
    const jMissing = await roomsPost(
      makeRoomsReq({
        action: 'join',
        code,
        player: { id: generatePlayerUuid(), name: 'بلا أفاتار' },
      }),
    );
    expect(jMissing.status).toBe(200);
    const jMissingJson = (await jMissing.json()) as {
      room: { players: Array<{ avatar: AvatarConfig }> };
    };
    expectValidAvatar(jMissingJson.room.players[1]?.avatar);

    // 2) Malformed skinTone
    const jBad = await roomsPost(
      makeRoomsReq({
        action: 'join',
        code,
        player: {
          id: generatePlayerUuid(),
          name: 'أفاتار تالف',
          avatar: { skinTone: 123 },
        },
      }),
    );
    expect(jBad.status).toBe(200);
    const jBadJson = (await jBad.json()) as {
      room: { players: Array<{ avatar: AvatarConfig }> };
    };
    expectValidAvatar(jBadJson.room.players[2]?.avatar);

    // 3) Null avatar
    const jNull = await roomsPost(
      makeRoomsReq({
        action: 'join',
        code,
        player: { id: generatePlayerUuid(), name: 'نول', avatar: null },
      }),
    );
    expect(jNull.status).toBe(200);
    const jNullJson = (await jNull.json()) as {
      room: { players: Array<{ avatar: AvatarConfig }> };
    };
    expectValidAvatar(jNullJson.room.players[3]?.avatar);
  });

  it('sanitizeAvatarConfig & upsertPlayerInRoom normalize invalid configs and reconcileInterrogationRoster freezes budget', () => {
    expectValidAvatar(sanitizeAvatarConfig(undefined));
    expectValidAvatar(sanitizeAvatarConfig(null));
    expectValidAvatar(sanitizeAvatarConfig('x'));
    expectValidAvatar(sanitizeAvatarConfig({}));

    let room = createInitialRoomState({
      code: 'RNDBBB',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    room = upsertPlayerInRoom(room, {
      id: 'p2',
      name: 'ندى',
      avatar: DEFAULT_AVATAR_CONFIG,
    });
    room = upsertPlayerInRoom(room, {
      id: 'p3',
      name: 'كريم',
      avatar: DEFAULT_AVATAR_CONFIG,
    });
    const interrogation = createInitialInterrogationState(
      ['s1', 's2', 's3'],
      ['p1', 'p2', 'p3'],
      9,
    );
    interrogation.questionsUsed = 3;
    room = { ...room, phase: 'interrogation', interrogation };

    const withP4 = upsertPlayerInRoom(room, {
      id: 'p4',
      name: 'عمر',
      avatar: undefined as unknown as AvatarConfig,
    });
    expectValidAvatar(withP4.players.find((p) => p.id === 'p4')?.avatar);

    const reconciled = reconcileInterrogationRoster(withP4);
    expect(reconciled.room.interrogation?.turnOrder).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
    ]);
    expect(reconciled.room.interrogation?.questionBudget).toBe(9);
  });
});
