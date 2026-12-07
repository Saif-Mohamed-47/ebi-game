import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as generateRoute } from '@/app/api/cases/generate/route';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';
import type { CaseGenSummary } from '@/types/cases';
import type { RoomState } from '@/types/game';

describe('F6 Batch 2: caseGen telemetry in sanitized case & GET /api/rooms', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('sanitizeCaseForClient preserves generationMeta.caseGen verbatim without provider names', () => {
    const fb = buildFallbackCase({
      seed: 'TEL-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const summary: CaseGenSummary = {
      servedFrom: 'generated',
      verificationSource: 'generated',
      verifiedByAi: true,
      verifierRan: true,
      verifyMs: 420,
      crossRoomExcluded: 2,
      crossRoomGuard: 'ok',
      samplingDue: true,
      caseSeq: 1,
      requestId: 'req-123',
    };
    const withSummary = {
      ...fb,
      generationMeta: {
        ...fb.generationMeta,
        caseGen: summary,
      },
    };
    const sanitized = sanitizeCaseForClient(withSummary);
    expect(sanitized.generationMeta.caseGen).toEqual(summary);
    const serialized = JSON.stringify(sanitized.generationMeta.caseGen);
    expect(serialized).not.toMatch(/ai_gemini|ai_groq|gemini|groq/i);
  });

  it('GET /api/rooms exposes activeCase.generationMeta.caseGen and zero provider names after sync', async () => {
    const code = 'TELAAA';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken: hostTok, room: createdRoom } = (await cr.json()) as {
      roomToken: string;
      room: RoomState;
    };
    const jg = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          code,
          player: { id: guestId, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      }),
    );
    const { roomToken: guestTok } = (await jg.json()) as { roomToken: string };

    const genRes = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': hostTok,
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'TEL-ROOM-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 5,
          forceFallback: true,
        }),
      }),
    );
    const { caseData, caseSeal } = (await genRes.json()) as {
      caseData: RoomState['activeCase'];
      caseSeal: string;
    };
    expect(caseData?.generationMeta.caseGen).toBeDefined();
    expect(caseData?.generationMeta.caseGen?.servedFrom).toBe('fallback');

    await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': hostTok,
        },
        body: JSON.stringify({
          action: 'sync',
          code,
          room: {
            ...createdRoom,
            phase: 'interrogation',
            activeCase: caseData,
            caseSeal,
            updatedAt: Date.now() + 100,
          },
        }),
      }),
    );

    const getRes = await roomsGet(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        headers: { 'x-ebi-room-token': guestTok },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { room: RoomState };
    const cg = getJson.room.activeCase?.generationMeta.caseGen;
    expect(cg).toBeDefined();
    expect(cg?.servedFrom).toBe('fallback');
    expect(cg?.crossRoomGuard).toBe('ok');
    expect(typeof cg?.caseSeq).toBe('number');
    expect(typeof cg?.requestId).toBe('string');
    expect(JSON.stringify(getJson.room)).not.toMatch(/gemini|groq/i);
  });
});
