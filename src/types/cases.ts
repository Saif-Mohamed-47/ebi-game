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

export interface CaseContradiction {
  id: string;
  suspectId: string;
  claimKey: 'time' | 'place' | 'object' | 'person';
  claimA: string;
  claimB: string;
  probeQuestionA: string;
  probeQuestionB: string;
  refutingClueId: string;
  legacyText?: string;
}

export interface CaseClue {
  id: string;
  round: 1 | 2 | 3;
  title: string;
  description: string;
  isRedHerring: boolean;
  innocentExplanation: string;
  culpritConnection: string;
  decisive?: boolean;
  misleadsSuspectId?: string;
}

export type ForensicTestKind =
  | 'deep_autopsy'
  | 'toxicology'
  | 'trace_evidence'
  | 'tod_refine'
  | 'tool_match';

export interface ForensicBaselineReport {
  examinerName: string;
  causeOfDeath: string;
  timeOfDeath: {
    from: string;
    to: string;
    confidence: 'low' | 'medium' | 'high';
    basis: string;
  };
  injuries: Array<{ id: string; location: string; description: string }>;
  labNotes: Array<{ id: string; sample: string; finding: string; limitation: string }>;
  limitations: string;
  findingMeta: Array<{
    findingId: string;
    consistentSuspectIds: string[];
    misleading?: boolean;
  }>;
}

export interface ForensicTest {
  id: string;
  kind: ForensicTestKind;
  titleAr: string;
  descriptionAr: string;
  questionCost: number;
  resultAr: string;
  consistentSuspectIds: string[];
  supportsClueIds?: string[];
  isDecoy: boolean;
}

export interface CaseForensic {
  baseline: ForensicBaselineReport;
  tests: ForensicTest[];
  truth: {
    trueCause: string;
    trueTimeOfDeath: string;
    fitNote: string;
  };
}

