import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  mergeServerSnapshot,
  recordForensicRequestInRoom,
  recordInterrogationExchange,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.77'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
}

function makeSinglePhoneRoom(opts?: {
  turnIndex?: number;
  messages?: number;
  questionsUsed?: number;
  hostId?: string;
}): RoomState {
  const hostId = opts?.hostId ?? 'p1';
  const base = createInitialRoomState({
    code: 'SPFRNC',
    mode: 'single_phone',
    hostPlayer: { id: hostId, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
    now: 1_000_000,
  });
  const fullCase = buildFallbackCase({
    seed: 'SP-FORENSIC-1',
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 5,
  });
  const clientCase = sanitizeCaseForClient(fullCase);
  const seal = sealCaseForServer(fullCase, 'SPFRNC');

  let room: RoomState = {
    ...base,
    phase: 'interrogation',
    activeCase: clientCase,
    caseSeal: seal,
    players: [
      base.players[0]!,
      {
        id: 'p2',
        name: 'سامي',
        avatar: DEFAULT_AVATAR_CONFIG,
        isHost: false,
        isReady: true,
        joinedAt: 1_000_000,
        expression: 'neutral',
      },
      {
        id: 'p3',
        name: 'نور',
        avatar: DEFAULT_AVATAR_CONFIG,
        isHost: false,
        isReady: true,
        joinedAt: 1_000_000,
        expression: 'neutral',
      },
    ],
    interrogation: createInitialInterrogationState(
      clientCase.suspects.map((s) => s.id),
      [hostId, 'p2', 'p3'],
      9,
    ),
  };

  const count = opts?.messages ?? 0;
  for (let i = 0; i < count; i += 1) {
    const p = room.players[i % room.players.length]!;
    const s = clientCase.suspects[0]!;
    room = recordInterrogationExchange(
      room,
      {
        playerId: p.id,
        playerName: p.name,
        playerAvatar: p.avatar,
        suspectId: s.id,
        suspectName: s.name,
        question: `سؤال ${i + 1}`,
        answer: `جواب ${i + 1}`,
        suspectExpression: 'neutral',
        mode: 'offline_scripted',
      },
      1_001_000 + i * 1_000,
    );
  }
  if (opts?.turnIndex !== undefined && room.interrogation) {
    room.interrogation.turnIndex = opts.turnIndex;
  }
  if (opts?.questionsUsed !== undefined && room.interrogation) {
    room.interrogation.questionsUsed = opts.questionsUsed;
  }
  return room;
}

describe('Forensic request in single_phone & monotonic interrogation merge', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('recordForensicRequestInRoom never resets messages or turnIndex', () => {
    const room = makeSinglePhoneRoom({
      turnIndex: 2,
      messages: 1,
      questionsUsed: 2,
    });
    const next = recordForensicRequestInRoom(
      room,
      {
        testId: 'forensic-test-1',
        requestedByPlayerId: 'p1',
        requestedByName: 'سامي',
        resultAr: 'نتيجة',
        questionCost: 2,
      },
      2_000_000,
    );
    expect(next.interrogation!.messages).toHaveLength(1);
    expect(next.interrogation!.turnIndex).toBe(2);
    expect(next.interrogation!.questionsUsed).toBe(4);
    expect(next.interrogation!.forensicRequests).toHaveLength(1);
  });

  it('mergeServerSnapshot keeps local interrogation progress over a stale server room', () => {
    const local = makeSinglePhoneRoom({
      turnIndex: 2,
      messages: 1,
      questionsUsed: 2,
    });
    const server = makeSinglePhoneRoom({
      turnIndex: 0,
      messages: 0,
      questionsUsed: 0,
    });
    server.activeCase = local.activeCase;

    const merged = mergeServerSnapshot(local, server, { now: 2_000_000 });
    expect(merged.interrogation!.turnIndex).toBe(2);
    expect(merged.interrogation!.messages).toHaveLength(1);
    expect(merged.interrogation!.questionsUsed).toBe(2);
  });

  it('forensic_request rejects a client that is ahead of the stored room with 409 stale_room', async () => {
    const hostId = generatePlayerUuid();
    const initial = makeSinglePhoneRoom({
      hostId,
      turnIndex: 0,
      messages: 0,
      questionsUsed: 0,
    });

    const createRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'create',
        code: initial.code,
        room: initial,
      }),
    );
    expect(createRes.status).toBe(200);
    const { roomToken: hostToken } = (await createRes.json()) as {
      roomToken: string;
    };

    const syncRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code: initial.code,
        room: initial,
        roomToken: hostToken,
      }),
    );
    expect(syncRes.status).toBe(200);

    const res = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code: initial.code,
        roomToken: hostToken,
        testId: 'forensic-test-1',
        expectedTurnIndex: 2,
        expectedQuestionsUsed: 2,
      }),
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code?: string;
      srvTurn?: number;
      srvUsed?: number;
      room?: RoomState;
    };
    expect(body.code).toBe('stale_room');
    expect(body.srvTurn).toBe(0);
    expect(body.srvUsed).toBe(0);
    expect(body.room?.interrogation?.forensicRequests ?? []).toHaveLength(0);
  });

  it('forensic_request merges clientRoom for the single_phone host and preserves messages/turnIndex', async () => {
    const hostId = generatePlayerUuid();
    const initial = makeSinglePhoneRoom({
      hostId,
      turnIndex: 0,
      messages: 0,
      questionsUsed: 0,
    });

    const createRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'create',
        code: initial.code,
        room: initial,
      }),
    );
    expect(createRes.status).toBe(200);
    const { roomToken: hostToken } = (await createRes.json()) as {
      roomToken: string;
    };

    const syncRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code: initial.code,
        room: initial,
        roomToken: hostToken,
      }),
    );
    expect(syncRes.status).toBe(200);

    const roomWithTwoQuestions = makeSinglePhoneRoom({
      hostId,
      messages: 2,
    });
    roomWithTwoQuestions.activeCase = initial.activeCase;
    roomWithTwoQuestions.caseSeal = initial.caseSeal;

    const res = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code: initial.code,
        roomToken: hostToken,
        testId: 'forensic-test-1',
        expectedTurnIndex: 2,
        expectedQuestionsUsed: 2,
        clientRoom: roomWithTwoQuestions,
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; room: RoomState };
    expect(body.ok).toBe(true);
    expect(body.room.interrogation?.messages).toHaveLength(2);
    expect(body.room.interrogation?.questionsUsed).toBe(4);
    expect(body.room.interrogation?.turnIndex).toBe(2);
    expect(body.room.interrogation?.forensicRequests).toHaveLength(1);
  });
});
