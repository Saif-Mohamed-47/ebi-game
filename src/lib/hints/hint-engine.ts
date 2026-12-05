import { formatContradictionText } from '@/lib/cases/case-shape';
import { createSeededRng } from '@/lib/cases/case-validator';
import {
  callLlmJson,
  getAvailableProviders,
  type LlmJsonCallOptions,
  type LlmJsonCallResult,
} from '@/lib/llm/provider';
import {
  containsForeignScriptCharacters,
  stripForeignScriptCharacters,
} from '@/lib/security/text-sanitize';
import { generateId } from '@/lib/room-code';
import type { GeneratedCase } from '@/types/cases';
import type {
  HintConsequence,
  HintPreviewOffer,
  HintRecord,
  HintTier,
  InterrogationReplyMode,
  InvestigationProgress,
  Player,
} from '@/types/game';

export type HintLlmCaller = <T>(
  options: LlmJsonCallOptions,
) => Promise<LlmJsonCallResult<T>>;

export const HINT_TIER_META: Record<
  HintTier,
  { labelAr: string; subtitleAr: string; riskLabelAr: string }
> = {
  1: {
    labelAr: 'تلميح خفيف',
    subtitleAr: 'يوجه نظركم لخيط أو يبعد دليل مضلل',
    riskLabelAr: 'تمن رخيص',
  },
  2: {
    labelAr: 'تلميح أقوى',
    subtitleAr: 'يكشف تناقض أساسي أو يضيّق دايرة الشك',
    riskLabelAr: 'تمن متوسط/عالي',
  },
  3: {
    labelAr: 'شبه الحل',
    subtitleAr: 'شرح الحيلة بدون اسم الجاني',
    riskLabelAr: 'مخاطرة كبيرة جداً',
  },
};

function pickDisposableClue(
  caseData: GeneratedCase,
  lostClueIds: string[],
): { id: string; title: string } | null {
  const remaining = caseData.clues.filter(
    (c) => !lostClueIds.includes(c.id) && c.decisive !== true,
  );
  const coreRemaining = caseData.clues.filter(
    (c) => !lostClueIds.includes(c.id) && !c.isRedHerring,
  );

  // Never break solvability: keep at least 2 core non-red-herring clues untouched and never pick decisive
  const redHerring = remaining.find((c) => c.isRedHerring);
  if (redHerring) {
    return { id: redHerring.id, title: redHerring.title };
  }
  if (coreRemaining.length >= 3) {
    const candidate = [...coreRemaining]
      .reverse()
      .find((c) => c.decisive !== true && c.id !== caseData.keyClueId);
    if (candidate) {
      return { id: candidate.id, title: candidate.title };
    }
  }
  return null;
}

/**
 * Generates a fair, transparent preview of the exact in-story cost BEFORE the player confirms.
 */
