import type { ClientCaseData } from '@/types/cases';

export type AvatarExpression = 'neutral' | 'nervous' | 'confident' | 'shocked';

export type FaceShape = 'round' | 'oval' | 'square';

export type HairStyle =
  | 'short_fade'
  | 'curly'
  | 'parted'
  | 'long_wavy'
  | 'hijab'
  | 'bald'
  | 'spiky'
  | 'bun';

export type EyeStyle = 'normal' | 'sharp' | 'wide' | 'wink';

export type AvatarAccessory =
  | 'none'
  | 'glasses'
  | 'sunglasses'
  | 'mustache'
  | 'beard'
  | 'earpiece'
  | 'tarboosh';

export interface AvatarConfig {
  faceShape: FaceShape;
  skinTone: string;
  hairStyle: HairStyle;
  hairColor: string;
  eyeStyle: EyeStyle;
  accessory: AvatarAccessory;
  bgColor: string;
}

export interface LocalPlayerProfile {
  id: string;
  name: string;
  avatar: AvatarConfig;
}

export type RoomMode = 'online' | 'single_phone' | 'duel';

export type CaseCategory = 'fictional' | 'real_old' | 'inspired_by_real';

export type EgyptianSetting =
  | 'random'
  | 'ahwa'
  | 'farah'
  | 'yacht_marina'
  | 'ezba_saeid'
  | 'wust_elbalad';

export interface DifficultyProfile {
  suspectCount: number;
  levelLabel: string;
  cluesCount: number;
  contradictionsCount: number;
  redHerringsCount: number;
  connectionsDepth: number;
  summaryAr: string;
}

export interface Player {
  id: string;
  name: string;
  avatar: AvatarConfig;
  expression: AvatarExpression;
  isHost: boolean;
  isReady: boolean;
  joinedAt: number;
  lastSeenAt?: number | null;
  presenceAbsentMs?: number;
}

export interface RoomSettings {
  mode: RoomMode;
  suspectCount: number;
  category: CaseCategory;
  egyptianSetting: EgyptianSetting;
  seed: string;
  discussionMinutes: number;
}

export type RoomPhase =
  | 'lobby'
  | 'briefing_preview'
  | 'case_briefing'
  | 'interrogation'
  | 'duel'
  | 'discussion'
  | 'voting'
  | 'reveal';

export interface PlayerVote {
  playerId: string;
  playerName: string;
  suspectId: string;
  suspectName: string;
  votedAt: number;
  reactionMs: number;
}

export interface VotingState {
  startedAt: number;
  votes: PlayerVote[];
  closedAt?: number | null;
}

export type RevealStep = 1 | 2 | 3 | 4;

export interface PlayerScoreEntry {
  playerId: string;
  playerName: string;
  avatar: AvatarConfig;
  finalExpression: AvatarExpression;
  votedSuspectId: string | null;
  votedSuspectName: string | null;
  votedCorrectly: boolean;
  wasBlocked: boolean;
  reactionMs: number | null;
  basePoints: number;
  speedBonus: number;
  hintPenalty: number;
  totalPoints: number;
  rank: number;
}

export interface GameScoreSummary {
  culpritId: string;
  culpritName: string;
  correctVotersCount: number;
  eligibleVotersCount: number;
  teamWon: boolean;
  roomHintPenalty: number;
  leaderboard: PlayerScoreEntry[];
}

export type HintTier = 1 | 2 | 3;

export type HintConsequenceType =
  | 'room_points_penalty'
  | 'time_cut'
  | 'suspect_lawyer'
  | 'clue_lost'
  | 'media_leak'
  | 'voter_blocked';

export interface HintConsequence {
  type: HintConsequenceType;
  titleAr: string;
  descriptionAr: string;
  pointsPenalty: number;
  timeCutSeconds: number;
  affectedSuspectId?: string;
  affectedSuspectName?: string;
  affectedClueId?: string;
  affectedClueTitle?: string;
  affectedPlayerId?: string;
  affectedPlayerName?: string;
}

export interface HintPreviewOffer {
  id: string;
  tier: HintTier;
  tierLabelAr: string;
  consequence: HintConsequence;
}

