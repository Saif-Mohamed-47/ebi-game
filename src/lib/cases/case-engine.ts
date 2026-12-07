import { buildFallbackCase } from '@/data/fallback-cases';
import {
  addToWarmPool,
  buildCaseCacheKey,
  checkAndConsumeAiQuota,
  getSharedCachedCase,
  setSharedCachedCase,
  takeFromWarmPool,
} from '@/lib/cache/case-cache';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';
import {
  decideCaseAcceptance,
  type CaseVerifierVerdict,
} from '@/lib/cases/case-acceptance';
import {
  buildFictionalCasePrompt,
  buildHistoricalAdaptationPrompt,
  buildInspiredCasePrompt,
  buildTargetedRepairPrompt,
  buildVerificationUserPrompt,
  EBI_CASE_SYSTEM_PROMPT,
  EBI_VERIFIER_SYSTEM_PROMPT,
} from '@/lib/cases/case-prompts';
import { normalizeCaseShape } from '@/lib/cases/case-shape';
import {
  buildOfflineForensic,
  composeForensicNarrative,
} from '@/lib/cases/forensic-builder';
import {
  applyVerificationMeta,
  canStartSecondAttempt,
  planCaseGenBudget,
  resolveCacheRecheckDecision,
  shouldRunVerifier,
} from '@/lib/cases/case-budget';
import {
  collectStructuredFieldErrors,
  createSeededRng,
  generateSeededSuspectAvatar,
  padMissingSuspect,
  repairAiCandidate,
  validateCaseForensic,
  validateGeneratedCaseStructure,
  validateGeneratedCaseStructureTiered,
} from '@/lib/cases/case-validator';
import { clampSuspectCount, computeDifficultyProfile } from '@/lib/difficulty';
import { toFriendlyArabicAiError } from '@/lib/security/error-messages';
import {
  callLlmJson,
  getAvailableProviders,
  type AiAttemptDiagnostic,
  type AiFailureKind,
  type LlmJsonCallOptions,
  type LlmJsonCallResult,
} from '@/lib/llm/provider';
import type {
  CaseClue,
  CaseContradiction,
  CaseForensic,
  CaseGenDiagnostic,
  CaseGenTelemetry,
  CaseSuspect,
  GeneratedCase,
  HistoricalCaseRecord,
  RecheckReasonCode,
  VerificationSource,
} from '@/types/cases';
import type { CaseCategory, EgyptianSetting } from '@/types/game';

export type LlmCaller = <T>(
  options: LlmJsonCallOptions,
) => Promise<LlmJsonCallResult<T>>;

interface RawAiCasePayload {
  settingLabel?: string;
  title?: string;
  victim?: string;
  incidentSummary?: string;
  trickName?: string;
  suspects?: Array<{
    id?: string;
    name?: string;
    role?: string;
    personality?: string;
    alibi?: string;
    motive?: string;
    secret?: string;
    isCulprit?: boolean;
    telltaleFlaw?: string;
  }>;
  clues?: Array<{
    id?: string;
    round?: number;
    title?: string;
    description?: string;
    isRedHerring?: boolean;
    decisive?: boolean;
    misleadsSuspectId?: string;
    innocentExplanation?: string;
    culpritConnection?: string;
  }>;
  keyClueId?: string;
  contradictions?: Array<string | Partial<CaseContradiction>>;
  forensic?: CaseForensic;
  discussionPrompts?: string[];
  commonMistakes?: string;
  solution?: {
    culpritId?: string;
    culpritName?: string;
    timeline?: string[];
    howItWasDone?: string;
    keyCluesUsed?: string[];
    commonMistakes?: string;
    trickExplanation?: string;
  };
}

interface RawVerifierPayload {
  culpritId?: string | null;
  evidenceClueIds?: string[];
  logicalHoles?: Array<{ where?: string; what?: string }>;
  invalidContradictionIds?: string[];
  equallyImplicatedInnocentIds?: string[];
  requiresInterrogation?: boolean;
  forensicNarrowsToSingleSuspect?: boolean;
  forensicConsistent?: boolean;
  reasoning?: string;
}

const MAX_GENERATION_ATTEMPTS = 2;
const MAX_INFRA_RETRIES = 2;
/** Strict server-side budget for one `/api/cases/generate` request (Decision 1). */
export const CASE_GEN_DEADLINE_MS = 38_000;
const MIN_REMAINING_FOR_CALL_MS = 6_000;
const GENERATOR_TIMEOUT_CAP_MS = 22_000;
const VERIFIER_TIMEOUT_CAP_MS = 10_000;

function classifyProviderErrorKind(
  rawErr: string,
  lastDiag?: AiAttemptDiagnostic,
): AiFailureKind {
  if (lastDiag?.failureKind && lastDiag.failureKind !== 'ok') {
    return lastDiag.failureKind;
  }
  if (/MAX_TOKENS|truncated/i.test(rawErr)) return 'truncated_output';
  if (/429|rate limit|quota/i.test(rawErr)) return '429_rate_limit';
  if (/timed out|timeout|aborted|deadline/i.test(rawErr)) return 'timeout';
  if (/JSON/i.test(rawErr)) return 'invalid_json';
  if (/HTTP \d+/i.test(rawErr)) return 'http_error';
  return 'network_error';
}

/** Absolute generation budget for a given suspect count via `planCaseGenBudget`. */
export function getCaseGenDeadlineMs(suspectCount: number): number {
  return planCaseGenBudget(suspectCount).deadlineMs;
}

const DEADLINE_ABORT_MESSAGE = 'casegen request deadline reached (timed out)';

/**
 * Resolves/rejects with `promise`, but rejects immediately once `signal` aborts.
 * The same signal is forwarded to the provider so the underlying fetch is really cancelled.
 */
function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new Error(DEADLINE_ABORT_MESSAGE));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(DEADLINE_ABORT_MESSAGE));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

const HISTORICAL_VICTIM_LABELS: Record<string, string> = {
  'IN-02': 'ضحية مجهولة الهوية في سيارة فؤاد',
  'IN-03': 'زوجة رضا صاحب المصنع',
  'IN-04': 'الدائن نبيل',
  'IN-05': 'السيدات ضحايا الاحتيال',
  'IN-06': 'العالم جامع التحف',
  'IN-08': 'التاجر وزوجته',
  'IN-10': 'المستكشفون ومشترو المخطوطات',
};