export function buildHintPreviewOffer(params: {
  caseData: GeneratedCase;
  tier: HintTier;
  players: Player[];
  investigation: InvestigationProgress;
  refusingSuspectIds: string[];
  requestingPlayerId: string;
}): HintPreviewOffer {
  const {
    caseData,
    tier,
    players,
    investigation,
    refusingSuspectIds,
    requestingPlayerId,
  } = params;

  const hintsCount = investigation.revealedHints.length;
  const rng = createSeededRng(`${caseData.seed}:hint:${tier}:${hintsCount}`);
  const meta = HINT_TIER_META[tier];

  const availableSuspects = caseData.suspects.filter(
    (s) => !refusingSuspectIds.includes(s.id),
  );
  const disposableClue = pickDisposableClue(caseData, investigation.lostClueIds);

  const eligibleVoters = players.filter(
    (p) => !investigation.blockedVoterIds.includes(p.id),
  );
  const targetVoter =
    eligibleVoters.length >= 2
      ? (eligibleVoters.find((p) => p.id === requestingPlayerId) ??
        eligibleVoters[0])
      : null;

  let consequence: HintConsequence;

  if (tier === 1) {
    const useTimeCut = hintsCount % 2 === 1 && investigation.discussionDurationSeconds > 90;
    consequence = useTimeCut
      ? {
          type: 'time_cut',
          titleAr: 'ضغط وقت في المكتب',
          descriptionAr:
            'الاستعانة بتحليل إضافي هياخد وقت من النقاش: خصم 25 ثانية من وقت غرفة النقاش.',
          pointsPenalty: 0,
          timeCutSeconds: 25,
        }
      : {
          type: 'room_points_penalty',
          titleAr: 'خصم نقاط استعانة',
          descriptionAr: 'خصم نقطة واحدة من رصيد الغرفة في لوحة الترتيب.',
          pointsPenalty: 1,
          timeCutSeconds: 0,
        };
  } else if (tier === 2) {
    const roll = Math.floor(rng() * 3);
    if (roll === 0 && availableSuspects.length >= 2) {
      const targetSuspect =
        availableSuspects[Math.floor(rng() * availableSuspects.length)];
      consequence = {
        type: 'suspect_lawyer',
        titleAr: 'المشتبه فيه جاب محامي!',
        descriptionAr: `"${targetSuspect.name}" اتنبه إنكم بتضغطوا عليه وجاب محامي: هيرفض يتكلم في الدور الجاي + خصم نقطتين من الغرفة.`,
        pointsPenalty: 2,
        timeCutSeconds: 0,
        affectedSuspectId: targetSuspect.id,
        affectedSuspectName: targetSuspect.name,
      };
    } else if (roll === 1 && disposableClue) {
      consequence = {
        type: 'clue_lost',
        titleAr: 'دليل بيبرد ويضيع!',
        descriptionAr: `عشان نجيب التلميح ده بسرعة، الدليل "${disposableClue.title}" هيبرد ويتمسح من اللوحة + خصم نقطتين من الغرفة.`,
        pointsPenalty: 2,
        timeCutSeconds: 0,
        affectedClueId: disposableClue.id,
        affectedClueTitle: disposableClue.title,
      };
    } else {
      consequence = {
        type: 'time_cut',
        titleAr: 'تأخير إداري وضغط وقت',
        descriptionAr:
          'خصم 40 ثانية من وقت النقاش + خصم نقطتين من رصيد الغرفة بالكامل.',
        pointsPenalty: 2,
        timeCutSeconds: 40,
      };
    }
  } else {
    // Tier 3: expensive dramatic consequence
    const roll = Math.floor(rng() * 3);
    if (roll === 0 && targetVoter) {
      consequence = {
        type: 'voter_blocked',
        titleAr: 'حرمان من التصويت + خصم نقاط!',
        descriptionAr: `الإجراء السري ده عليه تمن تقيل: "${targetVoter.name}" هيتحرم من التصويت في الجولة دي + خصم 4 نقاط من الغرفة.`,
        pointsPenalty: 4,
        timeCutSeconds: 0,
        affectedPlayerId: targetVoter.id,
        affectedPlayerName: targetVoter.name,
      };
    } else if (roll === 1 && disposableClue) {
      consequence = {
        type: 'media_leak',
        titleAr: 'تسريب للجرايد! الجاني بيتحرك',
        descriptionAr: `الجرايد سرّبت الخبر والجاني اتصرف بسرعة: الدليل "${disposableClue.title}" ضاع + خصم 45 ثانية من النقاش + خصم 5 نقاط من الغرفة.`,
        pointsPenalty: 5,
        timeCutSeconds: 45,
        affectedClueId: disposableClue.id,
        affectedClueTitle: disposableClue.title,
      };
    } else {
      consequence = {
        type: 'room_points_penalty',
        titleAr: 'تكلفة عالية على المكتب كله',
        descriptionAr:
          'خصم 6 نقاط من الغرفة بالكامل + تقليل وقت النقاش 45 ثانية.',
        pointsPenalty: 6,
        timeCutSeconds: 45,
      };
    }
  }

  return {
    id: generateId('hint_offer'),
    tier,
    tierLabelAr: meta.labelAr,
    consequence,
  };
}

export function buildOfflineHintText(
  caseData: GeneratedCase,
  tier: HintTier,
): string {
  const redHerring = caseData.clues.find((c) => c.isRedHerring);
  const firstContradiction = caseData.contradictions[0];

  if (tier === 1) {
    if (redHerring) {
      return `تلميح خفيف: فيه دليل في الجولة ${redHerring.round} مش هو المفتاح — ما تضيعوش وقتكم عليه وركّزوا أكتر في مقارنة كلام المشتبه فيهم.`;
    }
    return 'تلميح خفيف: ارجعوا لأدلة الجولة 1 و2 بتركيز، وتأكدوا مين حجة غيابه ما فيهاش شاهد حقيقي.';
  }

  if (tier === 2) {
    const keyLabelMap = {
      time: 'التوقيت',
      place: 'المكان',
      object: 'الأشياء والأدوات',
      person: 'الأشخاص والشهود',
    } as const;
    const claimType =
      firstContradiction && typeof firstContradiction !== 'string'
        ? keyLabelMap[firstContradiction.claimKey]
        : 'التوقيت والمكان';
    const refClue =
      firstContradiction && typeof firstContradiction !== 'string'
        ? caseData.clues.find((c) => c.id === firstContradiction.refutingClueId)
        : undefined;
    return `تلميح أقوى: ركّزوا في مقارنة (${claimType}) مع أدلة الجولة ${refClue?.round ?? 2} — اسألوا نفس الشخص سؤالين مترابطين عن نفس النقطة عشان يبان التعارض.`;
  }

  // Tier 3: trick explanation ONLY (never culprit name, role, or telltaleFlaw)
  return `تلميح شبه الحل (تحذير): الحيلة الجنائية في القضية هي "${caseData.trickName}". راجعوا مين اللي حجة غيابه بتتعارض مع طريقة تنفيذ الحيلة دي.`;
}

