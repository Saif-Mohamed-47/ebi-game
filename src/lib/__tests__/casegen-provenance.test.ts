import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import {
  addToWarmPool,
  clearCaseCache,
} from '@/lib/cache/case-cache';
import { applyVerificationMeta } from '@/lib/cases/case-budget';
import { generateOrLoadCase, type LlmCaller } from '@/lib/cases/case-engine';
import { toPublicGenerationMeta } from '@/lib/cases/case-public';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import {
  clearMemoryRoomStoreForTests,
  getStoredRoom,
  setStoredRoom,
} from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { CaseGenTelemetry } from '@/types/cases';

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.31',
    },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(body: unknown, token: string): NextRequest {
  return new NextRequest('http://localhost/api/cases/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.31',
      'x-ebi-room-token': token,
    },
    body: JSON.stringify(body),
  });
}

const PUBLIC_GEN_META_ALLOWLIST = new Set([
  'mode',
  'verifiedByAi',
  'verifierConclusion',
  'attempts',
  'cached',
  'caseGen',
  'generatedAt',
  'fallbackReason',
  'failureReason',
]);

describe('F8 Batch 1: split case provenance, verification and capacity', () => {
  const prevDisableAutoFb = process.env.EBI_DISABLE_AUTO_FALLBACK;

  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
    delete process.env.EBI_DISABLE_AUTO_FALLBACK;
  });

  afterEach(() => {
    if (prevDisableAutoFb !== undefined) {
      process.env.EBI_DISABLE_AUTO_FALLBACK = prevDisableAutoFb;
    } else {
      delete process.env.EBI_DISABLE_AUTO_FALLBACK;
    }
  });

  it('room budget exhausted + warm pool unverified AI case -> mode=ai, capacityReason=room_budget_exhausted, verificationSource!=quota_fallback', async () => {
    const code = 'PRVAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
    );
    expect(cr.status).toBe(200);
    const { roomToken } = (await cr.json()) as { roomToken: string };

    // Exhaust room AI budget (6 requests in current window)
    const now = Date.now();
    const stored = await getStoredRoom(code, now);
    expect(stored).not.toBeNull();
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

    // Seed warm pool with an unverified AI case
    const fb = buildFallbackCase({
      seed: 'WARM-AI-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const warmAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-WARM-PROVENANCE-1',
        generationMeta: {
          ...fb.generationMeta,
          mode: 'ai_gemini',
        },
      },
      { verifierRan: false, verificationMs: 0 },
    );
    addToWarmPool(warmAi);

    const res = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'PRV-SEED-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
        },
        roomToken,
      ),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      caseData: {
        generationMeta: {
          mode: string;
          verifiedByAi: boolean;
          caseGen?: {
            capacityReason?: string;
            verificationSource?: string;
            provenance?: string;
          };
        };
      };
    };
    expect(json.ok).toBe(true);
    expect(json.caseData.generationMeta.mode).toBe('ai');
    expect(json.caseData.generationMeta.verifiedByAi).toBe(false);
    expect(json.caseData.generationMeta.caseGen?.capacityReason).toBe(
      'room_budget_exhausted',
    );
    expect(json.caseData.generationMeta.caseGen?.provenance).toBe('ai');
    expect(
      json.caseData.generationMeta.caseGen?.verificationSource,
    ).not.toBe('quota_fallback');
    expect(JSON.stringify(json)).not.toContain('quota_fallback');
  });

  it('room budget exhausted + empty warm pool -> fallback case with mode=fallback, provenance=fallback, verifiedByAi=false', async () => {
    const code = 'PRVBBB';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      makeRoomsReq({ action: 'create', code, room: hostRoom }),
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

    const res = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'PRV-SEED-2',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
        },
        roomToken,
      ),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      caseData: {
        generationMeta: {
          mode: string;
          verifiedByAi: boolean;
          caseGen?: {
            capacityReason?: string;
            verificationSource?: string;
            provenance?: string;
          };
        };
      };
    };
    expect(json.caseData.generationMeta.mode).toBe('fallback');
    expect(json.caseData.generationMeta.verifiedByAi).toBe(false);
    expect(json.caseData.generationMeta.caseGen?.provenance).toBe('fallback');
    expect(json.caseData.generationMeta.caseGen?.capacityReason).toBe(
      'room_budget_exhausted',
    );
    expect(['not_due', 'verifier_unavailable']).toContain(
      json.caseData.generationMeta.caseGen?.verificationSource,
    );
    expect(JSON.stringify(json)).not.toContain('quota_fallback');
  });

  it('verifier rejection keeps mode=ai and emits verificationSource=verifier_rejected with verifiedByAi=false', async () => {
    const fb = buildFallbackCase({
      seed: 'PRV-REJECT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const wrongSuspect = fb.suspects.find((s) => s.id !== fb.solution.culpritId);

    const llmCaller: LlmCaller = async <T>(opts: Parameters<LlmCaller>[0]) => {
      // Distinguish generator vs verifier via systemPrompt / userPrompt
      const isVerifier = opts.userPrompt.includes('المشتبه فيهم') && opts.userPrompt.includes('الأدلة');
      if (!isVerifier) {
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
      }
      const rejectVerdict = {
        culpritId: wrongSuspect?.id ?? 's2',
        logicalHoles: ['التناقض غير كافٍ'],
        invalidContradictionIds: [],
        equallyImplicatedInnocentIds: [],
        conclusion: 'rejected',
      };
      return {
        data: rejectVerdict as unknown as T,
        rawText: JSON.stringify(rejectVerdict),
        provider: 'gemini' as const,
        model: 'gemini-test',
      };
    };

    const telemetry: CaseGenTelemetry = {
      cacheMs: 0,
      generationMs: 0,
      verificationMs: 0,
      deadlineMs: 0,
    };

    const result = await generateOrLoadCase({
      seed: 'PRV-REJECT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
      bypassCache: true,
      samplingDue: true,
      llmCaller,
      telemetry,
    });

    const pub = toPublicGenerationMeta(result.generationMeta);
    expect(pub.mode).toBe('ai');
    expect(pub.verifiedByAi).toBe(false);
    expect(telemetry.servedFrom).toBe('unverified_ai');
    expect(telemetry.provenance).toBe('ai');
    expect(telemetry.verificationSource).toBe('verifier_rejected');
    for (const k of Object.keys(pub)) {
      expect(PUBLIC_GEN_META_ALLOWLIST.has(k)).toBe(true);
    }
  });
});
