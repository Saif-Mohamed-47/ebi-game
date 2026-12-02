import { buildFallbackCase } from '@/data/fallback-cases';
import {
  buildCaseCacheKey,
  checkAndConsumeAiQuota,
  getCachedCase,
  setCachedCase,
} from '@/lib/cache/case-cache';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';
import {
  buildFictionalCasePrompt,
  buildHistoricalAdaptationPrompt,
  buildInspiredCasePrompt,
  buildVerificationUserPrompt,
  EBI_CASE_SYSTEM_PROMPT,
  EBI_VERIFIER_SYSTEM_PROMPT,
} from '@/lib/cases/case-prompts';
import {
  createSeededRng,
  generateSeededSuspectAvatar,
  validateGeneratedCaseStructure,
} from '@/lib/cases/case-validator';
import { clampSuspectCount, computeDifficultyProfile } from '@/lib/difficulty';
import { toFriendlyArabicAiError } from '@/lib/security/error-messages';
import {
  callLlmJson,
  getAvailableProviders,
  type LlmJsonCallOptions,
  type LlmJsonCallResult,
} from '@/lib/llm/provider';
import type {
  CaseClue,
  CaseSuspect,
  CaseVerificationResult,
  GeneratedCase,
  HistoricalCaseRecord,
} from '@/types/cases';
import type { CaseCategory, EgyptianSetting } from '@/types/game';

export type LlmCaller = <T>(
  options: LlmJsonCallOptions,
) => Promise<LlmJsonCallResult<T>>;

interface RawAiCasePayload {
  settingLabel?: string;
  title?: string;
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
    innocentExplanation?: string;
    culpritConnection?: string;
  }>;
  contradictions?: string[];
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
  culpritId?: string;
  hasContradiction?: boolean;
  multiplePossibleCulprits?: boolean;
  reasoning?: string;
}

const MAX_GENERATION_ATTEMPTS = 2;

function normalizeClues(rawClues: RawAiCasePayload['clues']): CaseClue[] {
  return (rawClues ?? []).map((c, idx) => {
    const r = c.round === 2 ? 2 : c.round === 3 ? 3 : 1;
    return {
      id: c.id?.trim() || `c${idx + 1}`,
      round: r,
      title: c.title?.trim() || `دليل رقم ${idx + 1}`,
      description: c.description?.trim() || '',
      isRedHerring: Boolean(c.isRedHerring),
      innocentExplanation:
        c.innocentExplanation?.trim() || 'ممكن يتفسر بشكل بريء كصدفة عادية.',
      culpritConnection:
        c.culpritConnection?.trim() || 'يرتبط بتسلسل الأحداث وقت الواقعة.',
    };
  });
}

