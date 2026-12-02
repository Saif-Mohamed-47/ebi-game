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

export type RoomMode = 'online' | 'single_phone';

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
}

export interface RoomSettings {
  mode: RoomMode;
  suspectCount: number;
  category: CaseCategory;
  egyptianSetting: EgyptianSetting;
  seed: string;
  discussionMinutes: number;
}

export type RoomPhase = 'lobby' | 'briefing_preview';

export interface RoomState {
  code: string;
  phase: RoomPhase;
  hostId: string;
  settings: RoomSettings;
  players: Player[];
  createdAt: number;
  updatedAt: number;
}

export type TransportMode = 'supabase' | 'local_broadcast' | 'single_device';

export type ConnectionStatus = 'connecting' | 'connected' | 'offline';
