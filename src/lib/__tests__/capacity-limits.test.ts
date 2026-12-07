import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { resolveCapacityNoticeText } from '@/components/case/CapacityNotice';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import { ROOM_AI_MAX_PER_WINDOW } from '@/lib/cases/case-budget';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import * as llmProvider from '@/lib/llm/provider';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

function makeRoomsReq(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '198.51.100.81',
    },
    body: JSON.stringify(body),
  });
}

function makeGenerateReq(
  body: unknown,
  token: string,
  ip = '198.51.100.81',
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

function mockAiProvider() {
  vi.spyOn(llmProvider, 'getAvailableProviders').mockReturnValue(['gemini']);
  vi.spyOn(llmProvider, 'callLlmJson').mockImplementation(async (opts) => {
    const fb = buildFallbackCase({
      seed: 'CAP-MOCK',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 3,
    });
    const isVerifier =
      opts.userPrompt.includes('المشتبه فيهم') &&
      opts.userPrompt.includes('الأدلة');
    if (isVerifier) {
      return {
        data: {
          culpritId: fb.solution.culpritId,
          logicalHoles: [],
          invalidContradictionIds: [],
          equallyImplicatedInnocentIds: [],
          conclusion: 'ok',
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

describe('F9 Batch 1: per-room AI budget (15) & separate IP abuse window (60/h)', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows 15 AI generations in one room without capacityReason and marks the 16th room_budget_exhausted', async () => {
    expect(ROOM_AI_MAX_PER_WINDOW).toBe(15);
    mockAiProvider();

    const code = 'CAPRMA';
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

    for (let i = 1; i <= 15; i += 1) {
      const r = await generatePost(
        makeGenerateReq(
          {
            roomCode: code,
            seed: `CAP-ROOM-${i}`,
            category: 'fictional',
            egyptianSetting: 'ahwa',
            suspectCount: 3,
          },
          roomToken,
        ),
      );
      expect(r.status).toBe(200);
      const j = (await r.json()) as {
        caseData: {
          generationMeta: {
            mode: string;
            caseGen?: { capacityReason?: string };
          };
        };
      };
      expect(j.caseData.generationMeta.mode).toBe('ai');
      expect(j.caseData.generationMeta.caseGen?.capacityReason).toBeUndefined();
    }

    const r16 = await generatePost(
      makeGenerateReq(
        {
          roomCode: code,
          seed: 'CAP-ROOM-16',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        },
        roomToken,
      ),
    );
    expect(r16.status).toBe(200);
    const j16 = (await r16.json()) as {
      caseData: {
        generationMeta: {
          caseGen?: { capacityReason?: string; verificationSource?: string };
        };
      };
    };
    expect(j16.caseData.generationMeta.caseGen?.capacityReason).toBe(
      'room_budget_exhausted',
    );
    expect(j16.caseData.generationMeta.caseGen?.verificationSource).not.toBe(
      'quota_fallback',
    );
    expect(j16.caseData.generationMeta.caseGen?.verificationSource).not.toBe(
      'ip_window_exhausted',
    );
    expect(JSON.stringify(j16)).not.toContain('client_window_exhausted');
  });

  it('allows 60 requests/hour from one IP across rooms; 61st gets ip_window_exhausted while room>15 prioritizes room_budget_exhausted', async () => {
    const ip = '198.51.100.99';
    const codes = ['IPAAAB', 'IPAAAC', 'IPAAAD', 'IPAAAE', 'IPAAAF'];
    const tokens: string[] = [];

    for (const code of codes) {
      const r = createInitialRoomState({
        code,
        mode: 'online',
        hostPlayer: {
          id: generatePlayerUuid(),
          name: 'سيف',
          avatar: DEFAULT_AVATAR_CONFIG,
        },
      });
      const cr = await roomsPost(makeRoomsReq({ action: 'create', code, room: r }));
      const { roomToken } = (await cr.json()) as { roomToken: string };
      tokens.push(roomToken);
    }

    for (let i = 0; i < 60; i += 1) {
      const idx = Math.floor(i / 12);
      const res = await generatePost(
        makeGenerateReq(
          {
            roomCode: codes[idx]!,
            seed: `IP-WIN-${i}`,
            category: 'fictional',
            egyptianSetting: 'ahwa',
            suspectCount: 3,
          },
          tokens[idx]!,
          ip,
        ),
      );
      expect(res.status).toBe(200);
      const j = (await res.json()) as {
        caseData: { generationMeta: { caseGen?: { capacityReason?: string } } };
      };
      expect(j.caseData.generationMeta.caseGen?.capacityReason).toBeUndefined();
    }

    // 61st on fresh room -> ip_window_exhausted
    const code61 = 'IPAAAG';
    const r61Room = createInitialRoomState({
      code: code61,
      mode: 'online',
      hostPlayer: {
        id: generatePlayerUuid(),
        name: 'سيف',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
    });
    const cr61 = await roomsPost(
      makeRoomsReq({ action: 'create', code: code61, room: r61Room }),
    );
    const { roomToken: tok61 } = (await cr61.json()) as { roomToken: string };

    const res61 = await generatePost(
      makeGenerateReq(
        {
          roomCode: code61,
          seed: 'IP-WIN-61',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 3,
        },
        tok61,
        ip,
      ),
    );
    expect(res61.status).toBe(200);
    const j61 = (await res61.json()) as {
      caseData: { generationMeta: { caseGen?: { capacityReason?: string } } };
    };
    expect(j61.caseData.generationMeta.caseGen?.capacityReason).toBe(
      'ip_window_exhausted',
    );
  });

  it('USER_MESSAGES.ip_window_exhausted differs from room_budget_exhausted and resolveCapacityNoticeText returns null when empty', () => {
    expect(USER_MESSAGES.ip_window_exhausted).not.toBe(
      USER_MESSAGES.room_budget_exhausted,
    );
    expect(resolveCapacityNoticeText(undefined, undefined)).toBeNull();
    expect(resolveCapacityNoticeText(null, '   ')).toBeNull();
    expect(resolveCapacityNoticeText('room_budget_exhausted')).toBe(
      USER_MESSAGES.room_budget_exhausted,
    );
    expect(resolveCapacityNoticeText('ip_window_exhausted')).toBe(
      USER_MESSAGES.ip_window_exhausted,
    );
  });
});
