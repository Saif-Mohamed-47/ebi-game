import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generateCaseRoute } from '@/app/api/cases/generate/route';
import { POST as hintsRoute } from '@/app/api/hints/route';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  buildHintPreviewOffer,
  confirmAndGenerateHint,
  type HintLlmCaller,
} from '@/lib/hints/hint-engine';
import {
  createInitialInvestigationProgress,
  createInitialRoomState,
} from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { HintPreviewOffer, HintRecord } from '@/types/game';

function makePost(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '203.0.113.55',
    },
    body: JSON.stringify(body),
  });
}

describe('Fix 2 Hints API & Confirm/Cancel Safety', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('completes preview + confirm via /api/hints using roomToken and server caseSeal without exposing solution on client', async () => {
    const hostRoom = createInitialRoomState({
      code: 'HNTXAB',
      mode: 'single_phone',
      hostPlayer: {
        id: 'host-hint',
        name: 'مهاب',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 1000,
    });

    const createRes = await roomsRoute(
      makePost('http://localhost/api/rooms', {
        action: 'create',
        code: 'HNTXAB',
        room: hostRoom,
      }),
    );
    const { roomToken } = (await createRes.json()) as { roomToken: string };

    const genRes = await generateCaseRoute(
      makePost('http://localhost/api/cases/generate', {
        roomCode: 'HNTXAB',
        roomToken,
        seed: 'EBI-HINT-API-1',
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: 5,
        forceFallback: true,
      }),
    );
    const genJson = (await genRes.json()) as {
      caseData: { id: string; solution?: unknown };
      caseSeal: string;
    };
    expect(genJson.caseData.solution).toBeUndefined();

    // Unauthenticated preview must fail
    const badPreview = await hintsRoute(
      makePost('http://localhost/api/hints', {
        action: 'preview',
        roomCode: 'HNTXAB',
        caseId: genJson.caseData.id,
        caseSeal: genJson.caseSeal,
        tier: 1,
      }),
    );
    expect(badPreview.status).toBe(403);

    // Valid preview returns exact offer consequence
    const previewRes = await hintsRoute(
      makePost('http://localhost/api/hints', {
        action: 'preview',
        roomCode: 'HNTXAB',
        roomToken,
        caseId: genJson.caseData.id,
        caseSeal: genJson.caseSeal,
        tier: 1,
        players: hostRoom.players,
        investigation: createInitialInvestigationProgress(3),
        refusingSuspectIds: [],
        requestingPlayerId: 'host-hint',
      }),
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      ok: boolean;
      offer: HintPreviewOffer;
    };
    expect(previewJson.ok).toBe(true);
    expect(previewJson.offer.tier).toBe(1);
    expect(previewJson.offer.consequence.descriptionAr.length).toBeGreaterThan(5);

    // Confirm generates valid hint without crashing when client lacked solution
    const confirmRes = await hintsRoute(
      makePost('http://localhost/api/hints', {
        action: 'confirm',
        roomCode: 'HNTXAB',
        roomToken,
        caseId: genJson.caseData.id,
        caseSeal: genJson.caseSeal,
        offer: previewJson.offer,
        requestingPlayerId: 'host-hint',
        requestingPlayerName: 'مهاب',
        forceOffline: true,
      }),
    );
    expect(confirmRes.status).toBe(200);
    const confirmJson = (await confirmRes.json()) as {
      ok: boolean;
      hint: HintRecord;
    };
    expect(confirmJson.ok).toBe(true);
    expect(confirmJson.hint.hintText.length).toBeGreaterThan(10);
    expect(confirmJson.hint.consequence.titleAr).toBe(
      previewJson.offer.consequence.titleAr,
    );
  });

  it('rejects AI hint output if it leaks culprit name verbatim and uses safe offline hint instead', async () => {
    const fullCase = buildFallbackCase({
      seed: 'EBI-HINT-LEAK-GUARD',
      category: 'fictional',
      egyptianSetting: 'farah',
      suspectCount: 5,
    });
    const culprit = fullCase.suspects.find((s) => s.isCulprit)!;

    const offer = buildHintPreviewOffer({
      caseData: fullCase,
      tier: 1,
      players: [
        {
          id: 'p1',
          name: 'كريم',
          avatar: DEFAULT_AVATAR_CONFIG,
          expression: 'neutral',
          isHost: true,
          isReady: true,
          joinedAt: 1000,
        },
      ],
      investigation: createInitialInvestigationProgress(3),
      refusingSuspectIds: [],
      requestingPlayerId: 'p1',
    });

    const leakyCaller: HintLlmCaller = vi.fn(async () => ({
      provider: 'gemini' as const,
      data: {
        hintText: `الجاني الحقيقي هو ${culprit.name} بلا شك!`,
      } as never,
    }));

    const hint = await confirmAndGenerateHint({
      caseData: fullCase,
      offer,
      requestedByPlayerId: 'p1',
      requestedByPlayerName: 'كريم',
      llmCaller: leakyCaller,
    });

    expect(hint.mode).toBe('offline_scripted');
    expect(hint.hintText).not.toContain(culprit.name);
  });
});
