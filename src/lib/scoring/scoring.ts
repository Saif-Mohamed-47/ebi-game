import type { GameScoreSummary, PlayerScoreEntry, RoomState } from '@/types/game';

export const CORRECT_VOTE_BASE_POINTS = 10;
export const SPEED_BONUS_TIERS = [5, 3, 1] as const;

/**
 * Computes the final scores, speed bonuses, hint penalties, and ranked leaderboard
 * for a completed investigation round.
 */
export function computeGameScoreSummary(room: RoomState): GameScoreSummary {
  const culpritId = room.activeCase?.solution?.culpritId ?? '';
  const culpritName = room.activeCase?.solution?.culpritName ?? 'الجاني';
  const votes = room.voting?.votes ?? [];
  const blockedIds = room.investigation?.blockedVoterIds ?? [];
  const roomHintPenalty = room.investigation?.roomPointsPenalty ?? 0;

  // Rank fastest correct voters by reactionMs
  const correctVotesSorted = votes
    .filter((v) => v.suspectId === culpritId && !blockedIds.includes(v.playerId))
    .sort((a, b) => a.reactionMs - b.reactionMs || a.votedAt - b.votedAt);

  const speedRankMap = new Map<string, number>();
  correctVotesSorted.forEach((v, idx) => {
    const bonus = idx < SPEED_BONUS_TIERS.length ? SPEED_BONUS_TIERS[idx] : 0;
    speedRankMap.set(v.playerId, bonus);
  });

  const entries: PlayerScoreEntry[] = room.players.map((player) => {
    const wasBlocked = blockedIds.includes(player.id);
    const vote = wasBlocked
      ? undefined
      : votes.find((v) => v.playerId === player.id);
    const votedCorrectly = Boolean(vote && vote.suspectId === culpritId);
    const basePoints = votedCorrectly ? CORRECT_VOTE_BASE_POINTS : 0;
    const speedBonus = votedCorrectly ? (speedRankMap.get(player.id) ?? 0) : 0;
    const totalPoints = Math.max(0, basePoints + speedBonus - roomHintPenalty);

    return {
      playerId: player.id,
      playerName: player.name,
      avatar: player.avatar,
      finalExpression: votedCorrectly ? 'confident' : 'shocked',
      votedSuspectId: vote?.suspectId ?? null,
      votedSuspectName: vote?.suspectName ?? null,
      votedCorrectly,
      wasBlocked,
      reactionMs: vote?.reactionMs ?? null,
      basePoints,
      speedBonus,
      hintPenalty: roomHintPenalty,
      totalPoints,
      rank: 0,
    };
  });

  entries.sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (a.votedCorrectly !== b.votedCorrectly) return a.votedCorrectly ? -1 : 1;
    const aTime = a.reactionMs ?? Number.MAX_SAFE_INTEGER;
    const bTime = b.reactionMs ?? Number.MAX_SAFE_INTEGER;
    return aTime - bTime;
  });

  const leaderboard = entries.map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
  }));

  const eligibleVotersCount = Math.max(
    0,
    room.players.filter((p) => !blockedIds.includes(p.id)).length,
  );
  const correctVotersCount = correctVotesSorted.length;
  const teamWon =
    correctVotersCount > 0 &&
    correctVotersCount >= Math.ceil(Math.max(1, eligibleVotersCount) / 2);

  return {
    culpritId,
    culpritName,
    correctVotersCount,
    eligibleVotersCount,
    teamWon,
    roomHintPenalty,
    leaderboard,
  };
}
