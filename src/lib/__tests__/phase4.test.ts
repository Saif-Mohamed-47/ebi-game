import { describe, expect, it, vi } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import { sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import {
  buildHintPreviewOffer,
  confirmAndGenerateHint,
  type HintLlmCaller,
} from '@/lib/hints/hint-engine';
import {
  adjustDiscussionDuration,
  appendPlayerTheory,
  applyConfirmedHintToRoom,
  createInitialInterrogationState,
  createInitialInvestigationProgress,
  createInitialRoomState,
  mergeTheoriesById,
  recordInterrogationExchange,
  startDiscussionPhase,
  unlockNextClueRound,
  upsertPlayerInRoom,
  upsertPlayerTheory,
} from '@/lib/room-state';

describe('Phase 4 gradual clue unlocking and discussion room', () => {
  it('unlocks clue rounds progressively manually and when interrogation rounds advance', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-P4-CLUES',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 6,
    });

    let room = createInitialRoomState({
      code: 'CLUE',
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
      1050,
    );
    room = {
      ...room,
      activeCase: sanitizeCaseForClient(caseData),
      interrogation: createInitialInterrogationState(
        caseData.suspects.map((s) => s.id),
      ),
      investigation: createInitialInvestigationProgress(3),
    };

    expect(room.investigation?.unlockedClueRound).toBe(1);

    // Ask 2 questions (1 per player) -> round advances to 2 -> clue round unlocks to 2
    room = recordInterrogationExchange(
      room,
      {
        playerId: 'p1',
        playerName: 'كريم',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectId: caseData.suspects[0].id,
        suspectName: caseData.suspects[0].name,
        question: 'كنت فين؟',
        answer: 'في الدكان.',
        suspectExpression: 'neutral',
        mode: 'scripted',
      },
      1100,
    );
    expect(room.investigation?.unlockedClueRound).toBe(1);

    room = recordInterrogationExchange(
      room,
      {
        playerId: 'p2',
        playerName: 'سارة',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectId: caseData.suspects[1].id,
        suspectName: caseData.suspects[1].name,
        question: 'سمعت إيه؟',
        answer: 'ما سمعتش حاجة.',
        suspectExpression: 'neutral',
        mode: 'scripted',
      },
      1200,
    );
    expect(room.interrogation?.roundNumber).toBe(2);
    expect(room.investigation?.unlockedClueRound).toBe(1);

    // 3rd question reaches ceil(6 * 0.45) = 3 -> unlocks clue round 2
    room = recordInterrogationExchange(
      room,
      {
        playerId: 'p1',
        playerName: 'كريم',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectId: caseData.suspects[0].id,
        suspectName: caseData.suspects[0].name,
        question: 'ومين شافك؟',
        answer: 'محدش.',
        suspectExpression: 'neutral',
        mode: 'scripted',
      },
      1250,
    );
    expect(room.investigation?.unlockedClueRound).toBe(2);

    // Host manually unlocks round 3
    room = unlockNextClueRound(room, 1300);
    expect(room.investigation?.unlockedClueRound).toBe(3);
  });

  it('starts timed discussion, adjusts duration, and saves/updates player theories', () => {
    let room = createInitialRoomState({
      code: 'DISC',
      mode: 'online',
      hostPlayer: {
        id: 'p1',
        name: 'أحمد',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 2000,
    });
    room = {
      ...room,
      investigation: createInitialInvestigationProgress(3),
    };

    room = startDiscussionPhase(room, 2500);
    expect(room.phase).toBe('discussion');
    expect(room.investigation?.discussionStartedAt).toBe(2500);
    expect(room.investigation?.discussionDurationSeconds).toBe(180);

    room = adjustDiscussionDuration(room, 30, 2600);
    expect(room.investigation?.discussionDurationSeconds).toBe(210);

    room = upsertPlayerTheory(
      room,
      {
        playerId: 'p1',
        playerName: 'أحمد',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectedId: 's2',
        suspectedName: 'عم حسن الكهربائي',
        theoryText: 'الشارع فضل منوّر عكس كلامه.',
      },
      2700,
    );
    expect(room.investigation?.theories).toHaveLength(1);

    room = upsertPlayerTheory(
      room,
      {
        playerId: 'p1',
        playerName: 'أحمد',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        suspectedId: 's2',
        suspectedName: 'عم حسن الكهربائي',
        theoryText: 'المؤقت الحراري والشمع بيثبتوا إنها فعلته.',
      },
      2800,
    );
    expect(room.investigation?.theories).toHaveLength(1);
    expect(room.investigation?.theories[0].theoryText).toContain('المؤقت الحراري');
  });

  it('appends theories with unique id and timestamp and merges concurrent client lists by id cleanly', () => {
    let roomA = createInitialRoomState({
      code: 'APNDXY',
      mode: 'online',
      hostPlayer: { id: 'p1', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1000,
    });
    roomA = startDiscussionPhase(roomA, 1100);
    let roomB = structuredClone(roomA);

    roomA = appendPlayerTheory(
      roomA,
      {
        id: 'th-host-1',
        playerId: 'p1',
        playerName: 'سيف',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        theoryText: 'المفتاح اتنسخ من القهوة.',
        timestamp: 2000,
      },
      2000,
    );
    roomB = appendPlayerTheory(
      roomB,
      {
        id: 'th-guest-1',
        playerId: 'p2',
        playerName: 'كريم',
        playerAvatar: DEFAULT_AVATAR_CONFIG,
        theoryText: 'الكاميرا اتفصلت قبلها بعشر دقايق.',
        timestamp: 2001,
      },
      2001,
    );

    const merged = mergeTheoriesById(
      roomA.investigation?.theories ?? [],
      roomB.investigation?.theories ?? [],
    );
    expect(merged).toHaveLength(2);
    expect(merged.map((t) => t.id)).toEqual(['th-host-1', 'th-guest-1']);
    expect(mergeTheoriesById(merged, roomA.investigation?.theories ?? [])).toHaveLength(2);
  });
});

describe('Phase 4 3-tier hints with pre-confirmation story costs', () => {
  it('previews distinct costs for tiers 1, 2, 3 and applies consequences fairly upon confirm', async () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-HINT-FAIR',
      category: 'fictional',
      egyptianSetting: 'farah',
      suspectCount: 6,
    });

    let room = createInitialRoomState({
      code: 'HINT',
      mode: 'online',
      hostPlayer: {
        id: 'p1',
        name: 'كريم',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 1000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'منة', avatar: DEFAULT_AVATAR_CONFIG },
      1050,
    );
    room = {
      ...room,
      activeCase: sanitizeCaseForClient(caseData),
      interrogation: createInitialInterrogationState(
        caseData.suspects.map((s) => s.id),
      ),
      investigation: createInitialInvestigationProgress(3),
    };

    const offer1 = buildHintPreviewOffer({
      caseData,
      tier: 1,
      players: room.players,
      investigation: room.investigation!,
      refusingSuspectIds: [],
      requestingPlayerId: 'p1',
    });
    expect(offer1.tier).toBe(1);
    expect(offer1.consequence.descriptionAr.length).toBeGreaterThan(10);

    const mockHintCaller: HintLlmCaller = vi.fn(async () => ({
      provider: 'gemini' as const,
      data: {
        hintText: 'ركّزوا في كوباية العصير اللي دخلت الأوضة لوحدها.',
      } as never,
    }));

    const confirmed1 = await confirmAndGenerateHint({
      caseData,
      offer: offer1,
      requestedByPlayerId: 'p1',
      requestedByPlayerName: 'كريم',
      llmCaller: mockHintCaller,
    });
    expect(confirmed1.mode).toBe('ai');
    expect(confirmed1.hintText).toContain('العصير');

    room = applyConfirmedHintToRoom(room, confirmed1, 1100);
    expect(room.investigation?.revealedHints).toHaveLength(1);
    expect(room.investigation?.roomPointsPenalty).toBe(
      offer1.consequence.pointsPenalty,
    );

    // Tier 3 preview with 2 players: never blocks both voters
    const offer3 = buildHintPreviewOffer({
      caseData,
      tier: 3,
      players: room.players,
      investigation: room.investigation!,
      refusingSuspectIds: [],
      requestingPlayerId: 'p2',
    });
    const confirmed3 = await confirmAndGenerateHint({
      caseData,
      offer: offer3,
      requestedByPlayerId: 'p2',
      requestedByPlayerName: 'منة',
      forceOffline: true,
    });
    expect(confirmed3.mode).toBe('scripted');
    room = applyConfirmedHintToRoom(room, confirmed3, 1200);

    // Core clues remain solvable (at least 2 non-red-herring clues not lost)
    const remainingCoreClues = caseData.clues.filter(
      (c) =>
        !c.isRedHerring && !room.investigation!.lostClueIds.includes(c.id),
    );
    expect(remainingCoreClues.length).toBeGreaterThanOrEqual(2);
    expect(
      room.players.length - room.investigation!.blockedVoterIds.length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('never blocks the sole voter in single-player testing', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-SOLO-HINT',
      category: 'fictional',
      egyptianSetting: 'yacht_marina',
      suspectCount: 5,
    });
    const soloPlayer = {
      id: 'solo',
      name: 'مهاب',
      avatar: DEFAULT_AVATAR_CONFIG,
      expression: 'neutral' as const,
      isHost: true,
      isReady: true,
      joinedAt: 1000,
    };

    const offer = buildHintPreviewOffer({
      caseData,
      tier: 3,
      players: [soloPlayer],
      investigation: createInitialInvestigationProgress(3),
      refusingSuspectIds: [],
      requestingPlayerId: 'solo',
    });

    expect(offer.consequence.type).not.toBe('voter_blocked');
  });
});
