import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_FALLBACK_CASES, buildFallbackCase } from '@/data/fallback-cases';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { generateOrLoadCase } from '@/lib/cases/case-engine';
import {
  checkAndConsumeInterrogationQuota,
  interrogateSuspect,
  resetInterrogationRuntimeCaches,
  type InterrogationLlmCaller,
} from '@/lib/interrogation/interrogation-engine';
import { buildInterrogationSystemPrompt } from '@/lib/interrogation/interrogation-prompts';
import { generateOfflineSuspectReply } from '@/lib/interrogation/offline-responder';
import {
  createInitialInterrogationState,
  createInitialRoomState,
  getCurrentTurnPlayer,
  recordInterrogationExchange,
  removePlayerFromRoom,
  skipInterrogationTurn,
  upsertPlayerInRoom,
} from '@/lib/room-state';

describe('Phase 3 interrogation turn rotation', () => {
  it('cycles turns fairly across players and increments rounds', () => {
    let room = createInitialRoomState({
      code: 'EBIQ',
      mode: 'single_phone',
      hostPlayer: {
        id: 'p1',
        name: 'كريم',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 1000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'سارة', avatar: DEFAULT_AVATAR_CONFIG },
      1100,
    );

    const caseData = buildFallbackCase({
      seed: 'TURN-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    room = {
      ...room,
      activeCase: sanitizeCaseForClient(caseData),
      interrogation: createInitialInterrogationState(
        caseData.suspects.map((s) => s.id),
      ),
    };

    expect(getCurrentTurnPlayer(room)?.id).toBe('p1');
    expect(room.interrogation?.roundNumber).toBe(1);

    room = recordInterrogationExchange(
      room,
      {
        playerId: 'p1',
        playerName: 'كريم',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectId: caseData.suspects[0].id,
        suspectName: caseData.suspects[0].name,
        question: 'كنت فين وقت قطع النور؟',
        answer: 'كنت واقف قدام المحل.',
        suspectExpression: 'confident',
        mode: 'scripted',
      },
      1200,
    );

    expect(getCurrentTurnPlayer(room)?.id).toBe('p2');
    expect(room.interrogation?.roundNumber).toBe(1);

    room = skipInterrogationTurn(room, 1300);
    expect(getCurrentTurnPlayer(room)?.id).toBe('p1');
    expect(room.interrogation?.roundNumber).toBe(2);
  });

  it('keeps turnOrder frozen on player leave/rejoin, skips absent players without changing turnIndex, and restores rejoin slot', () => {
    let room = createInitialRoomState({
      code: 'ORDERT',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1000,
    });
    room = upsertPlayerInRoom(room, { id: 'p2', name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG }, 1100);
    room = upsertPlayerInRoom(room, { id: 'p3', name: 'منة', avatar: DEFAULT_AVATAR_CONFIG }, 1200);

    const caseData = buildFallbackCase({
      seed: 'TURN-LOCK',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    room = {
      ...room,
      phase: 'interrogation',
      activeCase: sanitizeCaseForClient(caseData),
      interrogation: createInitialInterrogationState(
        caseData.suspects.map((s) => s.id),
        room.players.map((p) => p.id),
      ),
    };

    expect(room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3']);
    // Turn 0 = p1 -> exchange advances to turnIndex 1 (p2)
    room = recordInterrogationExchange(
      room,
      {
        playerId: 'p1',
        playerName: 'سيف',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectId: caseData.suspects[0].id,
        suspectName: caseData.suspects[0].name,
        question: 'كنت فين؟',
        answer: 'في البيت.',
        suspectExpression: 'neutral',
        mode: 'scripted',
      },
      1300,
    );
    expect(room.interrogation?.turnIndex).toBe(1);
    expect(getCurrentTurnPlayer(room)?.id).toBe('p2');

    // p2 temporarily drops -> turnOrder remains frozen ['p1','p2','p3'] and turnIndex remains 1; active player skips to p3!
    room = removePlayerFromRoom(room, 'p2', 1400);
    expect(room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3']);
    expect(room.interrogation?.turnIndex).toBe(1);
    expect(getCurrentTurnPlayer(room)?.id).toBe('p3');

    // p2 rejoins with same id BEFORE next exchange -> re-inserted in original position between p1 and p3, NOT at end!
    room = upsertPlayerInRoom(room, { id: 'p2', name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG }, 1500);
    expect(room.players.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    expect(room.interrogation?.turnOrder).toEqual(['p1', 'p2', 'p3']);
    expect(getCurrentTurnPlayer(room)?.id).toBe('p2');
  });
});

describe('Phase 3 character consistency, truthfulness, and historical lock', () => {
  beforeEach(() => {
    resetInterrogationRuntimeCaches();
  });

  it('keeps innocent suspects truthful and gives culprit a subtle slip when pressed', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-TEST-TRUTH',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;
    const innocent = caseData.suspects.find((s) => !s.isCulprit)!;

    const innocentReply = generateOfflineSuspectReply({
      caseData,
      suspect: innocent,
      question: 'كنت فين وقت الحادثة بالظبط؟',
      historyForSuspect: [],
    });
    expect(innocentReply.answer).toContain(innocent.alibi);
    expect(innocentReply.expression).toBe('neutral');

    const culpritSecondReply = generateOfflineSuspectReply({
      caseData,
      suspect: culprit,
      question: 'بتفسّر إزاي حجة غيابك في الوقت ده؟',
      historyForSuspect: [
        {
          id: 'prev1',
          turnNumber: 1,
          round: 1,
          playerId: 'p1',
          playerName: 'كريم',
          playerAvatar: DEFAULT_AVATAR_CONFIG,
          suspectId: culprit.id,
          suspectName: culprit.name,
          question: 'كنت فين؟',
          answer: culprit.alibi,
          suspectExpression: 'confident',
          mode: 'scripted',
          createdAt: 1000,
        },
      ],
    });
    expect(culpritSecondReply.expression).toBe('confident');
    expect(culpritSecondReply.answer).toContain(culprit.alibi);
    expect(culpritSecondReply.answer).not.toContain('أنا الجاني');
    expect(culpritSecondReply.answer).not.toContain('صريحة/صريح');
  });

  it('locks historical facts for real_old and keeps solution isolated to culprit only', async () => {
    const histCase = await generateOrLoadCase({
      seed: 'EBI-HIST-INT',
      category: 'real_old',
      egyptianSetting: 'random',
      suspectCount: 4,
      forceFallback: true,
    });
    const innocent = histCase.suspects.find((s) => !s.isCulprit)!;
    const culprit = histCase.suspects.find((s) => s.isCulprit)!;

    const innocentPrompt = buildInterrogationSystemPrompt({
      caseData: histCase,
      suspect: innocent,
      historyForSuspect: [],
    });
    expect(innocentPrompt).toContain('قضية حقيقية قديمة من الأرشيف الموثّق');
    expect(innocentPrompt).toContain('ممنوع تماماً تغيير أي واقعة');
    expect(innocentPrompt).not.toContain(histCase.solution.howItWasDone);

    const culpritPrompt = buildInterrogationSystemPrompt({
      caseData: histCase,
      suspect: culprit,
      historyForSuspect: [],
    });
    expect(culpritPrompt).toContain('قضية حقيقية قديمة من الأرشيف الموثّق');
    expect(culpritPrompt).toContain(histCase.solution.howItWasDone);
    expect(culpritPrompt).toContain('ممنوع تماماً تغيير أي واقعة');
  });

  it('uses AI when available, preserves history, blocks direct confession, and caches repeats', async () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-AI-INT',
      category: 'fictional',
      egyptianSetting: 'farah',
      suspectCount: 4,
    });
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;

    const mockCaller: InterrogationLlmCaller = vi
      .fn()
      .mockResolvedValueOnce({
        provider: 'gemini',
        data: {
          answer: 'والله أنا كنت واقف عند التورتة وقتها ومش فاهم بتسألوني ليه!',
          expression: 'nervous',
        },
      })
      .mockResolvedValueOnce({
        provider: 'gemini',
        // Simulated slip where model tries to break character and confess directly
        data: {
          answer: 'خلاص هقول الحقيقة، أنا الجاني وأنا اللي سرقت الشبكة!',
          expression: 'shocked',
        },
      });

    const first = await interrogateSuspect({
      caseData,
      suspectId: culprit.id,
      playerName: 'كريم',
      question: 'مين اللي دخل الأوضة بعصير المانجا؟',
      historyForSuspect: [],
      llmCaller: mockCaller,
    });

    expect(first.mode).toBe('ai');
    expect(first.expression).toBe('nervous');

    // Exact same question + historyLength should hit cache
    const cached = await interrogateSuspect({
      caseData,
      suspectId: culprit.id,
      playerName: 'سارة',
      question: 'مين اللي دخل الأوضة بعصير المانجا؟',
      historyForSuspect: [],
      llmCaller: mockCaller,
    });
    expect(cached.answer).toBe(first.answer);
    expect(mockCaller).toHaveBeenCalledTimes(1);

    // Second call with new question: model tries to confess directly -> blocked by guard!
    const guarded = await interrogateSuspect({
      caseData,
      suspectId: culprit.id,
      playerName: 'سارة',
      question: 'اعترفي إنتي اللي عملتيها!',
      historyForSuspect: [
        {
          id: 'm1',
          turnNumber: 1,
          round: 1,
          playerId: 'p1',
          playerName: 'كريم',
          playerAvatar: DEFAULT_AVATAR_CONFIG,
          suspectId: culprit.id,
          suspectName: culprit.name,
          question: 'مين اللي دخل؟',
          answer: first.answer,
          suspectExpression: 'nervous',
          mode: 'ai',
          createdAt: 1000,
        },
      ],
      llmCaller: mockCaller,
    });
    expect(guarded.answer).not.toContain('أنا الجاني');
    expect(guarded.mode).toBe('scripted');
  });

  it('handles suspect refusal flag and enforces interrogation quota', async () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-REFUSE',
      category: 'fictional',
      egyptianSetting: 'ezba_saeid',
      suspectCount: 4,
    });
    const target = caseData.suspects[0];

    const refused = await interrogateSuspect({
      caseData,
      suspectId: target.id,
      playerName: 'أحمد',
      question: 'كنت فين بالليل؟',
      historyForSuspect: [],
      refusingSuspectIds: [target.id],
    });
    expect(refused.refused).toBe(true);
    expect(refused.answer).toContain('المحامي');

    for (let i = 0; i < 45; i += 1) {
      expect(checkAndConsumeInterrogationQuota('client_int_1', 5000 + i).allowed).toBe(
        true,
      );
    }
    expect(checkAndConsumeInterrogationQuota('client_int_1', 6000).allowed).toBe(
      false,
    );
  });

  it('gives female suspects appropriate avatars and context-aware offline answers about actions', () => {
    const excludeOtherCases = OFFLINE_FALLBACK_CASES.filter(
      (c) => c.id !== 'FB-FARAH-02',
    ).map((c) => c.id);
    const caseData = buildFallbackCase({
      seed: 'EBI-GENDER-1',
      category: 'fictional',
      egyptianSetting: 'farah',
      suspectCount: 10,
      excludeCaseIds: excludeOtherCases,
    });

    const amira = caseData.suspects.find((s) => s.name.includes('أميرة'))!;
    expect(amira).toBeDefined();
    expect(['tarboosh', 'beard', 'mustache']).not.toContain(amira.avatar.accessory);

    const reply = generateOfflineSuspectReply({
      caseData,
      suspect: amira,
      question: 'عملت حاجه في النص كده قبل ما تلم شنطتك و تنزل؟',
      historyForSuspect: [],
    });
    expect(reply.answer).toContain('شنطة الفرش');
  });
});
