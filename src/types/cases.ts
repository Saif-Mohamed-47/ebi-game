import type { AvatarConfig, CaseCategory, DifficultyProfile } from '@/types/game';

export interface TrickTaxonomyItem {
  id: string;
  name: string;
  desc: string;
}

export interface CaseSourceLink {
  title: string;
  url: string;
}

export interface HistoricalCaseRecord {
  id: string;
  year: number;
  country: string;
  region: 'egypt' | 'intl';
  category: string;
  trick_id: string;
  sources: CaseSourceLink[];
  caveat?: string;
  difficulty_guess: number;
  summary_ar: string;
  clues_ar: string[];
  resolution_ar: string;
  trick_ar: string;
  name_note: string;
}

export interface CasesDatabase {
  count: number;
  egypt: number;
  international: number;
  taxonomy: TrickTaxonomyItem[];
  cases: HistoricalCaseRecord[];
}

export interface CaseSuspect {
  id: string;
  name: string;
  role: string;
  personality: string;
  alibi: string;
  motive: string;
  secret: string;
  isCulprit: boolean;
  telltaleFlaw: string;
  avatar: AvatarConfig;
}

export interface CaseClue {
  id: string;
  round: 1 | 2 | 3;
  title: string;
  description: string;
  isRedHerring: boolean;
  innocentExplanation: string;
  culpritConnection: string;
}

export interface CaseSolution {
  culpritId: string;
  culpritName: string;
  timeline: string[];
  howItWasDone: string;
  keyCluesUsed: string[];
  commonMistakes: string;
  trickExplanation: string;
}

export interface CaseHistoricalMeta {
  sourceCaseId?: string;
  year?: number;
  country?: string;
  sources?: CaseSourceLink[];
  trickOriginNote?: string;
}

export type CaseGenerationMode =
  | 'ai_gemini'
  | 'ai_groq'
  | 'historical_direct'
  | 'offline_fallback';

export interface CaseGenerationMeta {
  mode: CaseGenerationMode;
  verifiedByAi: boolean;
  verifierConclusion: string;
  attempts: number;
  cached: boolean;
  fallbackReason?: string;
  generatedAt: number;
}

export interface GeneratedCase {
  id: string;
  seed: string;
  category: CaseCategory;
  bannerText: string;
  settingLabel: string;
  title: string;
  incidentSummary: string;
  trickId: string;
  trickName: string;
  suspectCount: number;
  difficulty: DifficultyProfile;
  suspects: CaseSuspect[];
  clues: CaseClue[];
  contradictions: string[];
  discussionPrompts: string[];
  solution: CaseSolution;
  historicalMeta?: CaseHistoricalMeta;
  generationMeta: CaseGenerationMeta;
}

export interface CaseVerificationResult {
  passed: boolean;
  predictedCulpritId: string | null;
  hasContradiction: boolean;
  multiplePossibleCulprits: boolean;
  reasoning: string;
}
