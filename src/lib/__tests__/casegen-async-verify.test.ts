import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import * as caseCache from '@/lib/cache/case-cache';
import {
  resolveAsyncVerificationUpdate,
  runServedCaseVerification,
  scheduleServedCaseVerification,
} from '@/lib/cases/case-async-verify';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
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
import type { CaseGenTelemetry } from '@/types/cases';

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('F9 Batch 2: deferred AI verification (pending)', () => {
  beforeEach(() => {
    caseCache.clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolveAsyncVerificationUpdate enforces caseId, pending guard, and outcome mapping', () => {
    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C2',
        currentSource: 'pending',
        outcome: 'accepted',
      }),
    ).toEqual({ apply: false });

    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C1',
        currentSource: 'cache_recheck',
        outcome: 'accepted',
      }),
    ).toEqual({ apply: false });

    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C1',
        currentSource: 'pending',
        outcome: 'accepted',
      }),
    ).toEqual({ apply: true, nextSource: 'generated', verifiedByAi: true });

    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C1',
        currentSource: 'pending',
        outcome: 'rejected',
      }),
    ).toEqual({
      apply: true,
      nextSource: 'verifier_rejected',
      verifiedByAi: false,
    });

    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C1',
        currentSource: 'pending',
        outcome: 'no_verifier',
      }),
    ).toEqual({
      apply: true,
      nextSource: 'verifier_unavailable',
      verifiedByAi: false,
    });

    expect(
      resolveAsyncVerificationUpdate({
        roomCaseId: 'C1',
        caseId: 'C1',
        currentSource: 'pending',
        outcome: 'deadline',
      }),
    ).toEqual({
      apply: true,
      nextSource: 'verifier_skipped_deadline',
      verifiedByAi: false,
    });
  });

  it('runServedCaseVerification updates room on acceptance, preserves payload/caseSeal, resets consecutiveStructuralCount, and guards against cache_recheck race', async () => {
    const code = 'ASYAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    await roomsPost(makeRoomsReq({ action: 'create', code, room: hostRoom }));

    const fb = buildFallbackCase({
      seed: 'ASYNC-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const aiCase = {
      ...fb,
      id: 'AI-ASYNC-1',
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
          requestId: 'req-async-1',
        },
      },
    };
    const pubBefore = sanitizeCaseForClient(aiCase);
    const sealBefore = sealCaseForServer(aiCase, code);

    const stored = await getStoredRoom(code, Date.now());
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...stored!.room,
          consecutiveStructuralCount: 4,
          activeCase: pubBefore,
          caseSeal: sealBefore,
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    const acceptCaller: LlmCaller = async <T>() => {
      const verdict = {
        culpritId: fb.solution.culpritId,
        logicalHoles: [],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'valid logic',
      };
      return {
        data: verdict as unknown as T,
        rawText: JSON.stringify(verdict),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const res = await runServedCaseVerification({
      roomCode: code,
      caseId: aiCase.id,
      llmCaller: acceptCaller,
    });
    expect(res).toEqual({
      applied: true,
      verificationSource: 'generated',
      verifiedByAi: true,
    });

    const after = await getStoredRoom(code, Date.now());
    expect(after?.room.consecutiveStructuralCount).toBe(0);
    expect(after?.room.caseSeal).toBe(sealBefore);
    expect(after?.room.activeCase?.id).toEqual(pubBefore.id);
    expect(after?.room.activeCase?.suspects).toEqual(pubBefore.suspects);
    expect(after?.room.activeCase?.clues).toEqual(pubBefore.clues);
    expect(after?.room.activeCase?.generationMeta.verifiedByAi).toBe(true);
    expect(
      after?.room.activeCase?.generationMeta.caseGen?.verificationSource,
    ).toBe('generated');

    // Race guard: if source is now cache_recheck, runServedCaseVerification must not overwrite
    await setStoredRoom(
      code,
      {
        ...after!,
        room: {
          ...after!.room,
          activeCase: {
            ...after!.room.activeCase!,
            generationMeta: {
              ...after!.room.activeCase!.generationMeta,
              caseGen: {
                ...after!.room.activeCase!.generationMeta.caseGen!,
                verificationSource: 'cache_recheck',
              },
            },
          },
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );
    const raced = await runServedCaseVerification({
      roomCode: code,
      caseId: aiCase.id,
      llmCaller: acceptCaller,
    });
    expect(raced).toEqual({ applied: false, reason: 'not_pending' });
  });

  it('scheduleServedCaseVerification never throws outside Next request scope', () => {
    expect(() =>
      scheduleServedCaseVerification({
        roomCode: 'NOHTTP',
        caseId: 'CASE-1',
        requestId: 'req-1',
      }),
    ).not.toThrow();
  });

  it('deferVerification=true returns pending without calling addToWarmPool or setSharedCachedCase', async () => {
    const fb = buildFallbackCase({
      seed: 'DEFER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    let llmCalls = 0;
    const llmCaller: LlmCaller = async <T>() => {
      llmCalls += 1;
      const genPayload = {
        settingLabel: fb.settingLabel,
        title: fb.title,
        victim: fb.victim,
        incidentSummary: fb.incidentSummary,
        trickName: fb.trickName,
        suspects: fb.suspects.map((s) => ({
          id: s.id,
          name: s.name,
          role: s.role,
          personality: s.personality,
          alibi: s.alibi,
          motive: s.motive,
          isCulprit: s.isCulprit,
          avatar: s.avatar,
        })),
        clues: fb.clues,
        contradictions: fb.contradictions,
        solution: fb.solution,
      };
      return {
        data: genPayload as unknown as T,
        rawText: JSON.stringify(genPayload),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const addPoolSpy = vi.spyOn(caseCache, 'addToWarmPool');
    const setCacheSpy = vi.spyOn(caseCache, 'setSharedCachedCase');
    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };

    const generated = await generateOrLoadCase({
      seed: 'DEFER-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
      samplingDue: true,
      deferVerification: true,
      skipClientQuota: true,
      llmCaller,
      telemetry,
    });

    expect(generated.generationMeta.verifiedByAi).toBe(false);
    expect(telemetry.verificationSource).toBe('pending');
    expect(telemetry.verifierRan).toBe(false);
    expect(telemetry.verificationMs).toBe(0);
    expect(addPoolSpy).not.toHaveBeenCalled();
    expect(setCacheSpy).not.toHaveBeenCalled();
    // Only generator called (attempt 1 or 2), verifier NOT called synchronously
    expect(llmCalls).toBeGreaterThanOrEqual(1);
    expect(llmCalls).toBeLessThanOrEqual(2);
  });
});
