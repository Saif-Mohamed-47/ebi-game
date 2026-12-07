import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import {
  resolveAsyncVerificationUpdate,
  runServedCaseVerification,
} from '@/lib/cases/case-async-verify';
import { applyVerificationMeta } from '@/lib/cases/case-budget';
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

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(body: unknown, token: string): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-ebi-room-token': token,
    },
    body: JSON.stringify(body),
  });
}

describe('F11 Batch 2: provider failure recorded as verifier_unavailable, not rejection', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolveAsyncVerificationUpdate maps provider_error to verifier_unavailable', () => {
    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C1',
        currentSource: 'pending',
        outcome: 'provider_error',
      }),
    ).toEqual({
      apply: true,
      nextSource: 'verifier_unavailable',
      verifiedByAi: false,
    });
  });

  it('runServedCaseVerification records verifier_unavailable with verifierRan=false on 429 and verifier_skipped_deadline on timeout', async () => {
    const code = 'VFNAAA';
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: {
        id: generatePlayerUuid(),
        name: 'سيف',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
    });
    await roomsPost(makeRoomsReq({ action: 'create', code, room: hostRoom }));

    const fb = buildFallbackCase({
      seed: 'VFN-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const aiCase = {
      ...fb,
      id: 'AI-VFN-1',
      generationMeta: {
        ...fb.generationMeta,
        mode: 'ai_gemini' as const,
        verifiedByAi: false,
        verifierConclusion: '',
        caseGen: {
          servedFrom: 'generated' as const,
          verificationSource: 'pending' as const,
          provenance: 'ai' as const,
          verifiedByAi: false,
          verifierRan: false,
          verifyMs: 0,
          crossRoomExcluded: 0,
          crossRoomGuard: 'ok' as const,
          samplingDue: true,
          caseSeq: 1,
          requestId: 'req-vfn-1',
        },
      },
    };
    const seal = sealCaseForServer(aiCase, code);
    const stored = await getStoredRoom(code, Date.now());
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          consecutiveStructuralCount: 3,
          activeCase: sanitizeCaseForClient(aiCase),
          caseSeal: seal,
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    const caller429: LlmCaller = async () => {
      throw new Error('Groq HTTP 429 (openai/gpt-oss-120b): rate limit');
    };
    const res429 = await runServedCaseVerification({
      roomCode: code,
      caseId: aiCase.id,
      llmCaller: caller429,
    });
    expect(res429).toEqual({
      applied: true,
      verificationSource: 'verifier_unavailable',
      verifiedByAi: false,
    });

    const after429 = await getStoredRoom(code, Date.now());
    expect(after429?.room.consecutiveStructuralCount).toBe(3);
    expect(
      after429?.room.activeCase?.generationMeta.caseGen?.verifierRan,
    ).toBe(false);
    expect(
      after429?.room.activeCase?.generationMeta.caseGen?.verificationSource,
    ).toBe('verifier_unavailable');
    const unsealed429 = unsealCaseForServer({
      caseSeal: after429?.room.caseSeal,
      roomCode: code,
      caseId: aiCase.id,
    });
    expect(unsealed429?.solution).toEqual(aiCase.solution);

    // Timeout case -> verifier_skipped_deadline
    await setStoredRoom(
      code,
      {
        ...after429!,
        room: {
          ...after429!.room,
          activeCase: sanitizeCaseForClient(aiCase),
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );
    const callerTimeout: LlmCaller = async () => {
      throw new Error('request timed out after 10000ms');
    };
    const resTimeout = await runServedCaseVerification({
      roomCode: code,
      caseId: aiCase.id,
      llmCaller: callerTimeout,
    });
    expect(resTimeout).toEqual({
      applied: true,
      verificationSource: 'verifier_skipped_deadline',
      verifiedByAi: false,
    });
  });

  it('recheckServedCase and route write verifier_unavailable + recheckTrigger=host on provider 429', async () => {
    const code = 'VFNBBB';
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
    const { roomToken } = (await cr.json()) as { roomToken: string };

    const fb = buildFallbackCase({
      seed: 'VFN-ROUTE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const pendingAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-VFN-ROUTE-1',
        generationMeta: {
          ...fb.generationMeta,
          mode: 'ai_gemini',
          caseGen: {
            servedFrom: 'generated',
            verificationSource: 'pending',
            provenance: 'ai',
            verifiedByAi: false,
            verifierRan: false,
            verifyMs: 0,
            crossRoomExcluded: 0,
            crossRoomGuard: 'ok',
            samplingDue: true,
            caseSeq: 1,
            requestId: 'req-vfn-2',
          },
        },
      },
      { verifierRan: false, verificationMs: 0 },
    );

    const directRes = await recheckServedCase({
      caseData: pendingAi,
      llmCaller: async () => {
        throw new Error('Groq HTTP 429');
      },
    });
    expect(directRes.verificationSource).toBe('verifier_unavailable');
    expect(directRes.verifiedByAi).toBe(false);
    expect(directRes.verifierRan).toBe(false);

    const stored = await getStoredRoom(code, Date.now());
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          activeCase: sanitizeCaseForClient(pendingAi),
          caseSeal: sealCaseForServer(pendingAi, code),
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    vi.spyOn(llmProvider, 'getAvailableProviders').mockReturnValue(['groq']);
    vi.spyOn(llmProvider, 'callLlmJson').mockRejectedValue(
      new Error('Groq HTTP 429 (openai/gpt-oss-120b): rate limit'),
    );

    const res = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, roomToken),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      recheck: { verificationSource: string; verifiedByAi: boolean };
    };
    expect(json.recheck.verificationSource).toBe('verifier_unavailable');
    expect(json.recheck.verifiedByAi).toBe(false);

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': roomToken },
      }),
    );
    const getJson = (await getRes.json()) as {
      room: {
        activeCase?: {
          generationMeta: {
            caseGen?: { verificationSource?: string; recheckTrigger?: string };
          };
        };
      };
    };
    expect(
      getJson.room.activeCase?.generationMeta.caseGen?.verificationSource,
    ).toBe('verifier_unavailable');
    expect(
      getJson.room.activeCase?.generationMeta.caseGen?.recheckTrigger,
    ).toBe('host');
  });
});