export interface PublicForensicData {
  baseline: Omit<ForensicBaselineReport, 'findingMeta'>;
  tests: Array<Pick<ForensicTest, 'id' | 'kind' | 'titleAr' | 'descriptionAr' | 'questionCost'>>;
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

export interface CaseGenDiagnostic {
  attempt: number;
  provider: string;
  model?: string;
  durationMs: number;
  generationMs?: number;
  verificationMs?: number;
  outputChars?: number;
  failureKind?: string;
  statusCode?: number;
  hardFailures: string[];
  softWarnings: string[];
  verifier?: {
    culpritMatched: boolean;
    holes: number;
    invalidContradictions: number;
    equallyImplicated: number;
  };
}

/** Where a case served by `/api/cases/generate` actually came from. */
export type CaseServedFrom =
  | 'cache'
  | 'warm_pool'
  | 'generated'
  | 'unverified_ai'
  | 'fallback';

export type FallbackReasonCode =
  /** legacy — never emitted */
  | 'client_window_exhausted'
  | 'ip_window_exhausted'
  | 'room_budget_exhausted'
  | 'provider_error'
  | 'deadline'
  | 'structural'
  | 'verifier';

export type CaseVerificationKind = 'ai' | 'structural_only';

export type VerificationSource =
  | 'generated'
  | 'cache_recheck'
  | 'cache_recheck_rejected'
  | 'not_due'
  /** القضية اتسلّمت قبل ما المراجع يشتغل — التحقق جارٍ بعد الرد */
  | 'pending'
  /** legacy — never emitted */
  | 'quota_fallback'
  | 'verifier_unavailable'
  | 'verifier_skipped_deadline'
  | 'verifier_rejected'
  | 'already_verified';

export type RecheckReasonCode =
  | 'provider_unavailable'
  | 'rate_limited'
  | 'rejected'
  | 'unavailable';

export type CaseProvenance = 'ai' | 'fallback' | 'historical';

export interface CaseServerTimings {
  queueMs: number;
  cacheMs: number;
  generationMs: number;
  verificationMs: number;
  lockWaitMs?: number;
  postMs?: number;
  totalMs: number;
}

/** Non-secret measurement metadata returned alongside a generated case. */
export interface CaseServerMeta {
  servedFrom: CaseServedFrom;
  cachedCaseKind?: 'fallback' | 'generated';
  quotaHard?: boolean;
  requestId: string;
  serverTimings: CaseServerTimings;
  deadlineMs: number;
  targetMs?: number;
  budgetMs?: number;
  verifierRan?: boolean;
  verification?: CaseVerificationKind;
  verificationSource?: VerificationSource;
  recheckTrigger?: 'auto' | 'host';
  samplingDue?: boolean;
  caseSeq?: number;
  consecutiveStructural?: number;
  fallbackReason?: FallbackReasonCode;
  capacityReason?: FallbackReasonCode;
  provenance?: CaseProvenance;
  infraRetries?: number;
  attemptKinds?: Array<{ attempt: number; kind: string; statusCode?: number }>;
  effectiveSeed?: string;
  rotated?: boolean;
  recentServeMs?: number;
  crossRoomExcluded?: number;
  crossRoomGuard?: 'ok' | 'timeout' | 'disabled';
}

/** Mutable telemetry sink filled by `generateOrLoadCase` (server only). */
export interface CaseGenTelemetry {
  servedFrom?: CaseServedFrom;
  cachedCaseKind?: 'fallback' | 'generated';
  quotaHard?: boolean;
  fallbackReason?: FallbackReasonCode;
  capacityReason?: FallbackReasonCode;
  provenance?: CaseProvenance;
  verifierRan?: boolean;
  verification?: CaseVerificationKind;
  verificationSource?: VerificationSource;
  cacheMs: number;
  generationMs: number;
  verificationMs: number;
  deadlineMs: number;
  infraRetries?: number;
  attemptKinds?: Array<{ attempt: number; kind: string; statusCode?: number }>;
  effectiveSeed?: string;
  rotated?: boolean;
  recentServeMs?: number;
  crossRoomExcluded?: number;
  crossRoomGuard?: 'ok' | 'timeout' | 'disabled';
}

export interface CaseGenSummary {
  servedFrom: CaseServedFrom;
  verificationSource: VerificationSource;
  verifiedByAi: boolean;
  verifierRan: boolean;
  verifyMs: number;
  crossRoomExcluded: number;
  crossRoomGuard: 'ok' | 'timeout' | 'disabled';
  samplingDue: boolean;
  caseSeq: number;
  requestId: string;
  recheckTrigger?: 'auto' | 'host';
  capacityReason?: FallbackReasonCode;
  provenance?: CaseProvenance;
}

export type PublicCaseMode = 'ai' | 'historical' | 'fallback';

export interface PublicCaseGenerationMeta {
  mode: PublicCaseMode;
  verifiedByAi: boolean;
  verifierConclusion: string;
  attempts: number;
  cached: boolean;
  fallbackReason?: string;
  failureReason?: string;
  caseGen?: CaseGenSummary;
  generatedAt: number;
}

export interface CaseGenerationMeta {
  mode: CaseGenerationMode;
  verifiedByAi: boolean;
  verifierConclusion: string;
  verification?: CaseVerificationKind;
  verifierRan?: boolean;
  caseGen?: CaseGenSummary;
  attempts: number;
  cached: boolean;
  fallbackReason?: string;
  failureReason?: string;
  softWarnings?: string[];
  diagnostics?: CaseGenDiagnostic[];
  infraRetries?: number;
  attemptKinds?: Array<{ attempt: number; kind: string; statusCode?: number }>;
  generatedAt: number;
}

export interface GeneratedCase {
  id: string;
  seed: string;
  category: CaseCategory;
  bannerText: string;
  settingLabel: string;
  title: string;
  victim?: string;
  incidentSummary: string;
  trickId: string;
  trickName: string;
  suspectCount: number;
  difficulty: DifficultyProfile;
  suspects: CaseSuspect[];
  clues: CaseClue[];
  contradictions: CaseContradiction[];
  keyClueId?: string;
  difficultyTag?: 'interrogation_required' | 'clue_deducible';
  forensic?: CaseForensic;
  discussionPrompts: string[];
  solution: CaseSolution;
  historicalMeta?: CaseHistoricalMeta;
  generationMeta: CaseGenerationMeta;
}

export type PublicCaseSuspect = Omit<
  CaseSuspect,
  'isCulprit' | 'telltaleFlaw' | 'secret'
>;

export type PublicCaseClue = Omit<
  CaseClue,
  'isRedHerring' | 'innocentExplanation' | 'culpritConnection' | 'decisive' | 'misleadsSuspectId'
>;

export interface PublicCaseData {
  id: string;
  seed: string;
  category: CaseCategory;
  bannerText: string;
  settingLabel: string;
  title: string;
  victim?: string;
  incidentSummary: string;
  suspectCount: number;
  difficulty: DifficultyProfile;
  difficultyTag?: 'interrogation_required' | 'clue_deducible';
  forensic?: PublicForensicData;
  suspects: PublicCaseSuspect[];
  clues: PublicCaseClue[];
  discussionPrompts: string[];
  generationMeta: PublicCaseGenerationMeta;
}

export interface CaseSuspectReveal {
  id: string;
  isCulprit: boolean;
  telltaleFlaw: string;
  secret: string;
}

export interface CaseClueReveal {
  id: string;
  isRedHerring: boolean;
  innocentExplanation: string;
  culpritConnection: string;
}

export interface CaseRevealPayload {
  caseId: string;
  solution: CaseSolution;
  trickId: string;
  trickName: string;
  contradictions: CaseContradiction[];
  keyClueId?: string;
  forensic?: CaseForensic;
  historicalMeta?: CaseHistoricalMeta;
  verifierConclusion: string;
  suspectsReveal: CaseSuspectReveal[];
  cluesReveal: CaseClueReveal[];
}

export type ClientCaseSuspect = PublicCaseSuspect &
  Partial<Pick<CaseSuspect, 'isCulprit' | 'telltaleFlaw' | 'secret'>>;

export type ClientCaseClue = PublicCaseClue &
  Partial<
    Pick<
      CaseClue,
      'isRedHerring' | 'innocentExplanation' | 'culpritConnection' | 'decisive' | 'misleadsSuspectId'
    >
  >;

export interface ClientCaseData extends Omit<PublicCaseData, 'suspects' | 'clues'> {
  suspects: ClientCaseSuspect[];
  clues: ClientCaseClue[];
  trickId?: string;
  trickName?: string;
  contradictions?: CaseContradiction[];
  keyClueId?: string;
  forensic?: PublicForensicData | CaseForensic;
  solution?: CaseSolution;
  historicalMeta?: CaseHistoricalMeta;
}

export interface CaseVerificationResult {
  culpritId: string | null;
  evidenceClueIds: string[];
  logicalHoles: Array<{ where: string; what: string }>;
  invalidContradictionIds: string[];
  equallyImplicatedInnocentIds: string[];
  requiresInterrogation: boolean;
  forensicNarrowsToSingleSuspect: boolean;
  forensicConsistent: boolean;
  reasoning: string;
}
