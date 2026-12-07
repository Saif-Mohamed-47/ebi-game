import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { addToWarmPool, clearCaseCache } from '@/lib/cache/case-cache';
import { runServedCaseVerification } from '@/lib/cases/case-async-verify';
import { applyVerificationMeta, ROOM_AI_MAX_PER_WINDOW } from '@/lib/cases/case-budget';
import * as llmProvider from '@/lib/llm/provider';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { PublicCaseGenerationMeta } from '@/types/cases';

const ALLOWED_GEN_META_KEYS = new Set([
  'mode',
  'verifiedByAi',
  'verifierConclusion',
  'attempts',
  'cached',
  'fallbackReason',
  'failureReason',
  'caseGen',
  'generatedAt',
]);

const ALLOWED_CASEGEN_KEYS = new Set([
  'servedFrom',
  'verificationSource',
  'verifiedByAi',
  'verifierRan',
  'verifyMs',
  'crossRoomExcluded',
  'crossRoomGuard',
  'samplingDue',
  'caseSeq',
  'requestId',
  'recheckTrigger',
  'capacityReason',
  'provenance',
]);

function assertMetaInvariants(meta: PublicCaseGenerationMeta) {
  for (const k of Object.keys(meta)) {
    expect(ALLOWED_GEN_META_KEYS.has(k), `unexpected generationMeta key: ${k}`).toBe(true);
  }
  const cg = meta.caseGen;
  expect(cg).toBeDefined();
  for (const k of Object.keys(cg!)) {
    expect(ALLOWED_CASEGEN_KEYS.has(k), `unexpected caseGen key: ${k}`).toBe(true);
  }

  if (cg!.verificationSource === 'generated') {
    expect(cg!.verifiedByAi).toBe(true);
    expect(meta.verifiedByAi).toBe(true);
  }
  if (cg!.verificationSource === 'pending') {
    expect(cg!.verifiedByAi).toBe(false);
    expect(meta.verifiedByAi).toBe(false);
    expect(cg!.provenance).toBe('ai');
    expect(meta.mode).toBe('ai');
  }
  if (cg!.capacityReason) {
    expect(cg!.verificationSource).not.toBe('quota_fallback');
    if (cg!.capacityReason === 'room_budget_exhausted') {
      expect(cg!.verificationSource).not.toBe('ip_window_exhausted');
    }
    if (cg!.capacityReason === 'ip_window_exhausted') {
      expect(cg!.verificationSource).not.toBe('room_budget_exhausted');
    }
  }

  const serialized = JSON.stringify(meta);
  expect(serialized).not.toContain('quota_fallback');
  expect(serialized).not.toContain('client_window_exhausted');
  expect(serialized).not.toMatch(/gemini|groq|openai|anthropic/i);
}

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(
  body: unknown,
  token: string,
  ip = '198.51.100.120',
): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
      'x-ebi-room-token': token,
    },
    body: JSON.stringify(body),
  });
}