export async function confirmAndGenerateHint(params: {
  caseData: GeneratedCase;
  offer: HintPreviewOffer;
  requestedByPlayerId: string;
  requestedByPlayerName: string;
  forceOffline?: boolean;
  llmCaller?: HintLlmCaller;
}): Promise<HintRecord> {
  const { caseData, offer, requestedByPlayerId, requestedByPlayerName } = params;
  const llmCaller = params.llmCaller ?? callLlmJson;
  const hasCustomCaller = Boolean(params.llmCaller);
  const providersAvailable = hasCustomCaller || getAvailableProviders().length > 0;

  let hintText = buildOfflineHintText(caseData, offer.tier);
  let mode: InterrogationReplyMode = 'offline_scripted';

  if (providersAvailable && !params.forceOffline) {
    try {
      const tierInstruction =
        offer.tier === 1
          ? 'تلميح خفيف جداً: يبعد اللاعبين عن دليل مضلل أو ينبههم لتفصيلة عامة من غير ذكر اسم الجاني.'
          : offer.tier === 2
            ? 'تلميح أقوى: يربط بين دليلين أو يكشف تناقض واضح في حجة الغياب من غير ما يقول اسم الجاني مباشرة.'
            : 'تلميح شبه الحل: يشير بوضوح كبير لطريقة تنفيذ الحيلة ونقطة ضعف الجاني الحاسمة من غير ما يكتب "الجاني هو فلان" حرفياً.';

      const culpritSuspect = caseData.suspects.find((s) => s.isCulprit);
      const culpritName =
        caseData.solution?.culpritName ?? culpritSuspect?.name ?? '';

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { data, provider } = await llmCaller<{ hintText?: string }>({
          systemPrompt: `أنت ضابط الإشراف في لعبة EBI. المطلوب تكتب تلميحاً ذكياً بالعامية المصرية للاعبين حسب المستوى المطلوب، مع احترام وقائع القضية بدقة. ممنوع ذكر اسم الجاني أبداً، واستخدم العربية والإنجليزية/الأرقام فقط بدون أي حروف صينية أو غريبة. أرجع JSON صافي فقط: {"hintText": "..."}`,
          userPrompt: `القضية: ${caseData.title}
الحيلة: ${caseData.trickName}
التناقضات: ${caseData.contradictions.map((c) => (typeof c === 'string' ? c : formatContradictionText(c))).join(' | ')}
الجاني الحقيقي (للمعرفة فقط — ممنوع ذكر اسمه): ${culpritName} (${culpritSuspect?.telltaleFlaw ?? ''})
الأدلة المضللة: ${caseData.clues.filter((c) => c.isRedHerring).map((c) => `${c.title}: ${c.innocentExplanation}`).join(' | ')}

المطلوب (${offer.tierLabelAr}): ${tierInstruction}`,
          temperature: 0.4,
          maxTokens: 1024,
          timeoutMs: 8000,
          maxRetries: 1,
        });

        let candidateHint = data.hintText?.trim();
        if (candidateHint && containsForeignScriptCharacters(candidateHint)) {
          if (attempt === 0) continue;
          candidateHint = stripForeignScriptCharacters(candidateHint);
        }
        const leaksCulpritName =
          Boolean(culpritName) &&
          Boolean(candidateHint) &&
          candidateHint!.includes(culpritName);

        if (candidateHint && candidateHint.length >= 6 && !leaksCulpritName) {
          hintText = candidateHint;
          mode = provider === 'groq' ? 'ai_groq' : 'ai_gemini';
          break;
        }
        break;
      }
    } catch {
      // Keep crisp offline hint text
    }
  }

  return {
    id: generateId('hint'),
    tier: offer.tier,
    tierLabelAr: offer.tierLabelAr,
    hintText,
    consequence: offer.consequence,
    requestedByPlayerId,
    requestedByPlayerName,
    mode,
    createdAt: Date.now(),
  };
}