function inferVictimFromSummary(summary: string): string | undefined {
  if (!summary) return undefined;
  const titledMatch = summary.match(
    /(?:الحاج|المعلم|الدكتور|د\.|الأستاذ|المهندس|الرسام|العروسة|العمدة|الشيخ|رجل الأعمال)\s+["«]?([\u0600-\u06FF]+(?:\s+[\u0600-\u06FF]+)?)["»]?/,
  );
  if (titledMatch) {
    return titledMatch[0].replace(/["«»]/g, '').trim();
  }
  const quotedMatch = summary.match(/["«]([\u0600-\u06FF\s]{3,32})["»]/);
  return quotedMatch ? quotedMatch[1].trim() : undefined;
}

function normalizeClues(rawClues: RawAiCasePayload['clues']): CaseClue[] {
  return (rawClues ?? []).map((c, idx) => {
    const r = c.round === 2 ? 2 : c.round === 3 ? 3 : 1;
    return {
      id: c.id?.trim() || `c${idx + 1}`,
      round: r,
      title: c.title?.trim() || `دليل رقم ${idx + 1}`,
      description: c.description?.trim() || '',
      isRedHerring: Boolean(c.isRedHerring),
      ...(c.decisive !== undefined ? { decisive: Boolean(c.decisive) } : {}),
      ...(c.misleadsSuspectId?.trim()
        ? { misleadsSuspectId: c.misleadsSuspectId.trim() }
        : {}),
      innocentExplanation:
        c.innocentExplanation?.trim() || 'ممكن يتفسر بشكل بريء كصدفة عادية.',
      culpritConnection:
        c.culpritConnection?.trim() || 'يرتبط بتسلسل الأحداث وقت الواقعة.',
    };
  });
}

function sanitizePublicSuspectName(rawName: string): string {
  return rawName
    .replace(/\((?:المتهم الرئيسي|الجاني|البريء|المشتبه الرئيسي)[^)]*\)/gi, '')
    .trim();
}

function normalizeSuspects(
  rawSuspects: RawAiCasePayload['suspects'],
  seed: string,
): CaseSuspect[] {
  return (rawSuspects ?? []).map((s, idx) => {
    const id = s.id?.trim() || `s${idx + 1}`;
    const cleanName = sanitizePublicSuspectName(
      s.name?.trim() || `مشتبه فيه ${idx + 1}`,
    );
    return {
      id,
      name: cleanName || `مشتبه فيه ${idx + 1}`,
      role: s.role?.trim() || '',
      personality: s.personality?.trim() || '',
      alibi: s.alibi?.trim() || '',
      motive: s.motive?.trim() || '',
      secret: s.secret?.trim() || 'يخفي تفصيلة شخصية محرجة.',
      isCulprit: Boolean(s.isCulprit),
      telltaleFlaw: s.telltaleFlaw?.trim() || 'توتر واضح أثناء الأسئلة.',
      avatar: generateSeededSuspectAvatar(
        `${seed}:${id}`,
        cleanName,
        s.role?.trim(),
      ),
    };
  });
}

/**
 * Runs a separate AI verification pass that receives ONLY evidence and suspect profiles
 * (with solution/isCulprit stripped) and confirms the evidence leads uniquely to the intended culprit.
 */
export async function verifyCaseWithAi(
  candidate: GeneratedCase,
  llmCaller: LlmCaller = callLlmJson,
  timeoutMs: number = VERIFIER_TIMEOUT_CAP_MS,
  deadline?: {
    deadlineAt?: number;
    signal?: AbortSignal;
    diagnosticsOut?: AiAttemptDiagnostic[];
  },
): Promise<CaseVerifierVerdict> {
  const { data } = await withAbort(
    llmCaller<RawVerifierPayload>({
      systemPrompt: EBI_VERIFIER_SYSTEM_PROMPT,
      userPrompt: buildVerificationUserPrompt(candidate),
      temperature: 0,
      maxTokens: 1600,
      timeoutMs,
      maxRetries: 0,
      maxModelFallbacks: 1,
      ...(deadline?.deadlineAt !== undefined ? { deadlineAt: deadline.deadlineAt } : {}),
      ...(deadline?.signal ? { signal: deadline.signal } : {}),
      ...(deadline?.diagnosticsOut ? { diagnosticsOut: deadline.diagnosticsOut } : {}),
    }),
    deadline?.signal,
  );

  const culpritId = data.culpritId?.trim() || null;
  const evidenceClueIds = Array.isArray(data.evidenceClueIds)
    ? data.evidenceClueIds.map((id) => String(id).trim()).filter(Boolean)
    : [];
  const logicalHoles = Array.isArray(data.logicalHoles)
    ? data.logicalHoles
        .filter((h) => h && (h.where || h.what))
        .map((h) => ({
          where: String(h.where ?? '').trim(),
          what: String(h.what ?? '').trim(),
        }))
    : [];
  const invalidContradictionIds = Array.isArray(data.invalidContradictionIds)
    ? data.invalidContradictionIds
        .map((id) => String(id).trim())
        .filter(Boolean)
    : [];
  const equallyImplicatedInnocentIds = Array.isArray(
    data.equallyImplicatedInnocentIds,
  )
    ? data.equallyImplicatedInnocentIds
        .map((id) => String(id).trim())
        .filter(Boolean)
    : [];
  const requiresInterrogation =
    typeof data.requiresInterrogation === 'boolean'
      ? data.requiresInterrogation
      : candidate.difficultyTag === 'clue_deducible';
  const reasoning = data.reasoning?.trim() || 'تم فحص التناسق المنطقي للأدلة.';

  return {
    culpritId,
    evidenceClueIds,
    logicalHoles,
    invalidContradictionIds,
    equallyImplicatedInnocentIds,
    requiresInterrogation,
    forensicNarrowsToSingleSuspect: Boolean(data.forensicNarrowsToSingleSuspect),
    forensicConsistent:
      typeof data.forensicConsistent === 'boolean' ? data.forensicConsistent : true,
    reasoning,
  };
}

interface HistoricalAlibiTemplate {
  locationLabel: string;
  claimedWindow: string;
  alibiText: string;
  innocentFollowupClue: string;
  culpritContradictionClue: string;
  witnessName: string;
  witnessRole: string;
}

const HISTORICAL_ALIBI_TEMPLATES: HistoricalAlibiTemplate[] = [
  {
    locationLabel: 'المخزن الشرقي بالسوق',
    claimedWindow: 'من الساعة 9:30 لحد 11:30 بالليل',
    alibiText:
      'كنت في المخزن الشرقي بالسوق برتب الدفاتر وجرد البضاعة من الساعة 9:30 لحد 11:30 بالليل، وما اتحركتش ناحية موقع الواقعة.',
    innocentFollowupClue:
      'أمين العهدة في السوق أكد إنه شاف أنوار المخزن الشرقي مفتوحة في الفترة دي وصوت ترتيب الصناديق.',
    culpritContradictionClue:
      'سجل الدخول والخروج في السوق أثبت إن اللي وقع باسم المخزن الشرقي استلم المفتاح 9:35 بس الباب اتقفل من بره 10:05 لحد 10:55، على عكس كلام بقائه طول الليل.',
    witnessName: 'محمود العطار',
    witnessRole: 'حارس بوابة السوق المسائي',
  },
  {
    locationLabel: 'مقهى الميدان القديم',
    claimedWindow: 'من الساعة 9:00 لحد 11:15 مساءً',
    alibiText:
      'كنت قاعد في مقهى الميدان القديم بشرب شاي وبقرا الجرايد من الساعة 9:00 لحد 11:15 مساءً مع معارف من الحي.',
    innocentFollowupClue:
      'القهوجي افتكر إن أحد المعارف دفع حساب كوبايتين شاي وفضل على الرصيف وسط الزبائن.',
    culpritContradictionClue:
      'صاحب المقهى أكد إن الترابيزة اللي في الركن فضيت لمدة 45 دقيقة في نص الليل بحجة مكالمة مستعجلة، عكس رواية الجلوس المتواصل حتى 11:15.',
    witnessName: 'سعيد الدمنهوري',
    witnessRole: 'معلم مقهى الميدان',
  },
  {
    locationLabel: 'مكتب التوثيق والأوراق بالحي',
    claimedWindow: 'من الساعة 8:45 لحد 10:45 مساءً',
    alibiText:
      'كنت في مكتب التوثيق بالأوراق المالية براجع إيصالات الشهر من الساعة 8:45 لحد 10:45 مساءً، ومفيش حاجة طلعتني بره.',
    innocentFollowupClue:
      'كاتب الأرشيف سمع خطوات هادية جوه المكتب لحد قرب نهاية المساء بدون أي حركة على السلم.',
    culpritContradictionClue:
      'حبر الختم الزمني على آخر ورقة في مكتب التوثيق نشف الساعة 9:20، والشباك الخلفي اتفتح بعديها مباشرة ناحية الزقاق المؤدي للواقعة.',
    witnessName: 'فريد الحلواني',
    witnessRole: 'بواب مبنى المكاتب',
  },
  {
    locationLabel: 'ورشة التجليد والصيانة بالشارع الخلفي',
    claimedWindow: 'من الساعة 9:15 لحد منتصف الليل',
    alibiText:
      'كنت في ورشة الصيانة بالشارع الخلفي بصلّح شنطة ودفاتر قديمة من الساعة 9:15 لحد منتصف الليل، وإيدي كانت في الشغل.',
    innocentFollowupClue:
      'مساعد الورشة لقى أداة الصيانة محطوطة في مكانها الطبيعي على الترابيزة من بدري.',
    culpritContradictionClue:
      'مفتاح عداد الورشة كان مفصول من الساعة 10:00 لـ 10:40، وجارة الدور الأرضي شافت ظل شخص خارج بسرعة ناحية الشارع الرئيسي.',
    witnessName: 'نجوى السويفي',
    witnessRole: 'خياطة بالدور الأرضي',
  },
  {
    locationLabel: 'رصيف المحطة القديمة',
    claimedWindow: 'من الساعة 9:00 لحد 11:00 بالليل',
    alibiText:
      'كنت مستني طرد مهم على رصيف المحطة القديمة من الساعة 9:00 لحد 11:00 بالليل بسبب تأخر العربية.',
    innocentFollowupClue:
      'موظف التذاكر لمح حد شبه الوصف واقف بعيد عند كشك الأمانات في الميعاد المحدد.',
    culpritContradictionClue:
      'دفتر الأمانات في المحطة سجل إن الطرد اتسلم الساعة 9:25 مش 11:00، يعني كان فيه أكتر من ساعة كاملة غير مبررة.',
    witnessName: 'رأفت الطوخي',
    witnessRole: 'موظف كشك المحطة',
  },
  {
    locationLabel: 'منزل العائلة بالناحية البحرية',
    claimedWindow: 'من الساعة 8:30 لحد 11:30 مساءً',
    alibiText:
      'كنت في البيت في الناحية البحرية براجع فواتير البيت وما خرجتش من الباب من الساعة 8:30 لحد 11:30 مساءً.',
    innocentFollowupClue:
      'بواب العمارة لاحظ إن لمبة الصالون في الشقة البحرية فضلت منورة جزء كبير من السهرة.',
    culpritContradictionClue:
      'جارة العمارة لاحظت إن البوابة الحديد الخلفية اتقفلت بتكة غير معتادة الساعة 10:15 وعليها أثر طين حديث من شارع الواقعة.',
    witnessName: 'سعاد المليجي',
    witnessRole: 'جارة بالعمارة المقابلة',
  },
  {
    locationLabel: 'صيدلية الناصية القريبة',
    claimedWindow: 'من الساعة 9:30 لحد 10:50 مساءً',
    alibiText:
      'كنت عند صيدلية الناصية بجيب دواء ومستلزمات طبية ومستني التركيبة من 9:30 لـ 10:50 مساءً.',
    innocentFollowupClue:
      'دفتر الصيدلية سجل صرف وصفة عادية بدون استعجال في بداية الفترة المسائية.',
    culpritContradictionClue:
      'الصيدلي المناوب أكد إن الشخص اللي جه عنده ساب التذكرة وخرج الساعة 9:45 مستعجل وما استناش التركيبة لحد 10:50.',
    witnessName: 'د. حاتم الشربيني',
    witnessRole: 'صيدلي المناوبة المسائية',
  },
  {
    locationLabel: 'دكان البقالة والمخزن الغربي',
    claimedWindow: 'من الساعة 9:10 لحد 11:20 مساءً',
    alibiText:
      'كنت في دكان الناصية الغربي بخلّص حساب قديم مع التاجر من الساعة 9:10 لحد 11:20 مساءً.',
    innocentFollowupClue:
      'صاحب الدكان ذكر إن الحساب اتراجع بهدوء على نور الفانوس الخارجي.',
    culpritContradictionClue:
      'فواتير الدكان بتقول إن المحل قفل مصاريعه الساعة 9:50 مش 11:20، يعني فيه فترة طويلة بعد القفل بلا شاهد.',
    witnessName: 'الحاج بيومي النشار',
    witnessRole: 'تاجر بقالة بالشارع الغربي',
  },
  {
    locationLabel: 'ساحة المسجد والميدان الشرقي',
    claimedWindow: 'من الساعة 9:00 لحد 11:00 مساءً',
    alibiText:
      'كنت واقف مع معارف في الساحة الشرقية بنتناقش في أوضاع السوق من 9:00 لـ 11:00 مساءً.',
    innocentFollowupClue:
      'أحد جيران الساحة افتكر وجود نقاش مفتوح عن أسعار التجارة في أول السهرة.',
    culpritContradictionClue:
      'عامل النظافة بالساحة أكد إن الناس اتفرقت الساعة 9:40 بالظبط وإن طرف الحديث انسحب بسرعة ناحية الحارة الخلفية.',
    witnessName: 'عم عباس الدسوقي',
    witnessRole: 'خادم ساحة الحي',
  },
  {
    locationLabel: 'مكتب السمسرة العقارية بالشارع الرئيسي',
    claimedWindow: 'من الساعة 9:20 لحد 11:40 مساءً',
    alibiText:
      'كنت في مكتب السمسرة بالشارع الرئيسي براجع خرائط وعقود إيجار من 9:20 لـ 11:40 مساءً.',
    innocentFollowupClue:
      'ظرف مغلق عليه ختم المكتب اتلقى فوق الترابيزة بنفس تاريخ الأمسية.',
    culpritContradictionClue:
      'المفتاح الماستر لمكتب السمسرة رجع للبواب الساعة 10:00 قبل نهاية السهرة بساعة و40 دقيقة، عكس ما اتقال.',
    witnessName: 'الأستاذ تامر البهنساوي',
    witnessRole: 'محصل إيجارات الممر',
  },
  {
    locationLabel: 'مكتبة الصحف والأوراق بالعمارة المجاورة',
    claimedWindow: 'من الساعة 8:50 لحد 10:40 مساءً',
    alibiText:
      'كنت في مكتبة الأوراق المجاورة بفرز مجلات ومطبوعات قديمة من 8:50 لـ 10:40 مساءً.',
    innocentFollowupClue:
      'بائع الكتب قال إنه شاف كراسة ملاحظات مرمية على الرف من أول السهرة.',
    culpritContradictionClue:
      'تاجر المكتبة قفل الباب الساعة 9:35 عشان ظرف عائلي وما فضلش حد جوه لحد 10:40.',
    witnessName: 'أشرف القباري',
    witnessRole: 'صاحب مكتبة الجرايد',
  },
  {
    locationLabel: 'حديقة المرسى القريبة',
    claimedWindow: 'من الساعة 9:30 لحد 11:10 مساءً',
    alibiText:
      'كنت بتمشى في ممر حديقة المرسى القريبة بهوّي على نفسي من 9:30 لـ 11:10 مساءً وما عدّيتش على مكان الحادثة.',
    innocentFollowupClue:
      'بائع الذرة على المرسى شاف كذا زائر ماشيين على الكورنيش في بداية السهرة.',
    culpritContradictionClue:
      'تذكرة دخول مرسى الزوارق كانت مختومة بالخروج المبكر الساعة 10:00 ومفيش إثبات وجود بعديها في الحديقة.',
    witnessName: 'الأسطى طه المراكبي',
    witnessRole: 'مراقب رصيف المرسى',
  },
];

function buildHistoricalWitnessClues(params: {
  record: HistoricalCaseRecord;
  suspects: CaseSuspect[];
  culprit: CaseSuspect;
  culpritAlibiTemplate: HistoricalAlibiTemplate;
  innocentAlibiTemplates: Map<string, HistoricalAlibiTemplate>;
  desiredCount: number;
  rng: () => number;
}): CaseClue[] {
  const {
    record,
    suspects,
    culprit,
    culpritAlibiTemplate,
    innocentAlibiTemplates,
    desiredCount,
    rng,
  } = params;

  const clues: CaseClue[] = [];
  const usedKeys = new Set<string>();

  const pushClue = (item: Omit<CaseClue, 'id'>) => {
    const key = item.description.trim();
    if (!key || usedKeys.has(key)) return;
    usedKeys.add(key);
    clues.push({
      ...item,
      id: `c${clues.length + 1}`,
    });
  };

  // 1) Core archival clues directly from record.clues_ar
  const baseTitles = [
    'التقرير الميداني الأول في الملف',
    'المعاينة المادية لمسرح الواقعة',
    'الشهادة الزمنية الموثّقة',
    'الفحص الفني في السجلات',
  ];
  record.clues_ar.forEach((text, idx) => {
    pushClue({
      round: idx < 2 ? 1 : idx === 2 ? 2 : 3,
      title: baseTitles[idx] ?? `وقائع الأرشيف #${idx + 1}`,
      description: text,
      isRedHerring: false,
      innocentExplanation:
        'في التحقيق الأولي، الدفاع حاول يفسّر النقطة دي كصدفة أو ملابسة غير حاسمة.',
      culpritConnection: `يرتبط مباشرة بكشف الواقعة (${record.trick_ar}).`,
    });
  });

  // 2) Crucial clue exposing the subtle contradiction ONLY in the culprit's alibi location/time
  pushClue({
    round: 2,
    title: `فحص توقيت ${culpritAlibiTemplate.locationLabel}`,
    description: `شهادة ${culpritAlibiTemplate.witnessName} (${culpritAlibiTemplate.witnessRole}): ${culpritAlibiTemplate.culpritContradictionClue}`,
    isRedHerring: false,
    innocentExplanation:
      'ربما يكون الشخص نسي الساعة بالظبط أو خلط بين معاد الخروج ومعاد تاني.',
    culpritConnection: `يناقض رواية ${culprit.name} (${culprit.role}) اللي أكد بقاءه في ${culpritAlibiTemplate.locationLabel} ${culpritAlibiTemplate.claimedWindow}.`,
  });

  // 3) Named-witness red herring clues pointing plausibly toward 1-2 innocent suspects so culprit isn't obvious
  const innocents = suspects.filter((s) => s.id !== culprit.id);
  const redHerringWitnesses = [
    { name: 'الأستاذ صبحي الفقي', role: 'محصل إيجارات قديم بالحي' },
    { name: 'الست هناء الجوهري', role: 'خياطة ومراقبة لحركة الشارع' },
    { name: 'الأستاذ عاطف البربري', role: 'بائع جرائد على ناصية الميدان' },
  ];

  for (let i = 0; i < Math.min(2, innocents.length); i += 1) {
    if (clues.length >= desiredCount) break;
    const inn = innocents[i];
    const innTemplate = innocentAlibiTemplates.get(inn.id);
    const rw = redHerringWitnesses[i % redHerringWitnesses.length];
    pushClue({
      round: i === 0 ? 1 : 2,
      title: `ملاحظة حول تحركات ${inn.name}`,
      description: `شهادة ${rw.name} (${rw.role}): لاحظت إن ${inn.name} (${inn.role}) كان متوتر قبل الواقعة بسبب (${inn.motive}) وكان قريب من ${innTemplate?.locationLabel ?? 'المنطقة'} في بداية السهرة.`,
      isRedHerring: true,
      innocentExplanation:
        'وجود دافع وخروج في بداية السهرة لا يكفي للإدانة لأن توقيته سليم وشهادته متطابقة.',
      culpritConnection:
        'دليل مضلل يشتت الانتباه ناحية مشتبه بريء له دافع مالي واضح لكنه ما كانش في موقع الجريمة وقت التنفيذ.',
    });
  }

  // 4) Additional forensic / witness / archival context clues until minRequiredClues is met
  const extraCluesPool: Array<Omit<CaseClue, 'id'>> = [
    {
      round: 1,
      title: `سياق الحيلة (${record.trick_ar})`,
      description: `التحليل المبدئي لمسرح الحادثة في ${record.country} (${record.year}) بيوضح إن التنفيذ اعتمد على أسلوب "${record.trick_ar}" واستغلال الثقة أو انشغال الشهود.`,
      isRedHerring: false,
      innocentExplanation:
        'التنفيذ البسيط في ظاهره خلى كذا حد يشتبه في ظروف الحادثة قبل التدقيق.',
      culpritConnection: `يوضح طبيعة التنفيذ المنسوب للجاني حسب ملف عام ${record.year}.`,
    },
    {
      round: 2,
      title: 'مراجعة دفاتر الحسابات والمعاملات',
      description: `شهادة الأستاذ مرسي الغندور (مراجع دفاتر محلي): فحص المعاملات الأخيرة أظهر تراكم ضغوط مالية على أكتر من طرف في الدائرة القريبة من الضحية قبل واقعة ${record.year}.`,
      isRedHerring: true,
      innocentExplanation:
        'أكثر من مشتبه فيه عنده حسابات متأخرة، وده لوحده مش دليل إدانة.',
      culpritConnection:
        'يفسّر وجود دوافع متعددة بين المشتبه فيهم ويرجع المحقق للاعتماد على التناقض الزمني.',
    },
    {
      round: 3,
      title: 'تطابق المسافات ومسار الحركة',
      description: `معاينة العم حسنين الساعاتي (خبير طرق بالمنطقة): المسافة بين مسرح الواقعة والمواقع القريبة بتستلزم غياب لا يقل عن 35 دقيقة، وهو ما لا ينطبق على من ثبت بقاؤهم بمشاهدات كاملة.`,
      isRedHerring: false,
      innocentExplanation: 'أي مشوار سريع جانبي ممكن يشبه التحرك المريب لو ما اتقاسش بالوقت.',
      culpritConnection: `يُضيّق الدائرة على من ظهرت فجوة 35–45 دقيقة في توقيت وجوده الفعلي.`,
    },
    {
      round: 3,
      title: 'تقرير المعاينة التكميلي للأدوات',
      description: `شهادة الأسطى رجب الحداد (فني أقفال وأدوات): آثار التنفيذ في واقعة "${record.category}" بتشير إن الفاعل اتصرف بهدوء ومن غير ارتجال عشوائي أو كسر عنيف غير مبرر.`,
      isRedHerring: false,
      innocentExplanation: 'الهدوء الظاهري ساعات بيخلي القريبين يستبعدوا الجاني في البداية.',
      culpritConnection: `يتوافق مع الأسلوب المدروس الموصوف في ملف الواقعة.`,
    },
    {
      round: 1,
      title: 'ملاحظات الجيران على الإضاءة والحركة',
      description:
        'شهادة أم إبراهيم الخبازة (جارة الشارع الخلفي): الشارع فضل شبه فاضي في نص السهرة ما عدا خطوات سريعة لشخص متلثم أو متسربل بمعطف غامق مش باينة ملامحه.',
      isRedHerring: false,
      innocentExplanation: 'ممكن يكون عابر سبيل ما يخصش القضية.',
      culpritConnection: 'يدعم وجود ثغرة زمنية لدى صاحب الرواية المتعارضة.',
    },
    {
      round: 2,
      title: 'توثيق شهادة الحاضرين الأبرياء',
      description:
        'شهادة الأستاذ وجيه القوصي (كاتب محكمة سابق): أقوال باقي الحاضرين عن مواقعهم البعيدة تطابقت مع العلامات الزمنية للشارع دون فجوات مريبة.',
      isRedHerring: false,
      innocentExplanation: 'الاتساق مع الزمن العام ينفي التواجد في لحظة التنفيذ.',
      culpritConnection: 'يعزل رواية الجاني الوحيد اللي فيه ثغرة زمنية متناقضة.',
    },
  ];

  // Deterministic order of extra clues
  const shuffledExtras = [...extraCluesPool].sort(() => rng() - 0.5);
  for (const extra of shuffledExtras) {
    if (clues.length >= desiredCount) break;
    pushClue(extra);
  }

  // Ensure at least 2 round-1 clues and non-empty round distribution
  if (clues.filter((c) => c.round === 1).length < 2 && clues.length >= 2) {
    clues[0].round = 1;
    clues[1].round = 1;
  }
  if (clues.filter((c) => c.round === 3).length === 0 && clues.length >= 5) {
    clues[clues.length - 1].round = 3;
  }

  return clues;
}

/**
 * Deterministic offline adapter for verified historical cases from the archive.
 * Preserves the exact summary, clues, resolution, trick, and sources from the file
 * while building a suspect cast of `suspectCount` fictionalized characters with distinct
 * victim relationships, alibi locations, motives, and one subtle culprit-only alibi contradiction.
 */
export function adaptHistoricalCaseOffline(params: {
  record: HistoricalCaseRecord;
  seed: string;
  suspectCount: number;
  fallbackReason?: string;
}): GeneratedCase {
  const targetCount = clampSuspectCount(params.suspectCount);
  const difficulty = computeDifficultyProfile(targetCount);
  const requiredMinClues = Math.max(5, targetCount - 2);
  const desiredCluesCount = Math.max(
    requiredMinClues,
    Math.min(12, difficulty.cluesCount),
  );
  const rng = createSeededRng(`${params.seed}:${params.record.id}`);

  // Clean two-part Arabic names guaranteed unique & non-colliding with historical summaries
  const firstNamesPool = [
    'كامل',
    'بدير',
    'سراج',
    'حسني',
    'عزت',
    'شوقي',
    'إيهاب',
    'مختار',
    'زهير',
    'ناجي',
    'عطية',
    'فهمي',
  ];

  const lastNamesPool = [
    'المنياوي',
    'الشامي',
    'النجار',
    'القاضي',
    'الرفاعي',
    'الديب',
    'البنا',
    'الحداد',
    'الخطيب',
    'السيد',
    'الشهابي',
    'الوكيل',
  ];

  const rolesPool = [
    'شريك تجاري قديم للضحية',
    'جار مباشر من المبنى المقابل',
    'موظف حسابات قريب من الضحية',
    'تاجر منافس للضحية في السوق',
    'خبير فني استعان به الضحية',
    'حارس ليلي لبوابة المكان',
    'مقرض أموال ودائن للضحية',
    'صديق دراسة قديم للضحية',
    'مندوب توصيل اعتاد زيارة الضحية',
    'قريب من العائلة ووكيل معاملات',
    'كاتب عقود ومحرّر أوراق للضحية',
    'مشرف صيانة للمبنى منذ سنوات',
  ];

  const personalitiesPool = [
    'هادئ وحريص جداً في كلامه وبيوزن الألفاظ.',
    'متوتر من جو التحقيق وبيركز في أدق التفاصيل.',
    'واثق من نفسه وبيرد باختصار وحسم رسمي.',
    'دقيق الملاحظة وبيتكلم بحذر شديد ونبرة باردة.',
    'مندفع أحياناً لكنه بيحاول يبان متعاون وبسيط.',
    'دبلوماسي ولطيف وبيتكلم بنبرة هادية متزنة.',
  ];

  const motivesPool = [
    'خلاف قديم على حسابات وشراكة مؤجلة مع الضحية.',
    'مديونية متأخرة وضغط مالي حاد خلال الفترة الأخيرة.',
    'منافسة شرسة على نفس الزبائن والعقود في السوق.',
    'خوف من انكشاف معاملة قديمة مسجلة في أوراق الضحية.',
    'وعد مؤجل بمكافأة أو عمولة كبيرة ما اتسلمتش.',
    'نزاع على ميراث أو مستندات مالية مؤمّن عليها.',
    'غضب من فسخ اتفاق عمل مفاجئ بدون تعويض.',
    'رغبة في الاستحواذ على أصل أو صفقة معطّلة.',
    'رفض الضحية تجديد كفالة مالية مستعجلة.',
    'تسوية خسارة سابقة تحمّلها لوحده دون باقي الشركاء.',
    'تضارب مصالح على موقع إداري ومورد دخل ثابت.',
    'تهديد بكشف سر مهني قديم يضر سمعته في الحي.',
  ];

  const nameOffset = Math.floor(rng() * firstNamesPool.length);
  const roleOffset = Math.floor(rng() * rolesPool.length);
  const alibiOffset = Math.floor(rng() * HISTORICAL_ALIBI_TEMPLATES.length);
  const motiveOffset = Math.floor(rng() * motivesPool.length);

  // Pick a random index for culprit position, keeping every public field style identical
  const culpritSlot = Math.floor(rng() * targetCount);
  const suspects: CaseSuspect[] = [];
  let culprit: CaseSuspect | null = null;
  let culpritAlibiTemplate: HistoricalAlibiTemplate =
    HISTORICAL_ALIBI_TEMPLATES[0];
  const innocentAlibiTemplates = new Map<string, HistoricalAlibiTemplate>();

  for (let i = 0; i < targetCount; i += 1) {
    const id = `s${i + 1}`;
    const isCulprit = i === culpritSlot;
    const fName = firstNamesPool[(nameOffset + i) % firstNamesPool.length];
    const lName = lastNamesPool[(nameOffset + i * 5) % lastNamesPool.length];
    const fullName = `${fName} ${lName}`;
    const role = rolesPool[(roleOffset + i) % rolesPool.length];
    const alibiTemplate =
      HISTORICAL_ALIBI_TEMPLATES[
        (alibiOffset + i) % HISTORICAL_ALIBI_TEMPLATES.length
      ];
    const motive = motivesPool[(motiveOffset + i) % motivesPool.length];

    const suspectObj: CaseSuspect = {
      id,
      name: fullName,
      role,
      personality:
        personalitiesPool[(i + nameOffset) % personalitiesPool.length],
      alibi: alibiTemplate.alibiText,
      motive,
      secret: isCulprit
        ? `اضطر يسيب ${alibiTemplate.locationLabel} حوالي نص ساعة في نص السهرة وما ذكرش التفصيلة دي في الأول.`
        : `كان عنده شوية تصفية أوراق أو خلاف عادي في ${alibiTemplate.locationLabel} بس شاهد الحي شافه هناك.`,
      isCulprit,
      telltaleFlaw: isCulprit
        ? `توقيت وجوده في ${alibiTemplate.locationLabel} (${alibiTemplate.claimedWindow}) متعارض مع شهادة ${alibiTemplate.witnessName}.`
        : 'كلامه متسق زمنياً مع شهادة الجيران في موقعه رغم وجود دافع ظاهر.',
      avatar: generateSeededSuspectAvatar(
        `${params.seed}:${params.record.id}:${id}`,
        fullName,
        role,
      ),
    };

    if (isCulprit) {
      culprit = suspectObj;
      culpritAlibiTemplate = alibiTemplate;
    } else {
      innocentAlibiTemplates.set(suspectObj.id, alibiTemplate);
    }
    suspects.push(suspectObj);
  }

  suspects.sort(() => rng() - 0.5);
  const resolvedCulprit = culprit ?? suspects[0];

  const clues = buildHistoricalWitnessClues({
    record: params.record,
    suspects,
    culprit: resolvedCulprit,
    culpritAlibiTemplate,
    innocentAlibiTemplates,
    desiredCount: desiredCluesCount,
    rng,
  });

  return normalizeCaseShape({
    id: `HIST-${params.record.id}-${params.seed}`,
    seed: params.seed,
    category: 'real_old',
    bannerText: 'مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة',
    settingLabel: `${params.record.country} (${params.record.year})`,
    title: `ملف أرشيفي (${params.record.year}): ${params.record.category}`,
    victim: HISTORICAL_VICTIM_LABELS[params.record.id],
    incidentSummary: `${params.record.summary_ar} (${params.record.name_note}).`,
    trickId: params.record.trick_id,
    trickName: params.record.trick_ar,
    suspectCount: suspects.length,
    difficulty,
    suspects,
    clues,
    contradictions: [
      `مراجعة التوقيت في ${culpritAlibiTemplate.locationLabel} كشفت غياب فترة حرجة لم يذكرها صاحبها في كلامه الأول.`,
      `حجة الغياب في الواقعة ما صمدتش قدام تطابق السجلات والمشاهدات الموثّقة في ملف عام ${params.record.year}.`,
    ] as unknown as GeneratedCase['contradictions'],
    discussionPrompts: [
      'إيه التناقض الزمني اللي كشفته شهادة الشهود مقارنة بحجة غياب المشتبه فيهم؟',
      'مين كان عنده فرصة حقيقية يسيب مكانه المعلن في نص السهرة؟',
      'ليه بعض المشتبه فيهم عندهم دوافع قوية بس توقيتهم سليم؟',
    ],
    solution: {
      culpritId: resolvedCulprit.id,
      culpritName: resolvedCulprit.name,
      timeline: [
        `ملخص الواقعة (${params.record.year}): ${params.record.summary_ar}`,
        `التناقض في الرواية: ${resolvedCulprit.name} ادّعى البقاء في ${culpritAlibiTemplate.locationLabel} (${culpritAlibiTemplate.claimedWindow})، لكن ${culpritAlibiTemplate.culpritContradictionClue}`,
        `الأدلة الحاسمة: ${params.record.clues_ar.join(' — ')}`,
      ],
      howItWasDone: params.record.resolution_ar,
      keyCluesUsed: clues.filter((c) => !c.isRedHerring).map((c) => c.title),
      commonMistakes:
        'الانخداع بالدافع المالي القوي للمشتبه فيهم الأبرياء بدل مقارنة حجة غيابهم مع الشهود والأوقات.',
      trickExplanation: `${params.record.trick_ar} — قضية تاريخية مقفولة من ${params.record.country} (${params.record.year}).`,
    },
    forensic: buildOfflineForensic({
      id: `${params.record.id}-${params.seed ?? 'hist'}`,
      seed: params.seed ?? params.record.id,
      suspects,
      clues,
      victim: HISTORICAL_VICTIM_LABELS[params.record.id],
      title: `ملف أرشيفي (${params.record.year}): ${params.record.category}`,
      solution: {
        culpritId: resolvedCulprit.id,
        culpritName: resolvedCulprit.name,
        timeline: [],
        howItWasDone: params.record.resolution_ar,
        keyCluesUsed: [],
        commonMistakes: '',
        trickExplanation: '',
      },
    }),
    historicalMeta: {
      sourceCaseId: params.record.id,
      year: params.record.year,
      country: params.record.country,
      sources: params.record.sources,
    },
    generationMeta: {
      mode: 'historical_direct',
      verifiedByAi: false,
      verifierConclusion: 'مبنية مباشرة على وقائع ومصادر ملف الأرشيف الموثّق.',
      attempts: 1,
      cached: false,
      fallbackReason: params.fallbackReason,
      generatedAt: Date.now(),
    },
  });
}

/**
 * Ensures any generated or adapted case has a valid forensic report,
 * preserving valid existing reports and building deterministic offline forensic otherwise.
 */
export function ensureForensic(caseData: GeneratedCase): GeneratedCase {
  if (
    caseData.forensic &&
    validateCaseForensic(caseData, { requireForensic: true }).valid
  ) {
    const variantKey = `${caseData.id ?? ''}|${caseData.seed ?? ''}|${caseData.title}`;
    const narrative = composeForensicNarrative(variantKey);
    const baseline = caseData.forensic.baseline;
    const firstNote = baseline.labNotes[0];
    const alreadyComposed =
      baseline.causeOfDeath === narrative.causeOfDeath &&
      baseline.limitations === narrative.limitations &&
      firstNote?.finding === narrative.labNote.finding &&
      firstNote?.limitation === narrative.labNote.limitation;
    if (alreadyComposed) {
      return caseData;
    }

    const oldFirstLabId = firstNote?.id;
    const nextLabNotes =
      baseline.labNotes.length > 0
        ? baseline.labNotes.map((note, idx) =>
            idx === 0
              ? {
                  ...narrative.labNote,
                }
              : {
                  ...note,
                  id: `lab-extra-${idx + 1}`,
                  finding: narrative.labNote.finding,
                  limitation: narrative.labNote.limitation,
                },
          )
        : [narrative.labNote];
    const nextFindingMeta = baseline.findingMeta.map((meta) =>
      oldFirstLabId && meta.findingId === oldFirstLabId
        ? { ...meta, findingId: narrative.labNote.id }
        : meta,
    );

    return {
      ...caseData,
      forensic: {
        ...caseData.forensic,
        baseline: {
          ...baseline,
          causeOfDeath: narrative.causeOfDeath,
          limitations: narrative.limitations,
          labNotes: nextLabNotes,
          findingMeta: nextFindingMeta,
        },
      },
    };
  }
  return {
    ...caseData,
    forensic: buildOfflineForensic(caseData),
  };
}

export interface GenerateCaseParams {
  seed: string;
  category: CaseCategory;
  egyptianSetting: EgyptianSetting;
  suspectCount: number;
  preferredHistoricalCaseId?: string;
  excludeCaseIds?: string[];
  clientKey?: string;
  forceFallback?: boolean;
  fallbackReasonOverride?: string;
  bypassCache?: boolean;
  diagnostics?: CaseGenDiagnostic[];
  llmCaller?: LlmCaller;
  /** Optional measurement sink (servedFrom + timings). Never affects behavior. */
  telemetry?: CaseGenTelemetry;
  /** Absolute epoch-ms deadline for the whole request (set by the route at request start). */
  deadlineAt?: number;
  /** Periodic sampling flag: forces AI verifier even when structural gate has 0 soft warnings. */
  samplingDue?: boolean;
  /** Skip legacy 8/window checkAndConsumeAiQuota when caller (route) enforces room/IP limits. */
  skipClientQuota?: boolean;
  /** Defer AI verification to after the HTTP response (returns pending immediately). */
  deferVerification?: boolean;
}

/**
 * Main Phase 2 Case Orchestrator:
 * 1) Serves cached cases for identical seed+settings
 * 2) For `real_old`, loads strictly non-caveat cases from the verified archive (never AI memory)
 * 3) For `fictional` / `inspired_by_real`, generates via Gemini/Groq and runs Step 6 AI verification
 * 4) Falls back gracefully to the 12+ handcrafted Egyptian offline cases if keys are absent or quota/verification fails
 */
export async function generateOrLoadCase(
  params: GenerateCaseParams,
): Promise<GeneratedCase> {
  const suspectCount = clampSuspectCount(params.suspectCount);
  const difficulty = computeDifficultyProfile(suspectCount);
  const cleanSeed = params.seed.trim().toUpperCase() || 'EBI-DEFAULT';
  const cacheKey = buildCaseCacheKey({
    seed: cleanSeed,
    category: params.category,
    egyptianSetting: params.egyptianSetting,
    suspectCount,
    preferredHistoricalCaseId: params.preferredHistoricalCaseId,
  });

  const fallbackCacheKey = `${cacheKey}::fallback`;
  const telemetry = params.telemetry;
  const generationStartedAt = Date.now();
  const budget = planCaseGenBudget(suspectCount);
  const deadlineBudgetMs = budget.deadlineMs;
  const deadlineAt = params.deadlineAt ?? generationStartedAt + deadlineBudgetMs;
  const remaining = () => deadlineAt - Date.now();
  if (telemetry) telemetry.deadlineMs = deadlineBudgetMs;

  if (!params.bypassCache && !params.forceFallback) {
    const cacheStart = Date.now();
    const cached = await getSharedCachedCase(cacheKey, params.excludeCaseIds);
    if (cached) {
      if (telemetry) {
        telemetry.cacheMs += Date.now() - cacheStart;
        telemetry.servedFrom = 'cache';
        telemetry.cachedCaseKind =
          cached.generationMeta.mode === 'offline_fallback'
            ? 'fallback'
            : 'generated';
        telemetry.provenance =
          cached.generationMeta.mode === 'offline_fallback'
            ? 'fallback'
            : cached.generationMeta.mode === 'historical_direct'
              ? 'historical'
              : 'ai';
      }
      const llmCallerForCache = params.llmCaller ?? callLlmJson;
      const canVerifyCache =
        Boolean(params.llmCaller) || getAvailableProviders().length > 0;
      const isAiCached =
        cached.generationMeta.mode === 'ai_gemini' ||
        cached.generationMeta.mode === 'ai_groq';
      const recheckDecision = isAiCached
        ? resolveCacheRecheckDecision({
            samplingDue: Boolean(params.samplingDue),
            cachedVerified: cached.generationMeta.verifiedByAi === true,
            canVerify: canVerifyCache,
            remainingMs: remaining(),
            minVerifierMs: budget.minVerifierMs,
          })
        : ({ recheck: false, reason: 'not_due' } as const);

      if (recheckDecision.recheck) {
        const verTimeoutMs = Math.max(
          1_000,
          Math.min(budget.verifierCapMs, remaining() - 500),
        );
        const verStart = Date.now();
        try {
          const verdict = await verifyCaseWithAi(
            cached,
            llmCallerForCache,
            verTimeoutMs,
            { deadlineAt },
          );
          const verificationMs = Math.max(1, Date.now() - verStart);
          if (telemetry) {
            telemetry.verificationMs += verificationMs;
          }
          const acceptance = decideCaseAcceptance({
            verdict,
            candidate: cached,
            attempt: 1,
          });
          if (acceptance.accepted) {
            const rechecked = applyVerificationMeta(
              {
                ...cached,
                generationMeta: {
                  ...cached.generationMeta,
                  verifiedByAi: true,
                  verifierConclusion:
                    'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.',
                },
              },
              { verifierRan: true, verificationMs },
            );
            if (telemetry) {
              telemetry.verifierRan = true;
              telemetry.verification = 'ai';
              telemetry.verificationSource = 'cache_recheck';
            }
            await setSharedCachedCase(cacheKey, rechecked);
            return ensureForensic(rechecked);
          }
          if (telemetry) {
            telemetry.verificationSource = 'cache_recheck_rejected';
          }
          // Verifier rejected cached candidate -> fall through to fresh generation/repair
        } catch {
          if (telemetry) {
            telemetry.verificationSource = 'cache_recheck_rejected';
          }
          // Verifier failed -> fall through to fresh generation/repair
        }
      } else {
        if (telemetry) {
          telemetry.verifierRan = cached.generationMeta.verifiedByAi === true;
          telemetry.verification = cached.generationMeta.verifiedByAi
            ? 'ai'
            : 'structural_only';
          telemetry.verificationSource =
            recheckDecision.reason === 'already_verified'
              ? 'already_verified'
              : recheckDecision.reason === 'no_verifier'
                ? 'verifier_unavailable'
                : recheckDecision.reason === 'deadline'
                  ? 'verifier_skipped_deadline'
                  : 'not_due';
        }
        return ensureForensic(cached);
      }
    }
    const cachedFb = await getSharedCachedCase(fallbackCacheKey, params.excludeCaseIds);
    if (telemetry) telemetry.cacheMs += Date.now() - cacheStart;
    if (cachedFb) {
      if (telemetry) {
        telemetry.servedFrom = 'fallback';
        telemetry.cachedCaseKind = 'fallback';
        telemetry.provenance = 'fallback';
        telemetry.verification = 'structural_only';
        telemetry.verificationSource = 'not_due';
      }
      return ensureForensic(cachedFb);
    }
  }
  if (telemetry) telemetry.servedFrom = 'fallback';

  const db = loadCasesDatabase();
  const rng = createSeededRng(cleanSeed);
  const llmCaller = params.llmCaller ?? callLlmJson;
  const hasCustomCaller = Boolean(params.llmCaller);
  const providersAvailable = hasCustomCaller || getAvailableProviders().length > 0;
  const excludeSet = new Set(params.excludeCaseIds ?? []);

  // --- Mode B: Historical Closed Cases (`real_old`) ---
  if (params.category === 'real_old') {
    const enabledRecords = getEnabledRealOldCases(db);
    if (enabledRecords.length === 0) {
      return buildFallbackCase({
        seed: cleanSeed,
        category: params.category,
        egyptianSetting: params.egyptianSetting,
        suspectCount,
        excludeCaseIds: params.excludeCaseIds,
        fallbackReason: 'لا توجد قضايا تاريخية مفعّلة حالياً في الأرشيف.',
      });
    }

    const unusedRecords = enabledRecords.filter((r) => !excludeSet.has(r.id));
    const candidateRecords = unusedRecords.length > 0 ? unusedRecords : enabledRecords;

    const chosenRecord =
      (params.preferredHistoricalCaseId &&
        enabledRecords.find((r) => r.id === params.preferredHistoricalCaseId)) ||
      candidateRecords[Math.floor(rng() * candidateRecords.length)];

    if (!providersAvailable || params.forceFallback) {
      const adapted = adaptHistoricalCaseOffline({
        record: chosenRecord,
        seed: cleanSeed,
        suspectCount,
        fallbackReason: params.forceFallback
          ? 'تم اختيار العرض المباشر من الملف.'
          : 'مفاتيح الذكاء الاصطناعي غير مضبوطة — تم عرض القضية التاريخية مباشرة من الأرشيف.',
      });
      await setSharedCachedCase(cacheKey, adapted);
      return adapted;
    }

    const quota = params.skipClientQuota
    ? { allowed: true, reason: '', remainingInWindow: Infinity }
    : checkAndConsumeAiQuota(params.clientKey ?? 'global');
    if (!quota.allowed) {
      const adapted = adaptHistoricalCaseOffline({
        record: chosenRecord,
        seed: cleanSeed,
        suspectCount,
        fallbackReason: quota.reason,
      });
      if (telemetry) {
        telemetry.servedFrom = 'fallback';
        telemetry.provenance = 'historical';
      }
      await setSharedCachedCase(cacheKey, adapted);
      return adapted;
    }

    try {
      const histGenStart = Date.now();
      const histDeadlineAt =
        params.deadlineAt ?? histGenStart + getCaseGenDeadlineMs(suspectCount);
      const histRemaining = histDeadlineAt - Date.now();
      if (histRemaining < MIN_REMAINING_FOR_CALL_MS) {
        throw new Error(DEADLINE_ABORT_MESSAGE);
      }
      const { data, provider } = await llmCaller<RawAiCasePayload>({
        systemPrompt: EBI_CASE_SYSTEM_PROMPT,
        userPrompt: buildHistoricalAdaptationPrompt({
          record: chosenRecord,
          suspectCount,
          difficulty,
        }),
        temperature: 0.5,
        timeoutMs: Math.max(
          1_000,
          Math.min(GENERATOR_TIMEOUT_CAP_MS, histRemaining - 1_500),
        ),
        maxRetries: 0,
        maxModelFallbacks: 1,
        deadlineAt: histDeadlineAt,
      });
      if (telemetry) telemetry.generationMs += Date.now() - histGenStart;

      const suspects = normalizeSuspects(data.suspects, cleanSeed);
      const culprit = suspects.find((s) => s.isCulprit) ?? suspects[0];
      if (culprit) culprit.isCulprit = true;
      for (const s of suspects) {
        if (s.id !== culprit?.id) s.isCulprit = false;
      }

      const offlineBaseline = adaptHistoricalCaseOffline({
        record: chosenRecord,
        seed: cleanSeed,
        suspectCount,
      });
      const minRequiredClues = Math.max(5, suspectCount - 2);
      const rawAiClues = normalizeClues(data.clues);
      const mergedClues = [...rawAiClues];
      for (const fallbackClue of offlineBaseline.clues) {
        if (mergedClues.length >= minRequiredClues) break;
        if (!mergedClues.some((c) => c.description.trim() === fallbackClue.description.trim())) {
          mergedClues.push({
            ...fallbackClue,
            id: `c${mergedClues.length + 1}`,
          });
        }
      }

      const adaptedRaw = normalizeCaseShape({
        id: `HIST-${chosenRecord.id}-${cleanSeed}`,
        seed: cleanSeed,
        category: 'real_old',
        bannerText: 'مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة',
        settingLabel: `${chosenRecord.country} (${chosenRecord.year})`,
        title: data.title?.trim() || `ملف تاريخي (${chosenRecord.year}): ${chosenRecord.category}`,
        victim: HISTORICAL_VICTIM_LABELS[chosenRecord.id],
        incidentSummary: `${chosenRecord.summary_ar} (${chosenRecord.name_note}).`,
        trickId: chosenRecord.trick_id,
        trickName: chosenRecord.trick_ar,
        suspectCount: suspects.length,
        difficulty,
        suspects,
        clues: mergedClues.length > 0 ? mergedClues : offlineBaseline.clues,
        contradictions: (data.contradictions?.length
          ? data.contradictions
          : ['تعارض حجة الغياب مع الأدلة الأرشيفية.']) as unknown as GeneratedCase['contradictions'],
        discussionPrompts: data.discussionPrompts?.length
          ? data.discussionPrompts
          : ['مين كان عنده فرصة؟', 'إيه الدليل الأهم؟'],
        solution: {
          culpritId: culprit?.id || 's1',
          culpritName: culprit?.name || 'الجاني في الملف',
          timeline: [chosenRecord.summary_ar, ...chosenRecord.clues_ar],
          howItWasDone: chosenRecord.resolution_ar,
          keyCluesUsed: chosenRecord.clues_ar,
          commonMistakes: data.commonMistakes?.trim() || 'التسرع قبل قراءة كل الأدلة.',
          trickExplanation: `${chosenRecord.trick_ar} — (${chosenRecord.year}، ${chosenRecord.country})`,
        },
        historicalMeta: {
          sourceCaseId: chosenRecord.id,
          year: chosenRecord.year,
          country: chosenRecord.country,
          sources: chosenRecord.sources,
        },
        generationMeta: {
          mode: provider === 'groq' ? 'ai_groq' : 'ai_gemini',
          verifiedByAi: true,
          verifierConclusion: 'وقائع القضية مأخوذة من الأرشيف الموثق مع توليد الشخصيات بالذكاء الاصطناعي.',
          attempts: 1,
          cached: false,
          generatedAt: Date.now(),
        },
      });
      const adapted = ensureForensic(adaptedRaw);

      const structural = validateGeneratedCaseStructure(adapted, suspectCount);
      if (structural.valid && validateCaseForensic(adapted, { requireForensic: true }).valid) {
        if (telemetry) {
          telemetry.servedFrom = 'generated';
          telemetry.provenance = 'historical';
        }
        await setSharedCachedCase(cacheKey, adapted);
        return adapted;
      }
    } catch {
      // Fall through cleanly to offline historical adapter
    }

      const offlineHist = ensureForensic(
        adaptHistoricalCaseOffline({
          record: chosenRecord,
          seed: cleanSeed,
          suspectCount,
          fallbackReason: 'تم عرض القضية التاريخية مباشرة من الأرشيف الموثّق.',
        }),
      );
    if (telemetry) {
      telemetry.provenance = 'historical';
    }
    await setSharedCachedCase(cacheKey, offlineHist);
    return offlineHist;
  }

  // --- Mode A (`fictional`) & Mode C (`inspired_by_real`) ---
  if (!providersAvailable || params.forceFallback) {
    const fallbackReason =
      params.fallbackReasonOverride ??
      (params.forceFallback
        ? undefined
        : 'مفيش مفتاح Gemini أو Groq في .env — شغالين بالوضع الاحتياطي.');
    const fb = buildFallbackCase({
      seed: cleanSeed,
      category: params.category,
      egyptianSetting: params.egyptianSetting,
      suspectCount,
      excludeCaseIds: params.excludeCaseIds,
      fallbackReason,
    });
    if (telemetry) {
      telemetry.servedFrom = 'fallback';
      telemetry.provenance = 'fallback';
      if (!telemetry.fallbackReason) {
        telemetry.fallbackReason = 'provider_error';
      }
    }
    await setSharedCachedCase(fallbackCacheKey, fb, 120);
    return fb;
  }

  const quota = params.skipClientQuota
    ? { allowed: true, reason: '', remainingInWindow: Infinity }
    : checkAndConsumeAiQuota(params.clientKey ?? 'global');
  if (!quota.allowed) {
    const warm = takeFromWarmPool({
      category: params.category,
      suspectCount,
      excludeCaseIds: params.excludeCaseIds,
    });
    if (warm) {
      if (telemetry) {
        telemetry.servedFrom = 'warm_pool';
        telemetry.provenance = 'ai';
      }
      return ensureForensic(warm);
    }
    const fb = buildFallbackCase({
      seed: cleanSeed,
      category: params.category,
      egyptianSetting: params.egyptianSetting,
      suspectCount,
      excludeCaseIds: params.excludeCaseIds,
      fallbackReason: quota.reason,
    });
    fb.generationMeta.failureReason = 'quota';
    if (telemetry) {
      telemetry.servedFrom = 'fallback';
      telemetry.provenance = 'fallback';
      telemetry.fallbackReason = 'client_window_exhausted';
    }
    await setSharedCachedCase(fallbackCacheKey, fb, 120);
    return fb;
  }

  const primaryTrick = db.taxonomy[Math.floor(rng() * db.taxonomy.length)];
  const secondaryTrick =
    db.taxonomy[(Math.floor(rng() * db.taxonomy.length) + 1) % db.taxonomy.length];

  let retryFeedback: string | undefined;
  let lastRawPayload: RawAiCasePayload | null = null;
  let lastErrorsSummary = '';
  let lastErrorReason = 'تعذّر التحقق المنطقي من القضية المولّدة.';
  let lastFailureCode: 'provider_error' | 'structural' | 'verifier' | 'quota' =
    'verifier';
  let attemptsUsed = 0;
  let infraRetries = 0;
  const attemptKinds: Array<{ attempt: number; kind: string; statusCode?: number }> = [];
  let bestCandidate: {
    candidate: GeneratedCase;
    softCount: number;
    hardFailureCode: string;
    attempt: number;
  } | null = null;
  const diagnostics: CaseGenDiagnostic[] = params.diagnostics ?? [];
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(
    () => deadlineController.abort(),
    Math.max(0, remaining()),
  );
  const deadlineSignal = deadlineController.signal;

  try {
  let contentAttempt = 1;
  let isTruncationRetry = false;
  while (contentAttempt <= MAX_GENERATION_ATTEMPTS) {
    const attempt = contentAttempt;
    const remBeforeGen = remaining();
    if (attempt >= 2 && !isTruncationRetry && !canStartSecondAttempt(remBeforeGen, budget)) {
      console.warn(
        `[EBI CaseGen] skipping attempt=${attempt} remainingMs=${remBeforeGen} (insufficient for repair+verifier)`,
      );
      attemptKinds.push({ attempt, kind: 'skipped_no_verifier_time' });
      break;
    }
    if (remBeforeGen < MIN_REMAINING_FOR_CALL_MS) {
      console.warn(
        `[EBI CaseGen] deadline reached before generator attempt=${attempt} remainingMs=${remBeforeGen}`,
      );
      lastFailureCode = 'provider_error';
      break;
    }
    const attemptStart = Date.now();
    let attemptProvider: string = 'unknown';
    let attemptModel: string | undefined;
    let generationMs = 0;
    let verificationMs: number | undefined;
    let outputChars: number | undefined;
    const llmDiags: AiAttemptDiagnostic[] = [];
    try {
      const isTargetedRepair: boolean =
        attempt === 2 && !isTruncationRetry && lastRawPayload !== null && lastErrorsSummary.length > 0;
      const baseMaxTokens = suspectCount >= 5 ? 16_384 : 9_728;
      const genMaxTokens = isTruncationRetry
        ? Math.min(24_576, Math.round(baseMaxTokens * 1.5))
        : baseMaxTokens;
      const userPrompt: string = isTargetedRepair
        ? buildTargetedRepairPrompt({
            previousPayload: lastRawPayload,
            errorsSummary: lastErrorsSummary,
            suspectCount,
          })
        : params.category === 'inspired_by_real'
          ? buildInspiredCasePrompt({
              seed: cleanSeed,
              setting: params.egyptianSetting,
              difficulty,
              trick: primaryTrick,
              secondaryTrick:
                suspectCount >= 7 && secondaryTrick.id !== primaryTrick.id
                  ? secondaryTrick
                  : undefined,
              retryFeedback,
            })
          : buildFictionalCasePrompt({
              seed: cleanSeed,
              setting: params.egyptianSetting,
              difficulty,
              trick: primaryTrick,
              retryFeedback,
            });

      const attemptCapMs = isTargetedRepair ? budget.repairCapMs : budget.genCapMs;
      const genTimeoutMs = Math.max(
        1_000,
        Math.min(attemptCapMs, remBeforeGen - 1_500),
      );
      const genStart = Date.now();
      const llmResult: LlmJsonCallResult<RawAiCasePayload> = await withAbort(
        llmCaller<RawAiCasePayload>({
          systemPrompt: EBI_CASE_SYSTEM_PROMPT,
          userPrompt,
          temperature: isTargetedRepair ? 0.4 : 0.7,
          maxTokens: genMaxTokens,
          timeoutMs: genTimeoutMs,
          maxRetries: 1,
          baseBackoffMs: 1_000,
          maxModelFallbacks: 1,
          deadlineAt,
          signal: deadlineSignal,
          diagnosticsOut: llmDiags,
        }),
        deadlineSignal,
      );
      attemptsUsed = attempt;
      const { data, provider, model } = llmResult;
      lastRawPayload = data;
      generationMs = Date.now() - genStart;
      if (telemetry) telemetry.generationMs += generationMs;
      attemptProvider = provider;
      attemptModel = model;
      outputChars = JSON.stringify(data).length;

      const suspects = normalizeSuspects(data.suspects, cleanSeed);
      const clues = normalizeClues(data.clues);
      const culprit = suspects.find((s) => s.isCulprit);

      const rawCandidate = normalizeCaseShape({
        id: `AI-${params.category.toUpperCase()}-${cleanSeed}`,
        seed: cleanSeed,
        category: params.category,
        bannerText:
          params.category === 'inspired_by_real'
            ? 'مستوحاة من حقيقية'
            : 'قضية خيالية — أجواء مصرية',
        settingLabel: data.settingLabel?.trim() || 'موقع مصري',
        title: data.title?.trim() || 'قضية غامضة في EBI',
        victim:
          data.victim?.trim() ||
          inferVictimFromSummary(data.incidentSummary?.trim() || ''),
        incidentSummary: data.incidentSummary?.trim() || '',
        trickId: primaryTrick.id,
        trickName: data.trickName?.trim() || primaryTrick.name,
        suspectCount: suspects.length,
        difficulty,
        suspects,
        clues,
        keyClueId: data.keyClueId?.trim(),
        contradictions: (data.contradictions ?? []) as unknown as GeneratedCase['contradictions'],
        ...(data.forensic ? { forensic: data.forensic } : {}),
        discussionPrompts: data.discussionPrompts?.length
          ? data.discussionPrompts
          : ['مين كان عنده فرصة؟', 'مين كان ليه دافع؟', 'إيه اللي ما يتفسرش؟'],
        solution: {
          culpritId: data.solution?.culpritId?.trim() || culprit?.id || '',
          culpritName: data.solution?.culpritName?.trim() || culprit?.name || '',
          timeline: data.solution?.timeline ?? [],
          howItWasDone: data.solution?.howItWasDone?.trim() || '',
          keyCluesUsed: data.solution?.keyCluesUsed ?? [],
          commonMistakes: data.solution?.commonMistakes?.trim() || '',
          trickExplanation:
            data.solution?.trickExplanation?.trim() || primaryTrick.desc,
        },
        historicalMeta:
          params.category === 'inspired_by_real'
            ? {
                trickOriginNote: `مبنية على حيلة حقيقية من نوع: ${primaryTrick.name} (${primaryTrick.desc}) — بقصة وشخصيات وأحداث جديدة بالكامل.`,
              }
            : undefined,
        generationMeta: {
          mode: provider === 'groq' ? 'ai_groq' : 'ai_gemini',
          verifiedByAi: false,
          verifierConclusion: '',
          attempts: attempt,
          cached: false,
          generatedAt: Date.now(),
        },
      });
      let candidate = repairAiCandidate(rawCandidate);
      if (candidate.suspects.length === suspectCount - 1) {
        const padded = padMissingSuspect(candidate, suspectCount);
        if (padded) {
          candidate = padded;
        }
      }

      // Step 1: Tiered Structural & Safety Validation (proceed directly to verifier on soft warnings)
      const tiered = validateGeneratedCaseStructureTiered(candidate, suspectCount);
      if (!tiered.valid) {
        diagnostics.push({
          attempt,
          provider: attemptProvider,
          ...(attemptModel ? { model: attemptModel } : {}),
          durationMs: Date.now() - attemptStart,
          generationMs,
          ...(outputChars !== undefined ? { outputChars } : {}),
          hardFailures: tiered.hard,
          softWarnings: tiered.soft,
        });
        const fieldErrs = collectStructuredFieldErrors(candidate, suspectCount);
        const formattedFields = fieldErrs
          .map((e) => `${e.field} = "${e.value}" ← ${e.rule}`)
          .join('\n');
        lastErrorsSummary = formattedFields || tiered.hard.slice(0, 5).join(' | ');
        retryFeedback = `أخطاء هيكلية حرجة:\n${lastErrorsSummary}`;
        lastFailureCode = 'structural';
        console.warn(
          `[EBI CaseGen] attempt=${attempt} durationMs=${Date.now() - attemptStart} provider=${provider} verdict=hard_rejected reason=${tiered.hard.join(' | ')}`,
        );
        lastErrorReason = `تعذّر استيفاء التنوع والمنطق المطلوب لـ ${suspectCount} مشتبه فيهم من الذكاء الاصطناعي.`;
        contentAttempt += 1;
        continue;
      }
      if (tiered.soft.length > 0) {
        candidate.generationMeta.softWarnings = tiered.soft;
        console.info(
          `[EBI CaseGen] attempt=${attempt} durationMs=${Date.now() - attemptStart} provider=${provider} verdict=soft_warnings reason=${tiered.soft.join(' | ')}`,
        );
      }

      if (
        !bestCandidate ||
        tiered.soft.length < bestCandidate.softCount ||
        (tiered.soft.length === bestCandidate.softCount &&
          attempt > bestCandidate.attempt)
      ) {
        bestCandidate = {
          candidate,
          softCount: tiered.soft.length,
          hardFailureCode: 'verifier',
          attempt,
        };
      }

      // Ensure valid forensic report before verification
      if (candidate.forensic) {
        const forensicCheck = validateCaseForensic(candidate, { requireForensic: true });
        if (!forensicCheck.valid) {
          console.warn(
            `[EBI CaseGen] replacing invalid forensic with offline builder: ${forensicCheck.errors.join(' | ')}`,
          );
          candidate.forensic = buildOfflineForensic(candidate);
        }
      } else {
        candidate.forensic = buildOfflineForensic(candidate);
      }

      // Step 2: Run AI verifier according to pure policy (soft warnings, custom caller, or periodic sampling).
      const runVerifier = shouldRunVerifier({
        hard: tiered.hard,
        soft: tiered.soft,
        hasCustomCaller: Boolean(params.llmCaller),
        samplingDue: Boolean(params.samplingDue),
      });
      if ((!runVerifier || params.deferVerification) && tiered.hard.length === 0) {
        const isDeferred = Boolean(runVerifier && params.deferVerification);
        const cleanCase = applyVerificationMeta(
          ensureForensic({
            ...candidate,
            generationMeta: {
              ...candidate.generationMeta,
              mode: provider === 'groq' ? 'ai_groq' : 'ai_gemini',
              verifiedByAi: false,
              verifierConclusion: isDeferred
                ? ''
                : 'اتفحصت هيكلياً بدون مراجعة ذكية.',
              attempts: attempt,
              cached: false,
              generatedAt: Date.now(),
            },
          }),
          { verifierRan: false, verificationMs: 0 },
        );
        if (!isDeferred) {
          addToWarmPool(cleanCase);
          setSharedCachedCase(cacheKey, cleanCase);
        }
        diagnostics.push({
          attempt,
          provider: attemptProvider,
          ...(attemptModel ? { model: attemptModel } : {}),
          durationMs: Date.now() - attemptStart,
          generationMs,
          verificationMs: 0,
          ...(outputChars !== undefined ? { outputChars } : {}),
          hardFailures: [],
          softWarnings: [],
          verifier: {
            culpritMatched: true,
            holes: 0,
            invalidContradictions: 0,
            equallyImplicated: 0,
          },
        });
        attemptKinds.push({
          attempt,
          kind: isDeferred ? 'deferred_verification' : 'ok',
        });
        if (telemetry) {
          telemetry.servedFrom = 'generated';
          telemetry.provenance = 'ai';
          telemetry.verifierRan = false;
          telemetry.verification = 'structural_only';
          telemetry.verificationSource = isDeferred ? 'pending' : 'not_due';
          telemetry.attemptKinds = attemptKinds;
        }
        return cleanCase;
      }

      // Independent AI Logic Verification + Pure Acceptance Gate
      const remBeforeVer = remaining();
      if (remBeforeVer < budget.minVerifierMs) {
        console.warn(
          `[EBI CaseGen] deadline reached before verifier attempt=${attempt} remainingMs=${remBeforeVer}`,
        );
        attemptKinds.push({ attempt, kind: 'skipped_no_verifier_time' });
        break;
      }
      const verTimeoutMs = Math.max(
        1_000,
        Math.min(budget.verifierCapMs, remBeforeVer - 1_500),
      );
      const verStart = Date.now();
      const verdict = await verifyCaseWithAi(candidate, llmCaller, verTimeoutMs, {
        deadlineAt,
        signal: deadlineSignal,
        diagnosticsOut: llmDiags,
      });
      verificationMs = Math.max(1, Date.now() - verStart);
      if (telemetry) {
        telemetry.verificationMs += verificationMs;
        telemetry.verifierRan = true;
        telemetry.verification = 'ai';
      }
      const acceptance = decideCaseAcceptance({
        verdict,
        candidate,
        attempt,
      });
      diagnostics.push({
        attempt,
        provider: attemptProvider,
        ...(attemptModel ? { model: attemptModel } : {}),
        durationMs: Date.now() - attemptStart,
        generationMs,
        verificationMs,
        ...(outputChars !== undefined ? { outputChars } : {}),
        hardFailures: acceptance.hardFailures,
        softWarnings: [...tiered.soft, ...acceptance.softWarnings],
        verifier: {
          culpritMatched: verdict.culpritId === candidate.solution.culpritId,
          holes: verdict.logicalHoles.length,
          invalidContradictions: verdict.invalidContradictionIds.length,
          equallyImplicated: verdict.equallyImplicatedInnocentIds.length,
        },
      });
      if (acceptance.softWarnings.includes('forensic_flag')) {
        console.warn('[EBI CaseGen] replacing forensic per verifier check with offline builder');
        candidate.forensic = buildOfflineForensic(candidate);
      }
      if (acceptance.accepted && verdict.invalidContradictionIds.length > 0) {
        const dropIds = new Set(verdict.invalidContradictionIds);
        candidate = {
          ...candidate,
          contradictions: candidate.contradictions.filter(
            (c) => typeof c === 'string' || !dropIds.has(c.id),
          ),
        };
        const recheck = validateGeneratedCaseStructureTiered(candidate, suspectCount);
        if (!recheck.valid) {
          acceptance.accepted = false;
          acceptance.hardFailures.push('invalid_contradiction');
        }
      }

      if (!acceptance.accepted) {
        const primaryFailureCode = acceptance.hardFailures[0] ?? 'verifier';
        if (bestCandidate && bestCandidate.candidate === candidate) {
          bestCandidate.hardFailureCode = primaryFailureCode;
        }

        lastFailureCode = 'verifier';
        lastErrorsSummary = `المراجع استنتج (${verdict.culpritId ?? 'غير محدد'}) بدل (${candidate.solution.culpritId}). السبب: ${verdict.reasoning}`;
        retryFeedback = `فشل التحقق (${acceptance.hardFailures.join(', ')}): ${lastErrorsSummary}. غيّر بنية الأدلة والتناقضات، مش الأسماء. الأسماء المكررة هتترفض.`;
        console.warn(
          `[EBI CaseGen] attempt=${attempt} durationMs=${Date.now() - attemptStart} provider=${provider} verdict=verifier_rejected reason=${acceptance.hardFailures.join(',')}|predicted:${verdict.culpritId}_expected:${candidate.solution.culpritId}`,
        );
        lastErrorReason = `لم تجتز القضية المولّدة (${suspectCount} مشتبه فيهم) اختبار الاتساق المنطقي.`;
        attemptKinds.push({ attempt, kind: primaryFailureCode });
        contentAttempt += 1;
        continue;
      }

      candidate.difficultyTag = acceptance.difficultyTag;
      candidate.generationMeta.verifiedByAi = true;
      candidate.generationMeta.verifierConclusion = verdict.reasoning;
      console.info(
        `[EBI CaseGen] attempt=${attempt} durationMs=${Date.now() - attemptStart} provider=${provider} verdict=${acceptance.salvaged ? 'salvaged_clue_deducible' : 'passed'} reason=${acceptance.softWarnings.join(',') || 'ok'}`,
      );
      const verifiedCase = ensureForensic(candidate);
      attemptKinds.push({ attempt, kind: 'ok' });
      if (telemetry) {
        telemetry.infraRetries = infraRetries;
        telemetry.attemptKinds = attemptKinds;
      }
      addToWarmPool(verifiedCase);
      if (telemetry) {
        telemetry.servedFrom = 'generated';
        telemetry.provenance = 'ai';
        telemetry.verificationSource = 'generated';
      }
      await setSharedCachedCase(cacheKey, verifiedCase);
      return verifiedCase;
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      const lastDiag = llmDiags[llmDiags.length - 1];
      const failureKind = classifyProviderErrorKind(rawErr, lastDiag);
      const diagOutputChars = outputChars ?? lastDiag?.outputChars;
      const classifiedCode = `provider_error:${failureKind}`;
      infraRetries += 1;
      attemptKinds.push({
        attempt,
        kind: classifiedCode,
        ...(lastDiag?.statusCode !== undefined ? { statusCode: lastDiag.statusCode } : {}),
      });
      diagnostics.push({
        attempt,
        provider: lastDiag?.provider ?? attemptProvider,
        ...((lastDiag?.model ?? attemptModel) ? { model: lastDiag?.model ?? attemptModel } : {}),
        durationMs: Date.now() - attemptStart,
        ...(generationMs ? { generationMs } : {}),
        ...(verificationMs !== undefined ? { verificationMs } : {}),
        ...(diagOutputChars !== undefined ? { outputChars: diagOutputChars } : {}),
        failureKind,
        ...(lastDiag?.statusCode !== undefined ? { statusCode: lastDiag.statusCode } : {}),
        hardFailures: [classifiedCode],
        softWarnings: [],
      });
      lastFailureCode = 'provider_error';
      console.warn(
        `[EBI CaseGen] attempt=${attempt} infraRetry=${infraRetries} durationMs=${Date.now() - attemptStart} provider=${lastDiag?.provider ?? attemptProvider} verdict=${classifiedCode} reason=${rawErr}`,
      );
      lastErrorReason = toFriendlyArabicAiError(err);
      if (lastDiag?.quotaHard && telemetry) {
        telemetry.quotaHard = true;
      }
      if (failureKind === 'truncated_output') {
        if (isTruncationRetry) {
          break;
        }
        isTruncationRetry = true;
        retryFeedback =
          'المخرجات اتقطعت عند الحد الأقصى (truncated_output). اختصر كل حقل لـ 8-12 كلمة فقط.';
      } else {
        isTruncationRetry = false;
      }
      if (infraRetries >= MAX_INFRA_RETRIES) {
        break;
      }
    }
  }
  } finally {
    clearTimeout(deadlineTimer);
  }

  const finalAttemptsUsed = Math.max(
    attemptsUsed,
    Math.min(MAX_GENERATION_ATTEMPTS, infraRetries),
  );
  if (telemetry) {
    telemetry.infraRetries = infraRetries;
    telemetry.attemptKinds = attemptKinds;
  }

  const allowUnverifiedFallback =
    process.env.EBI_UNVERIFIED_AI_FALLBACK !== 'off';
  if (allowUnverifiedFallback && bestCandidate) {
    const unverified = ensureForensic(bestCandidate.candidate);
    unverified.generationMeta.verifiedByAi = false;
    unverified.generationMeta.attempts = finalAttemptsUsed;
    unverified.generationMeta.failureReason = bestCandidate.hardFailureCode;
    unverified.generationMeta.fallbackReason = `قضية مولّدة بالذكاء الاصطناعي من غير تحقق منطقي كامل (المراجع رفضها: ${bestCandidate.hardFailureCode}). تقدر تلعبها، أو جرّب توليد تاني.`;
    console.info(
      `[EBI CaseGen] returning unverified_ai fallback category=${params.category} suspects=${suspectCount} attempts=${finalAttemptsUsed} code=${bestCandidate.hardFailureCode}`,
    );
    if (telemetry) {
      const lastAttemptKind = attemptKinds[attemptKinds.length - 1]?.kind;
      telemetry.servedFrom = 'unverified_ai';
      telemetry.provenance = 'ai';
      telemetry.verification = 'structural_only';
      telemetry.verificationSource =
        lastAttemptKind === 'skipped_no_verifier_time'
          ? 'verifier_skipped_deadline'
          : telemetry.verifierRan
            ? 'verifier_rejected'
            : 'verifier_unavailable';
    }
    await setSharedCachedCase(cacheKey, unverified);
    return unverified;
  }

  const warmFallback = takeFromWarmPool({
    category: params.category,
    suspectCount,
    excludeCaseIds: params.excludeCaseIds,
  });
  if (warmFallback) {
    console.info(
      `[EBI CaseGen] serving warm-pool AI case category=${params.category} suspects=${suspectCount}`,
    );
    if (telemetry) {
      telemetry.servedFrom = 'warm_pool';
      telemetry.provenance = 'ai';
      telemetry.verifierRan = false;
      telemetry.verification = warmFallback.generationMeta.verifiedByAi
        ? 'ai'
        : 'structural_only';
    }
    return ensureForensic(warmFallback);
  }

  // Fallback gracefully after exhausting generation/verification attempts
  const fallback = buildFallbackCase({
    seed: cleanSeed,
    category: params.category,
    egyptianSetting: params.egyptianSetting,
    suspectCount,
    excludeCaseIds: params.excludeCaseIds,
    fallbackReason: `التوليد فشل بعد ${finalAttemptsUsed} محاولات: ${lastErrorReason} تم التحويل للوضع الاحتياطي.`,
  });
  fallback.generationMeta.attempts = finalAttemptsUsed;
  fallback.generationMeta.failureReason = lastFailureCode;
  if (telemetry) {
    telemetry.servedFrom = 'fallback';
    telemetry.provenance = 'fallback';
    telemetry.fallbackReason = lastFailureCode;
  }
  await setSharedCachedCase(fallbackCacheKey, fallback, 120);
  return fallback;
}

export function classifyVerifierFailure(err: unknown): RecheckReasonCode {
  const statusCode =
    typeof (err as { statusCode?: unknown })?.statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : undefined;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (statusCode === 429 || /\b429\b|rate[\s_-]?limit|quota/i.test(msg)) {
    return 'rate_limited';
  }
  if (/timed out|timeout|aborted|deadline/i.test(msg)) {
    return 'unavailable';
  }
  if (
    (statusCode !== undefined && (statusCode >= 500 || statusCode === 404)) ||
    /HTTP \d{3}/i.test(msg) ||
    /fetch|network|ENOTFOUND|ECONN|unavailable|LlmModelUnavailableError/i.test(
      msg,
    )
  ) {
    return 'provider_unavailable';
  }
  return 'unavailable';
}

/**
 * Host-triggered deterministic AI recheck for an already-served unverified AI case.
 * Never mutates `id`, `solution`, `suspects`, or `clues` — only updates verification metadata when accepted.
 */
export async function recheckServedCase(params: {
  caseData: GeneratedCase;
  suspectCount?: number;
  llmCaller?: LlmCaller;
  deadlineAt?: number;
}): Promise<{
  status: 'rechecked' | 'rejected';
  caseData: GeneratedCase;
  verificationSource: VerificationSource;
  verifiedByAi: boolean;
  verifierRan: boolean;
  verifyMs: number;
  reasonCode?: RecheckReasonCode;
}> {
  const suspectCount = clampSuspectCount(
    params.suspectCount ?? params.caseData.suspects.length,
  );
  const budget = planCaseGenBudget(suspectCount);
  const deadlineAt = params.deadlineAt ?? Date.now() + budget.deadlineMs;
  const providersAvailable =
    Boolean(params.llmCaller) || getAvailableProviders().length > 0;
  const decision = resolveCacheRecheckDecision({
    samplingDue: true,
    cachedVerified: params.caseData.generationMeta.verifiedByAi === true,
    canVerify: providersAvailable,
    remainingMs: deadlineAt - Date.now(),
    minVerifierMs: budget.minVerifierMs,
  });

  if (!decision.recheck) {
    const verificationSource: VerificationSource =
      decision.reason === 'deadline'
        ? 'verifier_skipped_deadline'
        : decision.reason === 'no_verifier'
          ? 'verifier_unavailable'
          : 'already_verified';
    return {
      status: 'rejected',
      caseData: params.caseData,
      verificationSource,
      verifiedByAi: params.caseData.generationMeta.verifiedByAi === true,
      verifierRan: false,
      verifyMs: 0,
      reasonCode:
        decision.reason === 'no_verifier'
          ? 'provider_unavailable'
          : 'unavailable',
    };
  }

  const llmCaller = params.llmCaller ?? callLlmJson;
  const verTimeoutMs = Math.max(
    1_000,
    Math.min(budget.verifierCapMs, deadlineAt - Date.now() - 500),
  );
  const verStart = Date.now();
  try {
    const verdict = await verifyCaseWithAi(
      params.caseData,
      llmCaller,
      verTimeoutMs,
      { deadlineAt },
    );
    const verificationMs = Math.max(1, Date.now() - verStart);
    const acceptance = decideCaseAcceptance({
      verdict,
      candidate: params.caseData,
      attempt: 1,
    });
    if (acceptance.accepted) {
      const updated = applyVerificationMeta(
        {
          ...params.caseData,
          generationMeta: {
            ...params.caseData.generationMeta,
            verifiedByAi: true,
            verifierConclusion:
              'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.',
          },
        },
        { verifierRan: true, verificationMs },
      );
      return {
        status: 'rechecked',
        caseData: updated,
        verificationSource: 'cache_recheck',
        verifiedByAi: true,
        verifierRan: true,
        verifyMs: verificationMs,
      };
    }
    return {
      status: 'rejected',
      caseData: params.caseData,
      verificationSource: 'cache_recheck_rejected',
      verifiedByAi: false,
      verifierRan: true,
      verifyMs: verificationMs,
      reasonCode: 'rejected',
    };
  } catch (err) {
    const verificationMs = Math.max(1, Date.now() - verStart);
    const reasonCode = classifyVerifierFailure(err);
    const statusCode = (err as { statusCode?: unknown })?.statusCode ?? '-';
    const provider = (err as { provider?: unknown })?.provider ?? 'unknown';
    const model = (err as { model?: unknown })?.model ?? 'unknown';
    console.warn(
      '[EBI Recheck] provider failure provider=%s model=%s status=%s kind=%s',
      provider,
      model,
      statusCode,
      reasonCode,
    );
    return {
      status: 'rejected',
      caseData: params.caseData,
      verificationSource: 'verifier_unavailable',
      verifiedByAi: false,
      verifierRan: false,
      verifyMs: verificationMs,
      reasonCode,
    };
  }
}
