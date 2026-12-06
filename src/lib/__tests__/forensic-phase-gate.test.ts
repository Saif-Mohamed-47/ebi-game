import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  resolveActivePhase,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import {
  issueRoomSessionToken,
  resetServerVaultForTests,
  sealCaseForServer,
} from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

function postReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.88',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('Batch F: forensic phase gate, single_phone sync & server leak guard', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('allows forensic_request (200) when phase="case_briefing" with activeCase & interrogation, and rejects (400 phase_inactive) without interrogation', async () => {
    const code = 'GATEAB';
    const hostId = 'host-g1';
    const now = Date.now();
    const fullCase = buildFallbackCase({
      seed: 'GATE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const caseSeal = sealCaseForServer(fullCase, code);
    const publicCase = sanitizeCaseForClient(fullCase);
    const hostToken = issueRoomSessionToken({
      roomCode: code,
      playerId: hostId,
      isHost: true,
    });

    const baseRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });

    // Without interrogation -> 400 phase_inactive
    await setStoredRoom(
      code,
      {
        room: { ...baseRoom, phase: 'case_briefing', activeCase: publicCase, caseSeal },
        lastTouched: now,
        votingStartedAt: null,
        votingClosed: false,
      },
      now,
    );
    const testId = fullCase.forensic!.tests[0]!.id;
    const noIntRes = await roomsPost(
      postReq({ action: 'forensic_request', code, testId }, hostToken),
    );
    expect(noIntRes.status).toBe(400);
    const noIntJson = (await noIntRes.json()) as { code?: string; requestId?: string };
    expect(noIntJson.code).toBe('phase_inactive');
    expect(noIntJson.requestId).toBeTruthy();

    // With activeCase + interrogation even while phase="case_briefing" -> resolveActivePhase='interrogation' -> 200
    const withIntRoom: RoomState = {
      ...baseRoom,
      phase: 'case_briefing',
      activeCase: publicCase,
      caseSeal,
      interrogation: createInitialInterrogationState(
        publicCase.suspects.map((s) => s.id),
        [hostId],
      ),
    };
    expect(resolveActivePhase(withIntRoom)).toBe('interrogation');
    await setStoredRoom(
      code,
      { room: withIntRoom, lastTouched: now, votingStartedAt: null, votingClosed: false },
      now,
    );
    const okRes = await roomsPost(
      postReq({ action: 'forensic_request', code, testId }, hostToken),
    );
    expect(okRes.status).toBe(200);
  });

  it('persists single_phone activeCase, caseSeal, and interrogation phase via advance_phase and unseals without body.caseSeal', async () => {
    const code = 'SNGLPH';
    const hostId = 'host-sp1';
    const now = Date.now();
    const fullCase = buildFallbackCase({
      seed: 'SINGLE-PHONE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const caseSeal = sealCaseForServer(fullCase, code);
    const publicCase = sanitizeCaseForClient(fullCase);

    const lobbyRoom = createInitialRoomState({
      code,
      mode: 'single_phone',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now,
    });

    const createRes = await roomsPost(
      postReq({ action: 'create', code, room: lobbyRoom }),
    );
    expect(createRes.status).toBe(200);
    const { roomToken } = (await createRes.json()) as { roomToken: string };
    expect(roomToken).toBeTruthy();

    const interrogationRoom: RoomState = {
      ...lobbyRoom,
      phase: 'interrogation',
      activeCase: publicCase,
      caseSeal,
      interrogation: createInitialInterrogationState(
        publicCase.suspects.map((s) => s.id),
        [hostId],
      ),
    };

    const advRes = await roomsPost(
      postReq(
        {
          action: 'advance_phase',
          code,
          phase: 'interrogation',
          caseId: publicCase.id,
          caseSeal,
          room: interrogationRoom,
        },
        roomToken,
      ),
    );
    expect(advRes.status).toBe(200);

    const stored = await getStoredRoom(code, now);
    expect(stored?.room.phase).toBe('interrogation');
    expect(stored?.room.activeCase?.id).toBe(publicCase.id);
    expect(stored?.room.caseSeal).toBe(caseSeal);

    // Forensic request WITHOUT body.caseSeal succeeds using server-stored caseSeal
    const testId = fullCase.forensic!.tests[0]!.id;
    const forRes = await roomsPost(
      postReq({ action: 'forensic_request', code, testId }, roomToken),
    );
    expect(forRes.status).toBe(200);
    const forJson = (await forRes.json()) as { ok: boolean; room?: RoomState };
    expect(forJson.ok).toBe(true);
    const resultAr = forJson.room!.interrogation!.forensicRequests![0]!.resultAr;
    for (const s of fullCase.suspects) {
      for (const tok of s.name.split(/\s+/).filter((w) => w.length >= 3)) {
        expect(resultAr).not.toContain(tok);
      }
    }
  });

  it('replaces leaked suspect name in sealed forensic resultAr with safe offline text on server before saving', async () => {
    const code = 'LEAKGD';
    const hostId = 'host-lk1';
    const now = Date.now();
    const base = buildFallbackCase({
      seed: 'LEAK-GUARD',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const culprit = base.suspects.find((s) => s.isCulprit)!;
    const leakyCase = {
      ...base,
      forensic: {
        ...base.forensic!,
        tests: base.forensic!.tests.map((t, i) =>
          i === 0 ? { ...t, resultAr: `الآثار تطابق ${culprit.name} تماماً.` } : t,
        ),
      },
    };
    const caseSeal = sealCaseForServer(leakyCase, code);
    const publicCase = sanitizeCaseForClient(leakyCase);
    const hostToken = issueRoomSessionToken({
      roomCode: code,
      playerId: hostId,
      isHost: true,
    });

    const room: RoomState = {
      ...createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
        now,
      }),
      phase: 'interrogation',
      activeCase: publicCase,
      caseSeal,
      interrogation: createInitialInterrogationState(
        publicCase.suspects.map((s) => s.id),
        [hostId],
      ),
    };
    await setStoredRoom(
      code,
      { room, lastTouched: now, votingStartedAt: null, votingClosed: false },
      now,
    );

    const res = await roomsPost(
      postReq(
        { action: 'forensic_request', code, testId: leakyCase.forensic!.tests[0]!.id },
        hostToken,
      ),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { room: RoomState };
    const savedResult = json.room.interrogation!.forensicRequests![0]!.resultAr;
    for (const tok of culprit.name.split(/\s+/).filter((w) => w.length >= 3)) {
      expect(savedResult).not.toContain(tok);
    }
  });
});