export interface HintRecord {
  id: string;
  tier: HintTier;
  tierLabelAr: string;
  hintText: string;
  consequence: HintConsequence;
  requestedByPlayerId: string;
  requestedByPlayerName: string;
  mode: InterrogationReplyMode;
  createdAt: number;
}

export interface PlayerTheory {
  id: string;
  playerId: string;
  playerName: string;
  playerAvatar: AvatarConfig;
  suspectedId?: string;
  suspectedName?: string;
  theoryText: string;
  timestamp: number;
  updatedAt: number;
}

export interface InvestigationProgress {
  unlockedClueRound: 1 | 2 | 3;
  lostClueIds: string[];
  revealedHints: HintRecord[];
  roomPointsPenalty: number;
  blockedVoterIds: string[];
  discussionStartedAt?: number | null;
  discussionDurationSeconds: number;
  theories: PlayerTheory[];
}

export type InterrogationReplyMode = 'ai' | 'scripted';

export interface InterrogationMessage {
  id: string;
  turnNumber: number;
  round: number;
  playerId: string;
  playerName: string;
  playerAvatar: AvatarConfig;
  suspectId: string;
  suspectName: string;
  question: string;
  answer: string;
  suspectExpression: AvatarExpression;
  mode: InterrogationReplyMode;
  contradictionId?: string;
  createdAt: number;
}

export interface ForensicRequestRecord {
  testId: string;
  requestedByPlayerId: string;
  requestedByName: string;
  turnNumber: number;
  resultAr: string;
  at: number;
}

export interface InterrogationState {
  turnIndex: number;
  roundNumber: number;
  turnOrder: string[];
  questionBudget?: number;
  questionsUsed?: number;
  foundContradictionIds?: string[];
  forensicRequests?: ForensicRequestRecord[];
  messages: InterrogationMessage[];
  suspectExpressions: Record<string, AvatarExpression>;
  refusingSuspectIds: string[];
  lastAutoSkip?: {
    playerId: string;
    playerName: string;
    at: number;
    turnIndex: number;
    roundNumber?: number;
    restoredAt?: number;
    restoredTurnIndex?: number;
    reason?: 'absent' | 'manual';
  };
  skippedSlots?: Array<{
    playerId: string;
    roundNumber: number;
    restoredAt?: number;
    restoredTurnIndex?: number;
  }>;
  makeupQueue?: string[];
  activeMakeupPlayerId?: string | null;
}

export type DuelFinishReason =
  | 'correct_first'
  | 'both_failed'
  | 'timeout'
  | 'forfeit';

export interface DuelPlayerOutcome {
  playerId: string;
  playerName: string;
  solvedAtMs: number | null;
  wrongAccusations: number;
  questionsUsed: number;
  eliminated: boolean;
}

export interface DuelResult {
  winnerId: string | null;
  reason: DuelFinishReason;
  finishedAt: number;
  outcomes: DuelPlayerOutcome[];
}

export interface DuelPublicState {
  status: 'waiting' | 'countdown' | 'running' | 'finished';
  playerIds: [string, string];
  startsAt: number;
  endsAt: number;
  result?: DuelResult;
}

export interface PresenceStateEntry {
  at: number;
  state: 'active' | 'away' | 'gone';
}

export interface RoomState {
  code: string;
  phase: RoomPhase;
  hostId: string;
  settings: RoomSettings;
  players: Player[];
  presence?: Record<string, number>;
  presenceState?: Record<string, PresenceStateEntry>;
  formerPlayerJoinedAt?: Record<string, number>;
  duel?: DuelPublicState | null;
  activeCase?: ClientCaseData | null;
  caseSeal?: string | null;
  revealToken?: string | null;
  interrogation?: InterrogationState | null;
  investigation?: InvestigationProgress | null;
  voting?: VotingState | null;
  revealStep?: RevealStep;
  caseNonce?: number;
  caseLedger?: { caseIds: string[]; seeds: string[] };
  caseGenWindow?: { startedAt: number; count: number };
  caseGenAttachedAt?: number;
  caseGenCaseSeq?: number;
  consecutiveStructuralCount?: number;
  phaseStartedAt?: number;
  presenceAbsentMs?: number;
  createdAt: number;
  updatedAt: number;
}

export type TransportMode = 'supabase' | 'local_broadcast' | 'single_device';

export type ConnectionStatus = 'connecting' | 'connected' | 'offline';
