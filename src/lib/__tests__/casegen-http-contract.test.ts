import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generateRoute } from '@/app/api/cases/generate/route';
import * as caseEngine from '@/lib/cases/case-engine';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  issueRoomSessionToken,
  resetServerVaultForTests,
} from '@/lib/security/server-vault';

function makeGenReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.90',
    },
    body: JSON.stringify(body),
  });
}

describe('/api/cases/generate HTTP error contract', () => {
  const prevSecret = process.env.EBI_SESSION_SECRET;
  const prevNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env.EBI_SESSION_SECRET = prevSecret;
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
  });

  it('returns { ok: false, code, requestId, error } on invalid roomCode (400)', async () => {
    const res = await generateRoute(makeGenReq({ roomCode: '12' }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as {
      ok: boolean;
      code?: string;
      requestId?: string;
      error?: string;
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('structural');
    expect(json.requestId).toBeTruthy();
    expect(json.error).toBeTruthy();
  });

  it('returns { ok: false, code, requestId, error } on invalid/non-host token (403)', async () => {
    const res = await generateRoute(
      makeGenReq({ roomCode: 'ABCDEF', roomToken: 'bad-token' }),
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as {
      ok: boolean;
      code?: string;
      requestId?: string;
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('config');
    expect(json.requestId).toBeTruthy();
  });

  it('returns 503 with code="config" when EBI_SESSION_SECRET is missing in production', async () => {
    const tok = issueRoomSessionToken({
      roomCode: 'ABCDEF',
      playerId: 'host-1',
      isHost: true,
    });
    delete process.env.EBI_SESSION_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const res = await generateRoute(
      makeGenReq({ roomCode: 'ABCDEF', roomToken: tok }),
    );
    expect(res.status).toBe(503);
    const json = (await res.json()) as {
      ok: boolean;
      code?: string;
      requestId?: string;
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('config');
    expect(json.requestId).toBeTruthy();
  });

  it('returns 503 with code="deadline" when generation throws a timeout error', async () => {
    const hostToken = issueRoomSessionToken({
      roomCode: 'ABCDEF',
      playerId: 'host-1',
      isHost: true,
    });
    vi.spyOn(caseEngine, 'generateOrLoadCase').mockRejectedValueOnce(
      new Error('gemini request timed out after 15000ms'),
    );

    const res = await generateRoute(
      makeGenReq({ roomCode: 'ABCDEF', roomToken: hostToken }),
    );
    expect(res.status).toBe(503);
    const json = (await res.json()) as {
      ok: boolean;
      code?: string;
      requestId?: string;
      error?: string;
    };
    expect(json.ok).toBe(false);
    expect(json.code).toBe('deadline');
    expect(json.requestId).toBeTruthy();
    expect(json.error).toBeTruthy();
  });

  it('never leaks diagnostics, model, or provider in successful /api/cases/generate client payload', async () => {
    const hostToken = issueRoomSessionToken({
      roomCode: 'ABCDEF',
      playerId: 'host-1',
      isHost: true,
    });
    const { buildFallbackCase } = await import('@/data/fallback-cases');
    const fb = buildFallbackCase({
      seed: 'NO-LEAK',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    fb.generationMeta.mode = 'ai_gemini';
    fb.generationMeta.verifiedByAi = true;
    fb.generationMeta.diagnostics = [
      {
        attempt: 1,
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        durationMs: 900,
        hardFailures: [],
        softWarnings: [],
      },
    ];
    vi.spyOn(caseEngine, 'generateOrLoadCase').mockResolvedValueOnce(fb);

    const res = await generateRoute(
      makeGenReq({ roomCode: 'ABCDEF', roomToken: hostToken, seed: 'NO-LEAK' }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      caseData?: Record<string, unknown>;
    };
    expect(json.ok).toBe(true);
    const serialized = JSON.stringify(json.caseData);
    expect(serialized).not.toContain('diagnostics');
    expect(serialized).not.toContain('gemini-3.5-flash-lite');
    expect(serialized).not.toContain('"provider"');
    expect(serialized).not.toContain('"model"');
  });

  it('F8 Batch 4: room budget exhaustion reports capacityReason=room_budget_exhausted and never emits quota_fallback', async () => {
    const { POST: roomsPost } = await import('@/app/api/rooms/route');
    const { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } = await import('@/lib/avatar');
    const { createInitialRoomState } = await import('@/lib/room-state');
    const { getStoredRoom, setStoredRoom } = await import('@/lib/security/room-store');

    const code = 'CAPAAA';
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
    expect(cr.status).toBe(200);
    const { roomToken } = (await cr.json()) as { roomToken: string };

    const now = Date.now();
    const stored = await getStoredRoom(code, now);
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          caseGenWindow: { count: 15, startedAt: now },
        },
        lastTouched: now,
      },
      now,
    );

    const res = await generateRoute(
      makeGenReq({ roomCode: code, roomToken, seed: 'CAP-TEST' }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      caseData?: {
        generationMeta?: {
          caseGen?: { capacityReason?: string; verificationSource?: string };
        };
      };
    };
    expect(json.caseData?.generationMeta?.caseGen?.capacityReason).toBe(
      'room_budget_exhausted',
    );
    expect(JSON.stringify(json)).not.toContain('quota_fallback');
  });
});
