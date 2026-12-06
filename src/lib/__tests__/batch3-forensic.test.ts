import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { generateOrLoadCase } from '@/lib/cases/case-engine';
import { buildRevealPayload, sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { validateCaseForensic } from '@/lib/cases/case-validator';
import { createInitialInterrogationState, createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { CaseForensic, GeneratedCase } from '@/types/cases';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.77'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

function makeCaseWithForensic(): GeneratedCase {
  const base = buildFallbackCase({
    seed: 'FORENSIC-1',
    category: 'fictional',
    egyptianSetting: 'ahwa',
    suspectCount: 5,
  });
  const culprit = base.suspects.find((s) => s.isCulprit)!;
  const innocents = base.suspects.filter((s) => !s.isCulprit);

  const forensic: CaseForensic = {
    baseline: {
      examinerName: 'د. طارق الشناوي',
      causeOfDeath: 'إصابة حادة غير محددة الأداة',
      timeOfDeath: {
        from: '21:00',
        to: '23:00',
        confidence: 'medium',
        basis: 'درجة التيبس المبدئية',
      },
      injuries: [{ id: 'inj1', location: 'الكتف الأيمن', description: 'كدمة سطحية واضحة' }],
      labNotes: [{ id: 'lab1', sample: 'مسحة ممر', finding: 'أثر زيت صناعي', limitation: 'غير محدد المصدر' }],
      limitations: 'التقرير المبدئي لا يحدد الساعة الدقيقة.',
      findingMeta: [
        {
          findingId: 'inj1',
          consistentSuspectIds: [innocents[0].id, innocents[1].id, culprit.id],
          misleading: true,
        },
      ],
    },
    tests: [
      {
        id: 'ft1',
        kind: 'tod_refine',
        titleAr: 'تدقيق نافذة التوقيت',
        descriptionAr: 'فحص أدق لدرجة التبريد',
        questionCost: 2,
        resultAr: 'النافذة المرجحة بين 21:45 و22:30.',
        consistentSuspectIds: [culprit.id, innocents[0].id],
        supportsClueIds: [base.clues[0].id],
        isDecoy: false,
      },
      {
        id: 'ft2',
        kind: 'toxicology',
        titleAr: 'تحليل سموم ومشروبات',
        descriptionAr: 'فحص بقايا الكوباية',
        questionCost: 2,
        resultAr: 'لا توجد مواد مخدرة في العينة.',
        consistentSuspectIds: [innocents[1].id, innocents[2].id],
        isDecoy: true,
      },
      {
        id: 'ft3',
        kind: 'trace_evidence',
        titleAr: 'فحص الألياف الدقيقة',
        descriptionAr: 'مقارنة خيوط القماش',
        questionCost: 2,
        resultAr: 'الألياف مطابقة لقماش شتوي داكن.',
        consistentSuspectIds: [culprit.id, innocents[2].id],
        isDecoy: false,
      },
      {
        id: 'ft4',
        kind: 'tool_match',
        titleAr: 'مضاهاة أثر الأداة',
        descriptionAr: 'فحص زاوية الخدش',
        questionCost: 2,
        resultAr: 'الخدش ناتج عن أداة معدنية رفيعة.',
        consistentSuspectIds: [culprit.id, innocents[0].id],
        isDecoy: false,
      },
    ],
    truth: {
      trueCause: 'ضربة بأداة معدنية رفيعة',
      trueTimeOfDeath: '22:10',
      fitNote: 'يتفق مع شهادة الصيدلي وتقرير المعمل.',
    },
  };

  return {
    ...base,
    difficultyTag: 'interrogation_required',
    keyClueId: 'c5',
    clues: [
      { ...base.clues[0], id: 'c1', round: 1, isRedHerring: true, decisive: false },
      { ...base.clues[1], id: 'c2', round: 1, isRedHerring: false, decisive: false },
      { ...base.clues[2], id: 'c3', round: 2, isRedHerring: false, decisive: false },
      { ...base.clues[3], id: 'c4', round: 2, isRedHerring: false, decisive: false },
      { ...base.clues[4], id: 'c5', round: 3, isRedHerring: false, decisive: true },
    ],
    contradictions: [
      {
        id: 'x1',
        suspectId: culprit.id,
        claimKey: 'time',
        claimA: 'كنت في المحل',
        claimB: 'خرجت الساعة 10',
        probeQuestionA: 'كنت فين بين 9 و10؟',
        probeQuestionB: 'ومين شافك الساعة 10؟',
        refutingClueId: 'c5',
      },
      {
        id: 'x2',
        suspectId: innocents[0].id,
        claimKey: 'place',
        claimA: 'كنت بره',
        claimB: 'دخلت الممر',
        probeQuestionA: 'وقفت فين؟',
        probeQuestionB: 'ليه دخلت الممر؟',
        refutingClueId: 'c3',
      },
      {
        id: 'x3',
        suspectId: innocents[1].id,
        claimKey: 'object',
        claimA: 'ما مسكتش حاجة',
        claimB: 'حطيت الشنطة',
        probeQuestionA: 'شفت الشنطة فين؟',
        probeQuestionB: 'مين حط الشنطة؟',
        refutingClueId: 'c4',
      },
    ],
    forensic,
    generationMeta: { ...base.generationMeta, mode: 'ai_gemini', verifiedByAi: true },
  };
}

describe('Batch 3: Forensic report validation, sanitization, and forensic_request', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
  });

  it('validates forensic rules and strips invalid forensic without dropping the case', async () => {
    const validCase = makeCaseWithForensic();
    expect(validateCaseForensic(validCase).valid).toBe(true);

    // Suspect name in baseline -> invalid
    const leakedName = structuredClone(validCase);
    leakedName.forensic!.baseline.causeOfDeath = `خلاف مع ${validCase.suspects[0].name}`;
    expect(validateCaseForensic(leakedName).valid).toBe(false);

    // Narrow window (< 90 min) -> invalid
    const narrowWindow = structuredClone(validCase);
    narrowWindow.forensic!.baseline.timeOfDeath.to = '21:45';
    expect(validateCaseForensic(narrowWindow).valid).toBe(false);

    // generateOrLoadCase strips invalid forensic instead of failing
    const stripCaller = vi.fn(async (opts: { systemPrompt: string }) => {
      if (opts.systemPrompt.includes('Logic Verifier')) {
        return {
          provider: 'gemini' as const,
          data: {
            culpritId: validCase.solution.culpritId,
            evidenceClueIds: ['c5'],
            logicalHoles: [],
            invalidContradictionIds: [],
            equallyImplicatedInnocentIds: [],
            requiresInterrogation: true,
            forensicNarrowsToSingleSuspect: false,
            forensicConsistent: true,
            reasoning: 'سليم.',
          } as never,
        };
      }
      return { provider: 'gemini' as const, data: narrowWindow as never };
    });

    const loaded = await generateOrLoadCase({
      seed: 'STRIP-FORENSIC-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
      bypassCache: true,
      llmCaller: stripCaller,
    });
    expect(loaded.generationMeta.mode).toBe('ai_gemini');
    expect(loaded.forensic).toBeDefined();
    expect(validateCaseForensic(loaded).valid).toBe(true);
  });

  it('sanitizes forensic secrets in PublicCaseData and restores them in buildRevealPayload', () => {
    const full = makeCaseWithForensic();
    const pub = sanitizeCaseForClient(full);
    const pubJson = JSON.stringify(pub);

    expect(pub.forensic).toBeDefined();
    expect(pubJson).not.toContain(full.forensic!.truth.trueCause);
    expect(pubJson).not.toContain(full.forensic!.tests[0].resultAr);
    expect(pubJson).not.toContain('findingMeta');
    expect(pubJson).not.toContain('isDecoy');

    const reveal = buildRevealPayload(full);
    expect(reveal.forensic?.truth.trueTimeOfDeath).toBe('22:10');
  });

  it('enforces turn ownership, budget deduction, duplicate prevention, and cap in forensic_request', async () => {
    const code = 'FORREQ';
    const hostId = generatePlayerUuid();
    const guestId = generatePlayerUuid();
    const full = makeCaseWithForensic();
    const caseSeal = sealCaseForServer(full, code);

    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const crRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room: hostRoom }),
    );
    const { roomToken: hostToken } = (await crRes.json()) as { roomToken: string };

    const jRes = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'join',
        code,
        player: { id: guestId, name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      }),
    );
    const { roomToken: guestToken, room: joinedRoom } = (await jRes.json()) as {
      roomToken: string;
      room: typeof hostRoom;
    };

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken: hostToken,
        room: {
          ...joinedRoom,
          phase: 'interrogation',
          activeCase: sanitizeCaseForClient(full),
          caseSeal,
          interrogation: createInitialInterrogationState(
            full.suspects.map((s) => s.id),
            [hostId, guestId],
            6,
          ),
          updatedAt: Date.now() + 100,
        },
      }),
    );

    // Out-of-turn guest -> 403
    const wrongTurn = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code,
        roomToken: guestToken,
        testId: 'ft1',
      }),
    );
    expect(wrongTurn.status).toBe(403);

    // Host requests ft1 -> 200, questionsUsed becomes 2
    const req1 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code,
        roomToken: hostToken,
        testId: 'ft1',
      }),
    );
    expect(req1.status).toBe(200);
    const req1Json = (await req1.json()) as {
      room: { interrogation?: { questionsUsed?: number; forensicRequests?: Array<{ testId: string; resultAr: string }> } };
    };
    expect(req1Json.room.interrogation?.questionsUsed).toBe(2);
    expect(req1Json.room.interrogation?.forensicRequests?.[0].resultAr).toBe(
      full.forensic!.tests[0].resultAr,
    );

    // Duplicate ft1 -> 409
    // Duplicate request for same test by same player is idempotent (200, no extra charge)
    const dup = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code,
        roomToken: hostToken,
        testId: 'ft1',
      }),
    );
    expect(dup.status).toBe(200);
    const dupJson = (await dup.json()) as {
      ok: boolean;
      idempotent?: boolean;
      room?: { interrogation?: { forensicRequests?: unknown[]; questionsUsed?: number } };
    };
    expect(dupJson.ok).toBe(true);
    expect(dupJson.idempotent).toBe(true);
    expect(dupJson.room?.interrogation?.forensicRequests).toHaveLength(1);
    expect(dupJson.room?.interrogation?.questionsUsed).toBe(2);

    // Second test ft2 -> 200 (cap=2 reached for 5 suspects)
    const req2 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code,
        roomToken: hostToken,
        testId: 'ft2',
      }),
    );
    expect(req2.status).toBe(200);

    // Third test ft3 -> 409 cap reached
    const req3 = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'forensic_request',
        code,
        roomToken: hostToken,
        testId: 'ft3',
      }),
    );
    expect(req3.status).toBe(409);
  });
});
