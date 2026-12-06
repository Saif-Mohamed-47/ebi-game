import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import {
  FORENSIC_TIMEOUT_MS,
  executeForensicConfirm,
  resolveForensicDisabledReason,
  runForensicRequestWithTimeout,
  type ForensicErrorState,
} from '@/components/investigation/ForensicPanel';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  setStoredRoom,
} from '@/lib/security/room-store';
import {
  issueRoomSessionToken,
  resetServerVaultForTests,
  sealCaseForServer,
} from '@/lib/security/server-vault';
import type { RoomPhase, RoomState } from '@/types/game';

function makePostReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.77',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function seedRoom(phase: RoomPhase = 'interrogation') {
  const code = 'FRNSCA';
  const hostId = 'host-for-1';
  const guestId = 'guest-for-2';
  const now = Date.now();
  const fullCase = buildFallbackCase({
    seed: 'FORENSIC-TEST',
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 3,
  });
  const caseSeal = sealCaseForServer(fullCase, code);
  const publicCase = sanitizeCaseForClient(fullCase);

  let room = createInitialRoomState({
    code,
    mode: 'online',
    hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    now,
  });
  room = upsertPlayerInRoom(
    room,
    { id: guestId, name: 'عمر', avatar: DEFAULT_AVATAR_CONFIG },
    now,
  );
  room = {
    ...room,
    phase,
    activeCase: publicCase,
    caseSeal,
    interrogation: createInitialInterrogationState(
      publicCase.suspects.map((s) => s.id),
      [hostId, guestId],
    ),
  };

  await setStoredRoom(
    code,
    {
      room,
      lastTouched: now,
      votingStartedAt: null,
      votingClosed: false,
    },
    now,
  );

  const hostToken = issueRoomSessionToken({
    roomCode: code,
    playerId: hostId,
    isHost: true,
  });
  const guestToken = issueRoomSessionToken({
    roomCode: code,
    playerId: guestId,
    isHost: false,
  });
  return { code, hostId, guestId, hostToken, guestToken, fullCase };
}

describe('forensic timeout, /api/rooms error contract & idempotency', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('aborts hung onRequestTest (30s sleep) after 15s with code="timeout"', async () => {
    vi.useFakeTimers();
    const t0 = 1_000_000;
    vi.setSystemTime(t0);

    const hungCaller = () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 30_000);
      });

    const caughtPromise = runForensicRequestWithTimeout(hungCaller, 'forensic-test-1').catch(
      (err: unknown) => err,
    );

    await vi.advanceTimersByTimeAsync(FORENSIC_TIMEOUT_MS + 10);
    const err = (await caughtPromise) as Error & { code?: string };
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeGreaterThanOrEqual(14_900);
    expect(elapsed).toBeLessThanOrEqual(16_000);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('timeout');
    expect(err.message).toContain('الفحص اتأخر');
  });

  it('returns code="phase_changed" with requestId when forensic_request is sent in discussion phase', async () => {
    const { code, hostToken, fullCase } = await seedRoom('discussion');
    const testId = fullCase.forensic!.tests[0]!.id;

    const res = await roomsPost(
      makePostReq({ action: 'forensic_request', code, testId }, hostToken),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as {
      ok: boolean;
      code?: string;
      messageAr?: string;
      requestId?: string;
      retryable?: boolean;
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('phase_inactive');
    expect(json.messageAr).toBeTruthy();
    expect(json.requestId).toBeTruthy();
    expect(typeof json.retryable).toBe('boolean');
  });

  it('returns code="turn_mismatch" with requestId when forensic_request is sent by non-turn player', async () => {
    const { code, guestToken, fullCase } = await seedRoom('interrogation');
    const testId = fullCase.forensic!.tests[0]!.id;

    const res = await roomsPost(
      makePostReq({ action: 'forensic_request', code, testId }, guestToken),
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as {
      ok: boolean;
      code?: string;
      messageAr?: string;
      requestId?: string;
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('turn_mismatch');
    expect(json.messageAr).toBeTruthy();
    expect(json.requestId).toBeTruthy();
  });

  it('is idempotent when the same player repeats the same testId (200 instead of 409)', async () => {
    const { code, hostToken, fullCase } = await seedRoom('interrogation');
    const testId = fullCase.forensic!.tests[0]!.id;

    const first = await roomsPost(
      makePostReq({ action: 'forensic_request', code, testId }, hostToken),
    );
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { ok: boolean; room?: RoomState };
    expect(firstJson.ok).toBe(true);
    const countAfterFirst =
      firstJson.room!.interrogation?.forensicRequests?.length ?? 0;
    const questionsAfterFirst =
      firstJson.room!.interrogation?.questionsUsed ?? 0;

    const second = await roomsPost(
      makePostReq({ action: 'forensic_request', code, testId }, hostToken),
    );
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as {
      ok: boolean;
      idempotent?: boolean;
      room?: RoomState;
    };
    expect(secondJson.ok).toBe(true);
    expect(secondJson.idempotent).toBe(true);
    expect(secondJson.room!.interrogation?.forensicRequests?.length).toBe(
      countAfterFirst,
    );
    expect(secondJson.room!.interrogation?.questionsUsed).toBe(
      questionsAfterFirst,
    );
  });

  it('executeForensicConfirm reports forensic_unavailable instead of silent return when onRequestTest is missing', async () => {
    let errorState: ForensicErrorState | null = null;
    let loadingId: string | null = null;
    let confirmId: string | null = 'forensic-test-1';

    const ok = await executeForensicConfirm({
      testId: 'forensic-test-1',
      canRequest: true,
      loadingId,
      localTurnIndex: 2,
      onRequestTest: undefined,
      setLoadingId: (id) => {
        loadingId = id;
      },
      setErrorState: (err) => {
        errorState = err;
      },
      setConfirmTestId: (id) => {
        confirmId = id;
      },
    });

    expect(ok).toBe(false);
    expect(errorState).not.toBeNull();
    expect(errorState!.code).toBe('forensic_unavailable');
    expect(confirmId).toBe('forensic-test-1');
  });

  it('resolveForensicDisabledReason always returns a visible reason when disabled', () => {
    expect(
      resolveForensicDisabledReason({
        isHydrating: true,
        canRequest: false,
        turnHolderName: 'عمر',
        remainingBudget: 5,
        cost: 2,
        remainingCap: 2,
      }),
    ).toBe('بنزامن الحالة...');

    expect(
      resolveForensicDisabledReason({
        isHydrating: false,
        canRequest: false,
        turnHolderName: 'عمر',
        remainingBudget: 5,
        cost: 2,
        remainingCap: 2,
      }),
    ).toBe('مش دورك — الدور على عمر');

    expect(
      resolveForensicDisabledReason({
        isHydrating: false,
        canRequest: true,
        turnHolderName: 'سيف',
        remainingBudget: 1,
        cost: 2,
        remainingCap: 2,
      }),
    ).toContain('الميزانية مش كفاية');

    expect(
      resolveForensicDisabledReason({
        isHydrating: false,
        canRequest: true,
        turnHolderName: 'سيف',
        remainingBudget: 5,
        cost: 2,
        remainingCap: 2,
      }),
    ).toBeNull();
  });
});
