import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import { runServedCaseVerification } from '@/lib/cases/case-async-verify';
import { applyVerificationMeta } from '@/lib/cases/case-budget';
import { toPublicGenerationMeta } from '@/lib/cases/case-public';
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

describe('F11 Batch 3: persist and expose recheckTrigger on every recheck outcome', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('successful recheck exposes recheckTrigger=host in response, GET /api/rooms, and preserves it against runServedCaseVerification', async () => {
    const code = 'TRGAAA';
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
      seed: 'TRG-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const pendingAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-TRG-1',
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
            requestId: 'req-trg-1',
          },
        },
      },
      { verifierRan: false, verificationMs: 0 },
    );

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

    vi.spyOn(llmProvider, 'getAvailableProviders').mockReturnValue(['gemini']);
    vi.spyOn(llmProvider, 'callLlmJson').mockResolvedValue({
      data: {
        culpritId: fb.solution.culpritId,
        logicalHoles: [],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'ok',
      },
      provider: 'gemini',
      model: 'gemini-test',
    });

    const res = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, roomToken),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      recheck: { verificationSource: string; recheckTrigger?: string };
    };
    expect(json.recheck.verificationSource).toBe('cache_recheck');
    expect(json.recheck.recheckTrigger).toBe('host');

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
      getJson.room.activeCase?.generationMeta.caseGen?.recheckTrigger,
    ).toBe('host');

    // Async verification arriving afterwards must not wipe recheckTrigger
    const asyncRes = await runServedCaseVerification({
      roomCode: code,
      caseId: pendingAi.id,
    });
    expect(asyncRes).toEqual({ applied: false, reason: 'not_pending' });
    const afterAsync = await getStoredRoom(code, Date.now());
    expect(
      afterAsync?.room.activeCase?.generationMeta.caseGen?.recheckTrigger,
    ).toBe('host');
  });

  it('failed recheck (429) exposes recheckTrigger=host and verificationSource=verifier_unavailable', async () => {
    const code = 'TRGBBB';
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
      seed: 'TRG-2',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-TRG-2',
        generationMeta: { ...fb.generationMeta, mode: 'ai_gemini' },
      },
      { verifierRan: false, verificationMs: 0 },
    );
    const stored = await getStoredRoom(code, Date.now());
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          activeCase: sanitizeCaseForClient(unverifiedAi),
          caseSeal: sealCaseForServer(unverifiedAi, code),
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
      recheck: { verificationSource: string; recheckTrigger?: string };
    };
    expect(json.recheck.verificationSource).toBe('verifier_unavailable');
    expect(json.recheck.recheckTrigger).toBe('host');
  });

  it('toPublicGenerationMeta preserves recheckTrigger without adding extra keys', () => {
    const fb = buildFallbackCase({
      seed: 'TRG-PUB',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const pub = toPublicGenerationMeta({
      ...fb.generationMeta,
      mode: 'ai_gemini',
      caseGen: {
        servedFrom: 'generated',
        verificationSource: 'cache_recheck',
        recheckTrigger: 'host',
        verifiedByAi: true,
        verifierRan: true,
        verifyMs: 250,
        crossRoomExcluded: 0,
        crossRoomGuard: 'ok',
        samplingDue: true,
        caseSeq: 1,
        requestId: 'req-trg-pub',
      },
    });
    expect(pub.caseGen?.recheckTrigger).toBe('host');
    expect(Object.keys(pub).sort()).toEqual(
      ['attempts', 'cached', 'caseGen', 'generatedAt', 'mode', 'verifiedByAi', 'verifierConclusion'].sort(),
    );
  });
});
