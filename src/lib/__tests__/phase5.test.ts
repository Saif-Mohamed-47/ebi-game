import { describe, expect, it } from 'vitest';
import { buildFallbackCase } from '@/data/fallback-cases';
import type { ClientCaseData } from '@/types/cases';
import { DEFAULT_AVATAR_CONFIG } from '@/lib/avatar';
import { avatarSvgToDataUrl, renderAvatarSvgString } from '@/lib/avatar-svg';
import {
  castPlayerVote,
  closeVotingAndStartReveal,
  createInitialInvestigationProgress,
  createInitialRoomState,
  setRevealStep,
  startVotingPhase,
  upsertPlayerInRoom,
} from '@/lib/room-state';
import { computeGameScoreSummary } from '@/lib/scoring/scoring';

describe('Phase 5 voting, blocked voters, and staged reveal', () => {
  it('enforces blockedVoterIds and updates avatar expressions across voting and reveal', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-VOTE-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;
    const innocent = caseData.suspects.find((s) => !s.isCulprit)!;

    let room = createInitialRoomState({
      code: 'VOTE',
      mode: 'online',
      hostPlayer: {
        id: 'p1',
        name: 'مهاب',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 1000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
      1050,
    );
    room = upsertPlayerInRoom(
      room,
      { id: 'p3', name: 'سارة', avatar: DEFAULT_AVATAR_CONFIG },
      1060,
    );
    room = {
      ...room,
      activeCase: caseData as unknown as ClientCaseData,
      investigation: {
        ...createInitialInvestigationProgress(3),
        blockedVoterIds: ['p3'],
        roomPointsPenalty: 2,
      },
    };

    room = startVotingPhase(room, 2000);
    expect(room.phase).toBe('voting');
    expect(room.players.find((p) => p.id === 'p1')?.expression).toBe('nervous');
    expect(room.players.find((p) => p.id === 'p3')?.expression).toBe('shocked');

    // Blocked player p3 cannot cast a vote
    room = castPlayerVote(
      room,
      {
        playerId: 'p3',
        playerName: 'سارة',
        suspectId: culprit.id,
        suspectName: culprit.name,
        reactionMs: 500,
      },
      2100,
    );
    expect(room.voting?.votes).toHaveLength(0);

    // p2 votes faster than p1, both pick culprit
    room = castPlayerVote(
      room,
      {
        playerId: 'p2',
        playerName: 'سيف',
        suspectId: culprit.id,
        suspectName: culprit.name,
        reactionMs: 1200,
      },
      2200,
    );
    room = castPlayerVote(
      room,
      {
        playerId: 'p1',
        playerName: 'مهاب',
        suspectId: innocent.id,
        suspectName: innocent.name,
        reactionMs: 2500,
      },
      2300,
    );
    expect(room.voting?.votes).toHaveLength(2);
    expect(room.players.find((p) => p.id === 'p2')?.expression).toBe('confident');

    room = closeVotingAndStartReveal(room, 3000);
    expect(room.phase).toBe('reveal');
    expect(room.revealStep).toBe(1);
    // p2 won -> confident, p1 wrong -> shocked
    expect(room.players.find((p) => p.id === 'p2')?.expression).toBe('confident');
    expect(room.players.find((p) => p.id === 'p1')?.expression).toBe('shocked');

    room = setRevealStep(room, 4, 3500);
    expect(room.revealStep).toBe(4);
  });
});

describe('Phase 5 scoring, speed bonus, hint penalties, and leaderboard', () => {
  it('awards base + speed bonus to fastest correct voters and deducts hint penalties', () => {
    const caseData = buildFallbackCase({
      seed: 'EBI-SCORE-1',
      category: 'fictional',
      egyptianSetting: 'farah',
      suspectCount: 6,
    });
    const culprit = caseData.suspects.find((s) => s.isCulprit)!;
    const innocent = caseData.suspects.find((s) => !s.isCulprit)!;

    let room = createInitialRoomState({
      code: 'SCOR',
      mode: 'single_phone',
      hostPlayer: { id: 'p1', name: 'كريم', avatar: DEFAULT_AVATAR_CONFIG },
      now: 1000,
    });
    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'ندى', avatar: DEFAULT_AVATAR_CONFIG },
      1010,
    );
    room = upsertPlayerInRoom(
      room,
      { id: 'p3', name: 'طارق', avatar: DEFAULT_AVATAR_CONFIG },
      1020,
    );
    room = upsertPlayerInRoom(
      room,
      { id: 'p4', name: 'هبة', avatar: DEFAULT_AVATAR_CONFIG },
      1030,
    );
    room = {
      ...room,
      activeCase: caseData as unknown as ClientCaseData,
      investigation: {
        ...createInitialInvestigationProgress(3),
        roomPointsPenalty: 2,
      },
    };
    expect(room.investigation?.roomPointsPenalty).toBe(2);

    room = startVotingPhase(room, 2000);
    expect(room.investigation?.roomPointsPenalty).toBe(2);
    // p3 fastest correct (10 + 5 - 2 = 13)
    room = castPlayerVote(
      room,
      {
        playerId: 'p3',
        playerName: 'طارق',
        suspectId: culprit.id,
        suspectName: culprit.name,
        reactionMs: 900,
      },
      2100,
    );
    // p1 2nd fastest correct (10 + 3 - 2 = 11)
    room = castPlayerVote(
      room,
      {
        playerId: 'p1',
        playerName: 'كريم',
        suspectId: culprit.id,
        suspectName: culprit.name,
        reactionMs: 1800,
      },
      2200,
    );
    // p2 3rd fastest correct (10 + 1 - 2 = 9)
    room = castPlayerVote(
      room,
      {
        playerId: 'p2',
        playerName: 'ندى',
        suspectId: culprit.id,
        suspectName: culprit.name,
        reactionMs: 3200,
      },
      2300,
    );
    // p4 wrong vote (0 - 2 -> clamped to 0)
    room = castPlayerVote(
      room,
      {
        playerId: 'p4',
        playerName: 'هبة',
        suspectId: innocent.id,
        suspectName: innocent.name,
        reactionMs: 700,
      },
      2400,
    );

    expect(room.investigation?.roomPointsPenalty).toBe(2);
    const summary = computeGameScoreSummary(room);
    expect(summary.roomHintPenalty).toBe(2);
    expect(summary.teamWon).toBe(true);
    expect(summary.correctVotersCount).toBe(3);
    expect(summary.eligibleVotersCount).toBe(4);
    expect(summary.leaderboard.map((e) => e.playerId)).toEqual([
      'p3',
      'p1',
      'p2',
      'p4',
    ]);
    expect(summary.leaderboard[0].totalPoints).toBe(13);
    expect(summary.leaderboard[1].totalPoints).toBe(11);
    expect(summary.leaderboard[2].totalPoints).toBe(9);
    expect(summary.leaderboard[3].totalPoints).toBe(0);
  });

  it('serializes SVG avatars cleanly for the share result image card', () => {
    const svg = renderAvatarSvgString(DEFAULT_AVATAR_CONFIG, 'shocked', 120);
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox="0 0 120 120"');
    const dataUrl = avatarSvgToDataUrl(DEFAULT_AVATAR_CONFIG, 'confident', 80);
    expect(dataUrl.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
  });
});
