import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generateRoute } from '@/app/api/cases/generate/route';
import { clearCaseCache, clearWarmPool } from '@/lib/cache/case-cache';
import * as caseEngine from '@/lib/cases/case-engine';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { EBI_VERIFIER_SYSTEM_PROMPT } from '@/lib/cases/case-prompts';
import type { LlmJsonCallOptions } from '@/lib/llm/provider';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  issueRoomSessionToken,
  resetServerVaultForTests,
} from '@/lib/security/server-vault';
import type { CaseGenTelemetry, CaseServerMeta } from '@/types/cases';
import {
  makeAcceptingVerdict,
  makeRejectingVerdict,
  makeValidPayload,
} from './fixtures/casegen-payload';

function makeTelemetry(): CaseGenTelemetry {
  return { cacheMs: 0, generationMs: 0, verificationMs: 0, deadlineMs: 0 };
}

function makeCaller(verdict: Record<string, unknown>): LlmCaller {
  return async <T,>(opts: LlmJsonCallOptions) => {
    if (opts.systemPrompt === EBI_VERIFIER_SYSTEM_PROMPT) {
      return { provider: 'gemini', model: 'gemini-test', data: verdict as unknown as T };
    }
    return {
      provider: 'gemini',
      model: 'gemini-test',
      data: makeValidPayload() as unknown as T,
    };
  };
}

describe('casegen timing & servedFrom telemetry', () => {
  beforeEach(() => {
    clearCaseCache();
    clearWarmPool();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports servedFrom='generated' when generation + verification succeed", async () => {
    const telemetry = makeTelemetry();
    const res = await generateOrLoadCase({
      seed: 'TIMING-GEN',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      llmCaller: makeCaller(makeAcceptingVerdict()),
      telemetry,
    });
    expect(res.generationMeta.verifiedByAi).toBe(true);
    expect(telemetry.servedFrom).toBe('generated');
    expect(telemetry.deadlineMs).toBeGreaterThan(0);
  });

  it("reports servedFrom='cache' on a second identical request", async () => {
    const caller = makeCaller(makeAcceptingVerdict());
    await generateOrLoadCase({
      seed: 'TIMING-CACHE',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      llmCaller: caller,
    });
    const telemetry = makeTelemetry();
    await generateOrLoadCase({
      seed: 'TIMING-CACHE',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      llmCaller: caller,
      telemetry,
    });
    expect(telemetry.servedFrom).toBe('cache');
    expect(telemetry.generationMs).toBe(0);
    expect(telemetry.verificationMs).toBe(0);
  });

  it("reports servedFrom='unverified_ai' when the verifier rejects every attempt", async () => {
    const telemetry = makeTelemetry();
    const res = await generateOrLoadCase({
      seed: 'TIMING-UNVERIFIED',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      bypassCache: true,
      llmCaller: makeCaller(makeRejectingVerdict('s2')),
      telemetry,
    });
    expect(res.generationMeta.verifiedByAi).toBe(false);
    expect(telemetry.servedFrom).toBe('unverified_ai');
  });

  it('route returns serverMeta with servedFrom, requestId, serverTimings, deadlineMs (totalMs >= generationMs)', async () => {
    const hostToken = issueRoomSessionToken({
      roomCode: 'TIMEAA',
      playerId: 'host-1',
      isHost: true,
    });
    const realGenerate = caseEngine.generateOrLoadCase;
    vi.spyOn(caseEngine, 'generateOrLoadCase').mockImplementation((params) =>
      realGenerate({ ...params, llmCaller: makeCaller(makeAcceptingVerdict()) }),
    );

    const res = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '198.51.100.91',
          'x-ebi-room-token': hostToken,
        },
        body: JSON.stringify({
          roomCode: 'TIMEAA',
          seed: 'TIMING-ROUTE',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      serverMeta?: CaseServerMeta;
      caseData?: { generationMeta?: Record<string, unknown> };
    };
    expect(json.ok).toBe(true);
    const meta = json.serverMeta!;
    expect(meta.servedFrom).toBe('generated');
    expect(meta.requestId).toBeTruthy();
    expect(meta.deadlineMs).toBeGreaterThan(0);
    expect(meta.serverTimings.totalMs).toBeGreaterThanOrEqual(
      meta.serverTimings.generationMs,
    );
    for (const key of ['queueMs', 'cacheMs', 'generationMs', 'verificationMs', 'totalMs'] as const) {
      expect(typeof meta.serverTimings[key]).toBe('number');
    }
    // No token or secrets in the measurement payload
    expect(JSON.stringify(meta)).not.toContain(hostToken);
  });
});
