import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import { applyVerificationMeta } from '@/lib/cases/case-budget';
import {
  classifyVerifierFailure,
  recheckServedCase,
  type LlmCaller,
} from '@/lib/cases/case-engine';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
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

const LEAK_REGEX = /(groq|gemini|openrouter|HTTP \d{3}|429|gpt-oss)/i;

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

describe('F11 Batch 1: allow-listed recheck reason codes instead of raw provider errors', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('classifyVerifierFailure maps 429, 503, timeout, generic error, and LlmModelUnavailableError cleanly', () => {
    expect(
      classifyVerifierFailure(
        new Error('Groq HTTP 429 (openai/gpt-oss-120b): rate limit'),
      ),
    ).toBe('rate_limited');
    expect(
      classifyVerifierFailure(
        new Error('Gemini HTTP 503 (gemini-3-flash-preview): unavailable'),
      ),
    ).toBe('provider_unavailable');
    expect(
      classifyVerifierFailure(new Error('request timed out after 10000ms')),
    ).toBe('unavailable');
    expect(classifyVerifierFailure(new Error('boom'))).toBe('unavailable');
    const modelErr = new Error('LlmModelUnavailableError: gemini x');
    expect(classifyVerifierFailure(modelErr)).toBe('provider_unavailable');
  });

  it('recheckServedCase strips raw provider error text and returns reasonCode=rate_limited', async () => {
    const fb = buildFallbackCase({
      seed: 'ALW-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-ALW-1',
        generationMeta: { ...fb.generationMeta, mode: 'ai_gemini' },
      },
      { verifierRan: false, verificationMs: 0 },
    );

    const throwingCaller: LlmCaller = async () => {
      throw new Error(
        'Groq HTTP 429 (openai/gpt-oss-120b): {"error":"rate limit"}',
      );
    };

    const res = await recheckServedCase({
      caseData: unverifiedAi,
      llmCaller: throwingCaller,
    });

    expect(res.status).toBe('rejected');
    expect(res.reasonCode).toBe('rate_limited');
    expect('reason' in res).toBe(false);
    // Serialize without the internal caseData.generationMeta.mode ('ai_gemini')
    const { caseData: _ignored, ...summary } = res;
    void _ignored;
    expect(JSON.stringify(summary)).not.toMatch(LEAK_REGEX);
  });

  it('POST /api/cases/generate with recheckServedCase=true returns allow-listed reasonCode + fixed USER_MESSAGES without raw provider leak', async () => {
    const code = 'ALWAAA';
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
      seed: 'ALW-ROUTE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const unverifiedAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-ALW-ROUTE-1',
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
      new Error('Groq HTTP 429 (openai/gpt-oss-120b): {"error":"rate limit"}'),
    );

    const res = await generatePost(
      makeGenerateReq({ roomCode: code, recheckServedCase: true }, roomToken),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      recheck: {
        reasonCode?: string;
        message?: string;
        reason?: string;
      };
    };
    expect(json.ok).toBe(true);
    expect(json.recheck.reasonCode).toBe('rate_limited');
    expect(json.recheck.message).toBe(USER_MESSAGES.rate_limited);
    expect('reason' in json.recheck).toBe(false);
    expect(JSON.stringify(json)).not.toMatch(LEAK_REGEX);
  });
});