function mockAiLlm(verifierAccepts: boolean) {
  vi.spyOn(llmProvider, 'getAvailableProviders').mockReturnValue(['gemini']);
  vi.spyOn(llmProvider, 'callLlmJson').mockImplementation(async (opts) => {
    const fb = buildFallbackCase({
      seed: 'INV-MOCK',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const isVerifier =
      opts.userPrompt.includes('المشتبه فيهم') &&
      opts.userPrompt.includes('الأدلة');
    if (isVerifier) {
      const wrongSuspect = fb.suspects.find(
        (s) => s.id !== fb.solution.culpritId,
      );
      return {
        data: {
          culpritId: verifierAccepts ? fb.solution.culpritId : wrongSuspect!.id,
          logicalHoles: verifierAccepts ? [] : ['hole'],
          invalidContradictionIds: [],
          equallyImplicatedInnocentIds: [],
          conclusion: verifierAccepts ? 'ok' : 'rejected',
        } as never,
        rawText: '{}',
        provider: 'gemini',
        model: 'gemini-test',
      };
    }
    return {
      data: {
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
      } as never,
      rawText: '{}',
      provider: 'gemini',
      model: 'gemini-test',
    };
  });
}

describe('F9 Batch 5: casegen invariants across all provenance/verification/capacity scenarios', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('guards all invariants across prefetch, pending, async accepted/rejected, not_due, warm_pool, room_budget, ip_window, and fallback', async () => {
    mockAiLlm(true);
    const code = 'INVAAA';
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

    // 1) prefetch: synchronous generated
    const preRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'INV-PRE-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
          prefetch: true,
        },
        roomToken,
      ),
    );
    const preJson = (await preRes.json()) as {
      caseData: { generationMeta: PublicCaseGenerationMeta };
    };
    expect(preJson.caseData.generationMeta.caseGen?.verificationSource).toBe(
      'generated',
    );
    assertMetaInvariants(preJson.caseData.generationMeta);

    // 2) normal generation #1 (caseSeq=1 -> samplingDue=true -> pending)
    const gen1Res = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'INV-GEN-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        },
        roomToken,
      ),
    );
    const gen1Json = (await gen1Res.json()) as {
      caseData: { id: string; generationMeta: PublicCaseGenerationMeta };
    };
    expect(gen1Json.caseData.generationMeta.caseGen?.verificationSource).toBe(
      'pending',
    );
    assertMetaInvariants(gen1Json.caseData.generationMeta);

    // 3) async verification accepted -> generated + verifiedByAi=true
    const asyncAcc = await runServedCaseVerification({
      roomCode: code,
      caseId: gen1Json.caseData.id,
    });
    expect(asyncAcc).toEqual({
      applied: true,
      verificationSource: 'generated',
      verifiedByAi: true,
    });
    const storedAfterAcc = await getStoredRoom(code, Date.now());
    assertMetaInvariants(storedAfterAcc!.room.activeCase!.generationMeta);

    // 4) normal generation #2 (caseSeq=2 -> not_due)
    const gen2Res = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'INV-GEN-2',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        },
        roomToken,
      ),
    );
    const gen2Json = (await gen2Res.json()) as {
      caseData: { generationMeta: PublicCaseGenerationMeta };
    };
    expect(gen2Json.caseData.generationMeta.caseGen?.verificationSource).toBe(
      'not_due',
    );
    assertMetaInvariants(gen2Json.caseData.generationMeta);

    // 5) pending -> async verification rejected -> verifier_rejected
    vi.restoreAllMocks();
    mockAiLlm(false);
    const codeRej = 'INVREJ';
    const roomRej = createInitialRoomState({
      code: codeRej,
      mode: 'online',
      hostPlayer: {
        id: generatePlayerUuid(),
        name: 'سيف',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
    });
    const crRej = await roomsPost(
      makeRoomsReq({ action: 'create', code: codeRej, room: roomRej }),
    );
    const { roomToken: tokRej } = (await crRej.json()) as { roomToken: string };
    const genRejRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: codeRej,
          seed: 'INV-REJ-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        },
        tokRej,
      ),
    );
    const genRejJson = (await genRejRes.json()) as {
      caseData: { id: string; generationMeta: PublicCaseGenerationMeta };
    };
    expect(genRejJson.caseData.generationMeta.caseGen?.verificationSource).toBe(
      'pending',
    );
    const asyncRej = await runServedCaseVerification({
      roomCode: codeRej,
      caseId: genRejJson.caseData.id,
    });
    expect(asyncRej).toEqual({
      applied: true,
      verificationSource: 'verifier_rejected',
      verifiedByAi: false,
    });
    const storedAfterRej = await getStoredRoom(codeRej, Date.now());
    assertMetaInvariants(storedAfterRej!.room.activeCase!.generationMeta);

    // 6) room_budget_exhausted with warm pool AI case
    const now = Date.now();
    const sRej = await getStoredRoom(codeRej, now);
    await setStoredRoom(
      codeRej,
      {
        ...sRej!,
        room: {
          ...sRej!.room,
          caseGenWindow: { count: ROOM_AI_MAX_PER_WINDOW, startedAt: now },
        },
        lastTouched: now,
      },
      now,
    );
    const warmFb = buildFallbackCase({
      seed: 'INV-WARM',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    addToWarmPool(
      applyVerificationMeta(
        {
          ...warmFb,
          id: 'AI-INV-WARM',
          generationMeta: { ...warmFb.generationMeta, mode: 'ai_gemini' },
        },
        { verifierRan: false, verificationMs: 0 },
      ),
    );
    const warmCapRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: codeRej,
          seed: 'INV-CAP-WARM',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        },
        tokRej,
      ),
    );
    const warmCapJson = (await warmCapRes.json()) as {
      caseData: { generationMeta: PublicCaseGenerationMeta };
    };
    expect(warmCapJson.caseData.generationMeta.mode).toBe('ai');
    expect(warmCapJson.caseData.generationMeta.caseGen?.capacityReason).toBe(
      'room_budget_exhausted',
    );
    assertMetaInvariants(warmCapJson.caseData.generationMeta);

    // 7) forceFallback: true -> fallback
    const fbRes = await generatePost(
      makeGenerateReq(
        {
          roomCode: codeRej,
          seed: 'INV-FB',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
          forceFallback: true,
        },
        tokRej,
      ),
    );
    const fbJson = (await fbRes.json()) as {
      caseData: { generationMeta: PublicCaseGenerationMeta };
    };
    expect(fbJson.caseData.generationMeta.mode).toBe('fallback');
    assertMetaInvariants(fbJson.caseData.generationMeta);
  });
});
