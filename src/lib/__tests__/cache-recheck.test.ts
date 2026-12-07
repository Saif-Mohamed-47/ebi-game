import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import {
  applyVerificationMeta,
  resolveCacheRecheckDecision,
} from '@/lib/cases/case-budget';
import { recheckServedCase, type LlmCaller } from '@/lib/cases/case-engine';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import * as llmProvider from '@/lib/llm/provider';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import {
  resetServerVaultForTests,
  sealCaseForServer,
  unsealCaseForServer,
} from '@/lib/security/server-vault';

function makeRoomsReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.22',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(body: unknown, token?: string): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.22',
      ...(token ? { 'x-ebi-room-token': token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('F7 Batch 3: host-scoped deterministic cache recheck', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolveCacheRecheckDecision returns all 5 deterministic reasons', () => {
    expect(
      resolveCacheRecheckDecision({
        samplingDue: false,
        cachedVerified: false,
        canVerify: true,
        remainingMs: 10_000,
        minVerifierMs: 4_000,
      }),
    ).toEqual({ recheck: false, reason: 'not_due' });

    expect(
      resolveCacheRecheckDecision({
        samplingDue: true,
        cachedVerified: true,
        canVerify: true,
        remainingMs: 10_000,
        minVerifierMs: 4_000,
      }),
    ).toEqual({ recheck: false, reason: 'already_verified' });

    expect(
      resolveCacheRecheckDecision({
        samplingDue: true,
        cachedVerified: false,
        canVerify: false,
        remainingMs: 10_000,
        minVerifierMs: 4_000,
      }),
    ).toEqual({ recheck: false, reason: 'no_verifier' });

    expect(
      resolveCacheRecheckDecision({
        samplingDue: true,
        cachedVerified: false,
        canVerify: true,
        remainingMs: 2_500,
        minVerifierMs: 4_000,
      }),
    ).toEqual({ recheck: false, reason: 'deadline' });

    expect(
      resolveCacheRecheckDecision({
        samplingDue: true,
        cachedVerified: false,
        canVerify: true,
        remainingMs: 10_000,
        minVerifierMs: 4_000,
      }),
    ).toEqual({ recheck: true, reason: 'recheck' });
  });

  it('recheckServedCase updates verification meta on acceptance without mutating case payload, and preserves meta on rejection', async () => {
    const fb = buildFallbackCase({
      seed: 'RECHECK-UNIT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-UNIT-1',
        generationMeta: { ...fb.generationMeta, mode: 'ai_gemini' },
      },
      { verifierRan: false, verificationMs: 0 },
    );

    const acceptCaller: LlmCaller = async <T>() => {
      const verdict = {
        culpritId: fb.solution.culpritId,
        logicalHoles: [],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'consistent',
      };
      return {
        data: verdict as unknown as T,
        rawText: JSON.stringify(verdict),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const accepted = await recheckServedCase({
      caseData: unverifiedAi,
      llmCaller: acceptCaller,
    });
    expect(accepted.status).toBe('rechecked');
    expect(accepted.verificationSource).toBe('cache_recheck');
    expect(accepted.verifiedByAi).toBe(true);
    expect(accepted.caseData.id).toEqual(unverifiedAi.id);
    expect(accepted.caseData.solution).toEqual(unverifiedAi.solution);
    expect(accepted.caseData.suspects).toEqual(unverifiedAi.suspects);
    expect(accepted.caseData.clues).toEqual(unverifiedAi.clues);

    const rejectCaller: LlmCaller = async <T>() => {
      const wrongSuspect = fb.suspects.find((s) => s.id !== fb.solution.culpritId);
      const verdict = {
        culpritId: wrongSuspect?.id ?? 'unknown',
        logicalHoles: ['culprit mismatch'],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'rejected',
      };
      return {
        data: verdict as unknown as T,
        rawText: JSON.stringify(verdict),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const rejected = await recheckServedCase({
      caseData: unverifiedAi,
      llmCaller: rejectCaller,
    });
    expect(rejected.status).toBe('rejected');
    expect(rejected.verificationSource).toBe('cache_recheck_rejected');
    expect(rejected.verifiedByAi).toBe(false);
    expect(rejected.caseData.generationMeta.verifiedByAi).toBe(false);
  });

  it('POST /api/cases/generate with recheckServedCase enforces host auth, verifies active unverified AI case, updates room meta, and blocks repeats', async () => {
    const code = 'RCHAAA';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);
    const { roomToken: hostTok } = (await cr.json()) as { roomToken: string };

    const jg = await roomsPost(
      makeRoomsReq({
        action: 'join',
        code,
        player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    expect(jg.status).toBe(200);
    const { roomToken: guestTok } = (await jg.json()) as { roomToken: string };

    // 1) No active case yet -> 409 no_case
    const noCaseRes = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, hostTok),
    );
    expect(noCaseRes.status).toBe(409);
    const noCaseJson = (await noCaseRes.json()) as {
      ok: boolean;
      code: string;
      reason: string;
    };
    expect(noCaseJson.ok).toBe(false);
    expect(noCaseJson.code).toBe('recheck_not_applicable');
    expect(noCaseJson.reason).toBe('no_case');

    // Seed room with an unverified AI active case + valid seal
    const fb = buildFallbackCase({
      seed: 'ROUTE-RECHECK-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-ROUTE-1',
        generationMeta: { ...fb.generationMeta, mode: 'ai_gemini' },
      },
      { verifierRan: false, verificationMs: 0 },
    );
    const publicCase = sanitizeCaseForClient(unverifiedAi);
    const caseSeal = sealCaseForServer(unverifiedAi, code);
    const stored = await getStoredRoom(code, Date.now());
    expect(stored).not.toBeNull();
    const now = Date.now();
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          activeCase: publicCase,
          caseSeal,
        },
        lastTouched: now,
      },
      now,
    );

    vi.spyOn(llmProvider, 'getAvailableProviders').mockReturnValue(['gemini']);
    const callSpy = vi
      .spyOn(llmProvider, 'callLlmJson')
      .mockImplementation(async () => ({
        data: {
          culpritId: fb.solution.culpritId,
          logicalHoles: [],
          invalidContradictionIds: [],
          equallyImplicatedInnocentIds: [],
          conclusion: 'verified',
        },
        rawText: '{}',
        provider: 'gemini',
        model: 'gemini-test',
      }));

    // 2) Guest token -> 403 config
    const guestRes = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, guestTok),
    );
    expect(guestRes.status).toBe(403);
    const guestJson = (await guestRes.json()) as { code: string };
    expect(guestJson.code).toBe('config');
    expect(callSpy).toHaveBeenCalledTimes(0);

    // 3) Host token -> 200 rechecked + no caseData/caseSeal leaked
    const hostRes = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, hostTok),
    );
    expect(hostRes.status).toBe(200);
    const hostJson = (await hostRes.json()) as Record<string, unknown>;
    expect(hostJson.ok).toBe(true);
    expect('caseData' in hostJson).toBe(false);
    expect('caseSeal' in hostJson).toBe(false);
    expect(hostJson.recheck).toMatchObject({
      caseId: unverifiedAi.id,
      status: 'rechecked',
      verificationSource: 'cache_recheck',
      verifiedByAi: true,
    });
    expect(callSpy).toHaveBeenCalledTimes(1);

    // 4) GET /api/rooms reflects updated caseGen meta
    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': hostTok },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      room: {
        activeCase?: {
          generationMeta: {
            verifiedByAi?: boolean;
            caseGen?: {
              verificationSource?: string;
              recheckTrigger?: string;
              verifiedByAi?: boolean;
            };
          };
        };
      };
    };
    expect(getJson.room.activeCase?.generationMeta.verifiedByAi).toBe(true);
    expect(
      getJson.room.activeCase?.generationMeta.caseGen?.verificationSource,
    ).toBe('cache_recheck');
    expect(
      getJson.room.activeCase?.generationMeta.caseGen?.recheckTrigger,
    ).toBe('host');

    // 5) Verify id, suspects, clues, unsealed solution, and caseSeal are unchanged
    const afterStored = await getStoredRoom(code, Date.now());
    expect(afterStored?.room.caseSeal).toBe(caseSeal);
    expect(afterStored?.room.activeCase?.id).toEqual(publicCase.id);
    expect(afterStored?.room.activeCase?.suspects).toEqual(publicCase.suspects);
    expect(afterStored?.room.activeCase?.clues).toEqual(publicCase.clues);
    const unsealedAfter = unsealCaseForServer({
      caseSeal: afterStored?.room.caseSeal,
      roomCode: code,
      caseId: unverifiedAi.id,
    });
    expect(unsealedAfter?.solution).toEqual(unverifiedAi.solution);

    // 6) Repeat call #2 -> 409 already_verified and 0 extra verifier calls (consumes rate limit #2)
    const repeatRes = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, hostTok),
    );
    expect(repeatRes.status).toBe(409);
    const repeatJson = (await repeatRes.json()) as {
      ok: boolean;
      code: string;
      reason: string;
    };
    expect(repeatJson.ok).toBe(false);
    expect(repeatJson.code).toBe('recheck_not_applicable');
    expect(repeatJson.reason).toBe('already_verified');
    expect(callSpy).toHaveBeenCalledTimes(1);

    // 7) Repeat call #3 -> 409 already_verified (consumes rate limit #3)
    const repeat3 = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, hostTok),
    );
    expect(repeat3.status).toBe(409);

    // 8) 4th call in 10 minutes -> 429 rate_limited with retryAfterSeconds
    const fourthRes = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, hostTok),
    );
    expect(fourthRes.status).toBe(429);
    const fourthJson = (await fourthRes.json()) as {
      ok: boolean;
      code: string;
      retryAfterSeconds: number;
    };
    expect(fourthJson.ok).toBe(false);
    expect(fourthJson.code).toBe('rate_limited');
    expect(fourthJson.retryAfterSeconds).toBeGreaterThan(0);
    expect(callSpy).toHaveBeenCalledTimes(1);

    // 9) Fallback active case -> 409 reason='not_ai'
    const fbCase = sanitizeCaseForClient(fb);
    await setStoredRoom(
      code,
      {
        ...afterStored!,
        room: {
          ...afterStored!.room,
          activeCase: fbCase,
          caseSeal: sealCaseForServer(fb, code),
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );
    const notAiRes = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, hostTok),
    );
    expect(notAiRes.status).toBe(409);
    const notAiJson = (await notAiRes.json()) as {
      ok: boolean;
      code: string;
      reason: string;
    };
    expect(notAiJson.ok).toBe(false);
    expect(notAiJson.code).toBe('recheck_not_applicable');
    expect(notAiJson.reason).toBe('not_ai');
  });
});
