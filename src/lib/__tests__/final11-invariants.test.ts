import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as generatePost } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { clearCaseCache } from '@/lib/cache/case-cache';
import { applyVerificationMeta } from '@/lib/cases/case-budget';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import * as llmProvider from '@/lib/llm/provider';
import {
  createInitialInterrogationState,
  createInitialRoomState,
} from '@/lib/room-state';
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

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('F11 Batch 6: invariants for F7-F10 and late-join coverage', () => {
  beforeEach(() => {
    clearCaseCache();
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('static guard: zero raw "reason: err" in src/app/api and src/lib/cases, zero "HTTP ${" in src/app/api', () => {
    const root = process.cwd();
    const apiFiles = collectTsFiles(path.join(root, 'src', 'app', 'api'));
    const caseFiles = collectTsFiles(path.join(root, 'src', 'lib', 'cases'));

    for (const file of [...apiFiles, ...caseFiles]) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, file).not.toMatch(/reason:\s*err\b/);
    }
    for (const file of apiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, file).not.toMatch(/HTTP \$\{/);
    }
  });

  it('end-to-end invariant: recheck 429 never leaks provider/status and late join preserves frozen budget with sanitized avatar', async () => {
    const code = 'FEVINV';
    const p1 = generatePlayerUuid();
    const p2 = generatePlayerUuid();
    const p3 = generatePlayerUuid();
    const p4 = generatePlayerUuid();

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: p1, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };

    await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          code,
          player: { id: p2, name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      }),
    );
    const j3 = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          code,
          player: { id: p3, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
        }),
      }),
    );
    const { room: r3 } = (await j3.json()) as { room: typeof hostRoom };

    const fb = buildFallbackCase({
      seed: 'F11-INV-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const unverifiedAi = applyVerificationMeta(
      {
        ...fb,
        id: 'AI-F11-INV-1',
        generationMeta: { ...fb.generationMeta, mode: 'ai_gemini' },
      },
      { verifierRan: false, verificationMs: 0 },
    );
    const interr = createInitialInterrogationState(
      fb.suspects.map((s) => s.id),
      [p1, p2, p3],
      9,
    );
    interr.questionsUsed = 3;

    const stored = await getStoredRoom(code, Date.now());
    await setStoredRoom(
      code,
      {
        ...stored!,
        room: {
          ...r3,
          phase: 'interrogation',
          activeCase: sanitizeCaseForClient(unverifiedAi),
          caseSeal: sealCaseForServer(unverifiedAi, code),
          interrogation: interr,
        },
        lastTouched: Date.now(),
      },
      Date.now(),
    );

    vi.spyOn(llmProvider, 'getAvailableProviders').mockReturnValue(['groq']);
    vi.spyOn(llmProvider, 'callLlmJson').mockRejectedValue(
      new Error('Groq HTTP 429 (openai/gpt-oss-120b): rate limit'),
    );

    const recheckRes = await generatePost(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({ roomCode: code, recheckServedCase: true }),
      }),
    );
    expect(recheckRes.status).toBe(200);
    const recheckJson = (await recheckRes.json()) as {
      recheck: {
        verificationSource: string;
        recheckTrigger: string;
        reasonCode: string;
        message: string;
      };
    };
    expect(recheckJson.recheck.verificationSource).toBe(
      'verifier_unavailable',
    );
    expect(recheckJson.recheck.recheckTrigger).toBe('host');
    expect(recheckJson.recheck.reasonCode).toBe('rate_limited');
    expect(recheckJson.recheck.message).toBe(USER_MESSAGES.rate_limited);
    expect(JSON.stringify(recheckJson)).not.toMatch(
      /(groq|gemini|openrouter|HTTP \d{3}|429)/i,
    );

    // Late join by 4th player with null avatar: budget stays 9, avatar sanitized
    const j4 = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          code,
          player: { id: p4, name: 'عمر', avatar: null },
        }),
      }),
    );
    expect(j4.status).toBe(200);
    const j4Json = (await j4.json()) as {
      room: {
        players: Array<{ id: string; avatar: { skinTone: string } }>;
        interrogation: {
          turnOrder: string[];
          questionBudget: number;
          questionsUsed: number;
        };
      };
    };
    expect(j4Json.room.interrogation.questionBudget).toBe(9);
    expect(j4Json.room.interrogation.questionsUsed).toBe(3);
    expect(j4Json.room.interrogation.turnOrder).toEqual([p1, p2, p3, p4]);
    const p4Stored = j4Json.room.players.find((p) => p.id === p4);
    expect(p4Stored?.avatar.skinTone).toBe(DEFAULT_AVATAR_CONFIG.skinTone);
  });
});