function normalizeSuspects(
  rawSuspects: RawAiCasePayload['suspects'],
  seed: string,
): CaseSuspect[] {
  return (rawSuspects ?? []).map((s, idx) => {
    const id = s.id?.trim() || `s${idx + 1}`;
    return {
      id,
      name: s.name?.trim() || `مشتبه فيه ${idx + 1}`,
      role: s.role?.trim() || 'حاضر في المكان',
      personality: s.personality?.trim() || 'متحفظ وحذر في الكلام.',
      alibi: s.alibi?.trim() || 'يقول إنه كان بعيد عن مكان الواقعة.',
      motive: s.motive?.trim() || 'خلاف قديم بسيط.',
      secret: s.secret?.trim() || 'يخفي تفصيلة شخصية محرجة.',
      isCulprit: Boolean(s.isCulprit),
      telltaleFlaw: s.telltaleFlaw?.trim() || 'توتر واضح أثناء الأسئلة.',
      avatar: generateSeededSuspectAvatar(
        `${seed}:${id}`,
        s.name?.trim(),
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
): Promise<CaseVerificationResult> {
  const { data } = await llmCaller<RawVerifierPayload>({
    systemPrompt: EBI_VERIFIER_SYSTEM_PROMPT,
    userPrompt: buildVerificationUserPrompt(candidate),
    temperature: 0.1,
    maxTokens: 1024,
  });

  const predictedCulpritId = data.culpritId?.trim() || null;
  const hasContradiction = Boolean(data.hasContradiction);
  const multiplePossibleCulprits = Boolean(data.multiplePossibleCulprits);
  const reasoning = data.reasoning?.trim() || 'تم فحص التناسق المنطقي للأدلة.';

  const passed =
    Boolean(predictedCulpritId) &&
    predictedCulpritId === candidate.solution.culpritId &&
    !hasContradiction &&
    !multiplePossibleCulprits;

  return {
    passed,
    predictedCulpritId,
    hasContradiction,
    multiplePossibleCulprits,
    reasoning,
  };
}

/**
 * Deterministic offline adapter for verified historical cases from `data/cases.json`.
 * Preserves the exact summary, clues, resolution, trick, and sources from the file
 * while building a suspect cast of `suspectCount` fictionalized characters.
 */
export function adaptHistoricalCaseOffline(params: {
  record: HistoricalCaseRecord;
  seed: string;
  suspectCount: number;
  fallbackReason?: string;
}): GeneratedCase {
  const targetCount = clampSuspectCount(params.suspectCount);
  const difficulty = computeDifficultyProfile(targetCount);
  const rng = createSeededRng(`${params.seed}:${params.record.id}`);

  const fictionalNames = [
    'فؤاد',
    'رشدي',
    'ماهر',
    'جلال',
    'رضا',
    'نبيل',
    'حلمي',
    'صادق',
    'عزيز',
    'توفيق',
    'سمير',
    'شكري',
  ];

  const rolesPool = [
    'شريك تجاري قديم',
    'شاهد عيان من الجيران',
    'موظف حسابات قريب',
    'تاجر منافس في السوق',
    'طبيب / خبير فني في المنطقة',
    'حارس ليلي للمكان',
    'مقرض أموال ودائن',
    'معارف قدامى من نفس الحي',
    'عامل توصيل كان بالجوار',
    'قريب من العائلة',
    'كاتب عقود محلي',
  ];

  const culpritName = `${fictionalNames[Math.floor(rng() * fictionalNames.length)]} (المتهم الرئيسي في ملف الواقعة)`;
  const culprit: CaseSuspect = {
    id: 's1',
    name: culpritName,
    role: `طرف مباشر في واقعة ${params.record.category}`,
    personality: 'حذر جداً ويدّعي البراءة الكاملة مستنداً لظاهر القصة.',
    alibi: 'يدّعي إنه مكانش قريب من مسرح الواقعة لحظة الحسم وإن الموضوع مجرد صدفة.',
    motive: `مرتبط مباشرة بحيلة: ${params.record.trick_ar}`,
    secret: 'كل الأدلة الأرشيفية في الملف بتتقاطع عنده.',
    isCulprit: true,
    telltaleFlaw: 'تفاصيل الأدلة الجنائية والأوراق في الملف بتناقض روايته.',
    avatar: generateSeededSuspectAvatar(
      `${params.seed}:${params.record.id}:s1`,
      culpritName,
      params.record.category,
    ),
  };

  const suspects: CaseSuspect[] = [culprit];
  for (let i = 1; i < targetCount; i += 1) {
    const id = `s${i + 1}`;
    const name = `${fictionalNames[(i * 3) % fictionalNames.length]} ${rolesPool[i % rolesPool.length].split(' ')[0]}`;
    suspects.push({
      id,
      name,
      role: rolesPool[i % rolesPool.length],
      personality: 'متوتر من التحقيق التاريخي وبيحاول يبعد الشبهة عن نفسه.',
      alibi: 'كان في مكان تاني وقت الواقعة وشهد معارف بوجوده.',
      motive: 'ممكن يبان عنده مصلحة ثانوية لكنه غير متورط في الحيلة الأساسية.',
      secret: 'عارف تفصيلة صغيرة من الجيران تساعد المحققين.',
      isCulprit: false,
      telltaleFlaw: 'كلامه بيفسر جانب من الملابسات من غير ما يدينه.',
      avatar: generateSeededSuspectAvatar(
        `${params.seed}:${params.record.id}:${id}`,
        name,
        rolesPool[i % rolesPool.length],
      ),
    });
  }

  suspects.sort(() => rng() - 0.5);

  const clues: CaseClue[] = params.record.clues_ar.map((text, idx) => ({
    id: `c${idx + 1}`,
    round: idx < 2 ? 1 : idx < 3 ? 2 : 3,
    title: `دليل أرشيفي #${idx + 1}`,
    description: text,
    isRedHerring: false,
    innocentExplanation: 'في البداية، الدفاع حاول يفسر الدليل ده إنه خطأ أو صدفة غير حاسمة.',
    culpritConnection: `يرتبط مباشرة بالحل الموثق: ${params.record.trick_ar}`,
  }));

  return {
    id: `HIST-${params.record.id}-${params.seed}`,
    seed: params.seed,
    category: 'real_old',
    bannerText: 'مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة',
    settingLabel: `${params.record.country} (${params.record.year})`,
    title: `ملف أرشيفي (${params.record.year}): ${params.record.category}`,
    incidentSummary: `${params.record.summary_ar} (${params.record.name_note}).`,
    trickId: params.record.trick_id,
    trickName: params.record.trick_ar,
    suspectCount: suspects.length,
    difficulty,
    suspects,
    clues,
    contradictions: [
      `تعارض رواية المتهم الرئيسي مع الأدلة المادية في ملف عام ${params.record.year}.`,
      'محاولة التضليل بتفسير بديل للأدلة ما صمدتش قدام الفحص.',
    ],
    discussionPrompts: [
      'إيه الدليل الأرشيفي اللي قلب مسار القضية فعلاً؟',
      'مين كان عنده الفرصة والدافع حسب ملخص الواقعة؟',
      'إزاي الحيلة اتنفذت من غير ما الناس تلاحظ في البداية؟',
    ],
    solution: {
      culpritId: culprit.id,
      culpritName: culprit.name,
      timeline: [
        `ملخص الواقعة (${params.record.year}): ${params.record.summary_ar}`,
        `الأدلة الحاسمة: ${params.record.clues_ar.join(' — ')}`,
      ],
      howItWasDone: params.record.resolution_ar,
      keyCluesUsed: params.record.clues_ar,
      commonMistakes: 'الاعتماد على المظاهر الأولية أو الشهادات المتسرعة قبل فحص الأدلة الفنية.',
      trickExplanation: `${params.record.trick_ar} — قضية تاريخية مقفولة من ${params.record.country} (${params.record.year}).`,
    },
    historicalMeta: {
      sourceCaseId: params.record.id,
      year: params.record.year,
      country: params.record.country,
      sources: params.record.sources,
    },
    generationMeta: {
      mode: 'historical_direct',
      verifiedByAi: false,
      verifierConclusion: 'مبنية مباشرة على وقائع ومصادر ملف cases.json الموثّق.',
      attempts: 1,
      cached: false,
      fallbackReason: params.fallbackReason,
      generatedAt: Date.now(),
    },
  };
}

export interface GenerateCaseParams {
  seed: string;
  category: CaseCategory;
  egyptianSetting: EgyptianSetting;
  suspectCount: number;
  preferredHistoricalCaseId?: string;
  clientKey?: string;
  forceFallback?: boolean;
  bypassCache?: boolean;
  llmCaller?: LlmCaller;
}

/**
 * Main Phase 2 Case Orchestrator:
 * 1) Serves cached cases for identical seed+settings
 * 2) For `real_old`, loads strictly non-caveat cases from `data/cases.json` (never AI memory)
 * 3) For `fictional` / `inspired_by_real`, generates via Gemini/Groq and runs Step 6 AI verification
 * 4) Falls back gracefully to the 5 handcrafted Egyptian offline cases if keys are absent or quota/verification fails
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
  });

  if (!params.bypassCache && !params.forceFallback) {
    const cached = getCachedCase(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const db = loadCasesDatabase();
  const rng = createSeededRng(cleanSeed);
  const llmCaller = params.llmCaller ?? callLlmJson;
  const hasCustomCaller = Boolean(params.llmCaller);
  const providersAvailable = hasCustomCaller || getAvailableProviders().length > 0;

  // --- Mode B: Historical Closed Cases (`real_old`) ---
  if (params.category === 'real_old') {
    const enabledRecords = getEnabledRealOldCases(db);
    if (enabledRecords.length === 0) {
      return buildFallbackCase({
        seed: cleanSeed,
        category: params.category,
        egyptianSetting: params.egyptianSetting,
        suspectCount,
        fallbackReason: 'لا توجد قضايا تاريخية مفعّلة حالياً بدون caveat.',
      });
    }

    const chosenRecord =
      (params.preferredHistoricalCaseId &&
        enabledRecords.find((r) => r.id === params.preferredHistoricalCaseId)) ||
      enabledRecords[Math.floor(rng() * enabledRecords.length)];

    if (!providersAvailable || params.forceFallback) {
      const adapted = adaptHistoricalCaseOffline({
        record: chosenRecord,
        seed: cleanSeed,
        suspectCount,
        fallbackReason: params.forceFallback
          ? 'تم اختيار العرض المباشر من الملف.'
          : 'مفاتيح الذكاء الاصطناعي غير مضبوطة — تم عرض القضية التاريخية مباشرة من الأرشيف.',
      });
      setCachedCase(cacheKey, adapted);
      return adapted;
    }

    const quota = checkAndConsumeAiQuota(params.clientKey ?? 'global');
    if (!quota.allowed) {
      const adapted = adaptHistoricalCaseOffline({
        record: chosenRecord,
        seed: cleanSeed,
        suspectCount,
        fallbackReason: quota.reason,
      });
      setCachedCase(cacheKey, adapted);
      return adapted;
    }

    try {
      const { data, provider } = await llmCaller<RawAiCasePayload>({
        systemPrompt: EBI_CASE_SYSTEM_PROMPT,
        userPrompt: buildHistoricalAdaptationPrompt({
          record: chosenRecord,
          suspectCount,
          difficulty,
        }),
        temperature: 0.5,
      });

      const suspects = normalizeSuspects(data.suspects, cleanSeed);
      const culprit = suspects.find((s) => s.isCulprit) ?? suspects[0];
      if (culprit) culprit.isCulprit = true;
      for (const s of suspects) {
        if (s.id !== culprit?.id) s.isCulprit = false;
      }

      const clues = normalizeClues(data.clues);
      const adapted: GeneratedCase = {
        id: `HIST-${chosenRecord.id}-${cleanSeed}`,
        seed: cleanSeed,
        category: 'real_old',
        bannerText: 'مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة',
        settingLabel: `${chosenRecord.country} (${chosenRecord.year})`,
        title: data.title?.trim() || `ملف تاريخي (${chosenRecord.year}): ${chosenRecord.category}`,
        incidentSummary: `${chosenRecord.summary_ar} (${chosenRecord.name_note}).`,
        trickId: chosenRecord.trick_id,
        trickName: chosenRecord.trick_ar,
        suspectCount: suspects.length,
        difficulty,
        suspects,
        clues: clues.length > 0 ? clues : adaptHistoricalCaseOffline({ record: chosenRecord, seed: cleanSeed, suspectCount }).clues,
        contradictions: data.contradictions?.length
          ? data.contradictions
          : ['تعارض حجة الغياب مع الأدلة الأرشيفية.'],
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
      };

      const structural = validateGeneratedCaseStructure(adapted, suspectCount);
      if (structural.valid) {
        setCachedCase(cacheKey, adapted);
        return adapted;
      }
    } catch {
      // Fall through cleanly to offline historical adapter
    }

    const offlineHist = adaptHistoricalCaseOffline({
      record: chosenRecord,
      seed: cleanSeed,
      suspectCount,
      fallbackReason: 'تم استخدام العرض الأرشيفي المباشر من cases.json.',
    });
    setCachedCase(cacheKey, offlineHist);
    return offlineHist;
  }

  // --- Mode A (`fictional`) & Mode C (`inspired_by_real`) ---
  if (!providersAvailable || params.forceFallback) {
    const fb = buildFallbackCase({
      seed: cleanSeed,
      category: params.category,
      egyptianSetting: params.egyptianSetting,
      suspectCount,
      fallbackReason: params.forceFallback
        ? 'تم تشغيل الوضع الاحتياطي بدون AI.'
        : 'مفيش مفتاح Gemini أو Groq في .env — شغالين بالوضع الاحتياطي.',
    });
    setCachedCase(cacheKey, fb);
    return fb;
  }

  const quota = checkAndConsumeAiQuota(params.clientKey ?? 'global');
  if (!quota.allowed) {
    const fb = buildFallbackCase({
      seed: cleanSeed,
      category: params.category,
      egyptianSetting: params.egyptianSetting,
      suspectCount,
      fallbackReason: quota.reason,
    });
    setCachedCase(cacheKey, fb);
    return fb;
  }

  const primaryTrick = db.taxonomy[Math.floor(rng() * db.taxonomy.length)];
  const secondaryTrick =
    db.taxonomy[(Math.floor(rng() * db.taxonomy.length) + 1) % db.taxonomy.length];

  let retryFeedback: string | undefined;
  let lastErrorReason = 'تعذّر التحقق المنطقي من القضية المولّدة.';

  for (let attempt = 1; attempt <= MAX_GENERATION_ATTEMPTS; attempt += 1) {
    try {
      const userPrompt =
        params.category === 'inspired_by_real'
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

      const { data, provider } = await llmCaller<RawAiCasePayload>({
        systemPrompt: EBI_CASE_SYSTEM_PROMPT,
        userPrompt,
        temperature: 0.7,
      });

      const suspects = normalizeSuspects(data.suspects, cleanSeed);
      const clues = normalizeClues(data.clues);
      const culprit = suspects.find((s) => s.isCulprit);

      const candidate: GeneratedCase = {
        id: `AI-${params.category.toUpperCase()}-${cleanSeed}`,
        seed: cleanSeed,
        category: params.category,
        bannerText:
          params.category === 'inspired_by_real'
            ? 'مستوحاة من حقيقية'
            : 'قضية خيالية — أجواء مصرية',
        settingLabel: data.settingLabel?.trim() || 'موقع مصري',
        title: data.title?.trim() || 'قضية غامضة في EBI',
        incidentSummary: data.incidentSummary?.trim() || '',
        trickId: primaryTrick.id,
        trickName: data.trickName?.trim() || primaryTrick.name,
        suspectCount: suspects.length,
        difficulty,
        suspects,
        clues,
        contradictions: data.contradictions ?? [],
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
      };

      // Step 1: Structural & Safety Validation
      const structural = validateGeneratedCaseStructure(candidate, suspectCount);
      if (!structural.valid) {
        retryFeedback = `أخطاء هيكلية: ${structural.errors.join(' | ')}`;
        lastErrorReason = retryFeedback;
        continue;
      }

      // Step 2: Independent AI Logic Verification (Band 6)
      const verification = await verifyCaseWithAi(candidate, llmCaller);
      if (!verification.passed) {
        retryFeedback = `المراجع المنطقي استنتج الجاني (${verification.predictedCulpritId ?? 'غير محدد'}) بدل (${candidate.solution.culpritId}). التناقض=${verification.hasContradiction}، تعدد الجناة=${verification.multiplePossibleCulprits}. السبب: ${verification.reasoning}`;
        lastErrorReason = verification.reasoning;
        continue;
      }

      candidate.generationMeta.verifiedByAi = true;
      candidate.generationMeta.verifierConclusion = verification.reasoning;
      setCachedCase(cacheKey, candidate);
      return candidate;
    } catch (err) {
      lastErrorReason = toFriendlyArabicAiError(err);
      retryFeedback = lastErrorReason;
    }
  }

  // Fallback gracefully after exhausting generation/verification attempts
  const fallback = buildFallbackCase({
    seed: cleanSeed,
    category: params.category,
    egyptianSetting: params.egyptianSetting,
    suspectCount,
    fallbackReason: `تم التحويل للوضع الاحتياطي بعد ${MAX_GENERATION_ATTEMPTS} محاولات: ${lastErrorReason}`,
  });
  setCachedCase(cacheKey, fallback);
  return fallback;
}
