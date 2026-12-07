import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as roomsGet, POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { buildHintPreviewOffer, confirmAndGenerateHint } from '@/lib/hints/hint-engine';
import { createInitialInterrogationState, createInitialInvestigationProgress, createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { RoomState } from '@/types/game';

const LEAK_REGEX = /gemini|groq|openrouter|upstash|sk-[A-Za-z0-9]{10,}/i;

describe('F7 Batch 1: zero provider-name leakage in public payloads', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('sanitizeCaseForClient maps ai_gemini + diagnostics to mode=ai without provider/model/diagnostics', () => {
    const fb = buildFallbackCase({
      seed: 'LEAK-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const internal = {
      ...fb,
      generationMeta: {
        ...fb.generationMeta,
        mode: 'ai_gemini' as const,
        verifiedByAi: true,
        diagnostics: [
          {
            attempt: 1,
            provider: 'gemini' as const,
            model: 'gemini-3-flash-preview',
            durationMs: 1200,
            hardFailures: [],
            softWarnings: [],
          },
        ],
      },
    };
    const pub = sanitizeCaseForClient(internal);
    const json = JSON.stringify(pub);
    expect(pub.generationMeta.mode).toBe('ai');
    expect(json).not.toMatch(LEAK_REGEX);
    expect(json).not.toContain('"diagnostics"');
    expect(json).not.toContain('"provider"');
    expect(json).not.toContain('"model"');
  });

  it('GET /api/rooms strips provider/internal fields and preserves exact allow-listed generationMeta keys', async () => {
    const code = 'LKAAAA';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const fb = buildFallbackCase({
      seed: 'LEAK-ROOM-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const internalPublic = sanitizeCaseForClient({
      ...fb,
      generationMeta: {
        ...fb.generationMeta,
        mode: 'ai_groq',
        verifiedByAi: true,
      },
    });
    const seal = sealCaseForServer(fb, code);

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
    const { roomToken: hostTok, room: created } = (await cr.json()) as {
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
            ...created,
            phase: 'interrogation',
            activeCase: {
              ...internalPublic,
              // Even if a stale client/store sends legacy mode, scrubRoomActiveCaseIfNeeded normalizes it
              generationMeta: {
                ...internalPublic.generationMeta,
                mode: 'ai_gemini' as unknown as 'ai',
              },
            },
            caseSeal: seal,
            interrogation: createInitialInterrogationState(
              internalPublic.suspects.map((s) => s.id),
              [hostId, guestId],
            ),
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
    const body = (await getRes.json()) as { room: RoomState };
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(LEAK_REGEX);
    expect(serialized).not.toContain('"diagnostics"');
    expect(body.room.activeCase?.generationMeta.mode).toBe('ai');

    const allowedKeys = new Set([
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
    for (const k of Object.keys(body.room.activeCase!.generationMeta)) {
      expect(allowedKeys.has(k)).toBe(true);
    }
  });

  it('record_exchange normalizes reply mode to ai | scripted without provider names', async () => {
    const code = 'LKABBB';
    const hostId = generatePlayerUuid();
    const fb = buildFallbackCase({
      seed: 'LEAK-EX-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const pub = sanitizeCaseForClient(fb);
    const seal = sealCaseForServer(fb, code);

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
    const { roomToken: hostTok, room: created } = (await cr.json()) as {
      roomToken: string;
      room: RoomState;
    };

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
            ...created,
            phase: 'interrogation',
            activeCase: pub,
            caseSeal: seal,
            interrogation: createInitialInterrogationState(
              pub.suspects.map((s) => s.id),
              [hostId],
            ),
            updatedAt: Date.now() + 100,
          },
        }),
      }),
    );

    const exRes = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': hostTok,
        },
        body: JSON.stringify({
          action: 'record_exchange',
          code,
          exchange: {
            playerId: hostId,
            playerName: 'سيف',
            playerAvatar: DEFAULT_AVATAR_CONFIG,
            suspectId: pub.suspects[0]!.id,
            suspectName: pub.suspects[0]!.name,
            question: 'كنت فين؟',
            answer: 'كنت في القهوة.',
            suspectExpression: 'neutral',
            mode: 'ai_gemini',
          },
        }),
      }),
    );
    expect(exRes.status).toBe(200);
    const exJson = (await exRes.json()) as { room: RoomState };
    const msg = exJson.room.interrogation?.messages[0];
    expect(msg?.mode).toBe('ai');
    expect(JSON.stringify(exJson)).not.toMatch(LEAK_REGEX);
  });

  it('hint-engine AI path emits mode=ai instead of provider name', async () => {
    const fb = buildFallbackCase({
      seed: 'LEAK-HINT-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    const offer = buildHintPreviewOffer({
      caseData: fb,
      tier: 1,
      players: [
        {
          id: 'p1',
          name: 'سيف',
          avatar: DEFAULT_AVATAR_CONFIG,
          isHost: true,
          isReady: true,
          expression: 'neutral',
          joinedAt: 1000,
        },
      ],
      investigation: createInitialInvestigationProgress(3),
      refusingSuspectIds: [],
      requestingPlayerId: 'p1',
    });

    const prevGem = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'fake-test-key';
    try {
      const record = await confirmAndGenerateHint({
        caseData: fb,
        offer,
        requestedByPlayerId: 'p1',
        requestedByPlayerName: 'سيف',
        llmCaller: async <T>() => ({
          data: { hintText: 'ركزوا في توقيت الفاتورة ومكان المشتبه التاني.' } as unknown as T,
          rawText: '{}',
          provider: 'groq',
          model: 'llama-3.3-70b-versatile',
        }),
      });
      expect(record.mode).toBe('ai');
      expect(JSON.stringify(record)).not.toMatch(LEAK_REGEX);
    } finally {
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
    }
  });
});
