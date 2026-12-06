import { EGYPTIAN_SETTING_OPTIONS } from '@/lib/game-options';
import type {
  CaseClue,
  GeneratedCase,
  HistoricalCaseRecord,
  TrickTaxonomyItem,
} from '@/types/cases';
import type { DifficultyProfile, EgyptianSetting } from '@/types/game';

export const EBI_CASE_SYSTEM_PROMPT = `أنت كاتب ومصمم قضايا غموض محترف للعبة "EBI (Egyptian Bureau of Investigation)" بالعامية المصرية.
قواعد صارمة لا يجوز كسرها أبداً:
1. كل النصوص بالعامية المصرية الواضحة الممتعة (ما عدا أسماء الأدوات أو المصطلحات التقنية).
2. لازم تسمّي الضحية (المجني عليه) وكل المشتبه فيهم والشهود بأسماء مصرية خيالية واقعية واضحة (زي: الأستاذ عاصم، الحاج فؤاد، المهندسة ريم) — ممنوع تماماً أسماء حقيقية لأي ضحايا أو متهمين، وممنوع تماماً عبارات مبهمة زي "المجني عليه (شخصية رقم 1)" أو "شخصية رقم 1" أو "الشاهد رقم 9".
3. استخدم الحروف العربية والأرقام فقط — ممنوع تماماً ظهور أي حروف صينية أو يابانية أو روسية أو خلط حروف لاتينية جوه كلمات عربي (زي شoukry أو الشamy) أو وضع نقط وسط الكلمة (زي الس.وهاجي). استثناء الوحيد هو أسماء الماركات العالمية المعروفة كلمة كاملة لوحدها (زي Rolex أو Mac) فقط عند الحاجة.
4. ممنوع أي قضايا فيها أطفال، اعتداء جنسي، عنف مفرط مؤذي، أو أي شيء يسيء لأهالي الضحايا.
4. يجب أن يكون هناك جاني واحد فقط (isCulprit: true) والباقي أبرياء (isCulprit: false).
5. الجاني لازم يبان بريء في البداية، وكل دليل ضده لازم يكون له تفسير تاني بريء محتمل (innocentExplanation)، عشان في النهاية الكل يقول "كان قدام عينينا!".
6. الحل لازم يتوصل له من الأدلة المعروضة فقط — ممنوع اختراع معلومة مخفية وقت الكشف مش موجودة في الأدلة.
7. أرجع JSON صافي مطابق تماماً للبنية المطلوبة، وتجنب وضع علامات التنصيص المزدوجة (") داخل النصوص العربية (استخدم أقواس «» أو علامات مفردة بدلاً منها عشان صيغة الـ JSON تفضل سليمة 100%).
8. قواعد التحدي والاستجواب الإلزامية:
   (أ) كل تناقض لازم يكون بين شخص واحد وكلامه هو، مبني على تفصيلة واحدة محددة (time / place / object / person)، ومحتاج سؤالين مختلفين في الاستجواب عشان يبان (probeQuestionA ثم probeQuestionB).
   (ب) ممنوع أي دليل في round 1 يثبت أو ينفي حجة غياب الجاني بشكل حاسم (decisive: true ممنوع في round 1).
   (ج) كل مشتبه فيه (الجاني والأبرياء) لازم يكون عنده secret صغير حقيقي يخاف منه، عشان البريء ميبانش مكشوف.
   (د) ممنوع أي مشتبه فيه يقول مين الجاني كحقيقة؛ أقصى حاجة شك شخصي له سبب شخصي.`;

function resolveSettingDescription(setting: EgyptianSetting): string {
  const found = EGYPTIAN_SETTING_OPTIONS.find((s) => s.id === setting);
  if (!found || found.id === 'random') {
    return 'مكان مصري مميز (قهوة بلدي أو فرح شعبي أو يخت في مارينا أو عزبة في الصعيد أو شقة في وسط البلد)';
  }
  return found.label;
}

export const ARABIC_TEXT_CONSTRAINTS = `قيود كتابة إلزامية (تُرفض القضية تلقائياً عند مخالفتها):
- أسماء عربية من كلمتين فقط (مثال: طارق المنشاوي، سارة الحلواني) وممنوع الأرقام بدل الأسماء.
- عربي فقط: ممنوع أي حرف لاتيني جوه كلمة عربية (زي الشamy) وممنوع أي حروف أجنبية غير عربية.
- ممنوع نقط جوه الكلمة، واستخدم مسافة بعد أي اختصار (مثال: د. أحمد مش د.أحمد).`;

export function buildFictionalCasePrompt(params: {
  seed: string;
  setting: EgyptianSetting;
  difficulty: DifficultyProfile;
  trick: TrickTaxonomyItem;
  retryFeedback?: string;
}): string {
  const settingDesc = resolveSettingDescription(params.setting);
  const forensicTestCount = params.difficulty.suspectCount >= 7 ? 5 : 4;
  const sevenSuspectBrevity =
    params.difficulty.suspectCount >= 7
      ? '\n- وضع 7 مشتبهين (مهم جداً): خلي كل حقل نصي مختصر ومباشر (8 إلى 18 كلمة كحد أقصى لكل حقل في المشتبهين والأدلة) عشان الاستجابة تكتمل بسرعة ووضوح.'
      : '';
  return `صمم قضية تحقيق جديدة بالكامل بأجواء مصرية (${settingDesc}) مستخدماً seed: ${params.seed}.
${ARABIC_TEXT_CONSTRAINTS}
مستوى التعقيد المطلوب:
- عدد المشتبه فيهم بالضبط: ${params.difficulty.suspectCount} (واحد بس isCulprit: true).${sevenSuspectBrevity}
- شرط حاسم للتنوع: كل واحد من الـ ${params.difficulty.suspectCount} مشتبه فيهم لازم يكون له دافع مختلف تماماً (motive فريد) وأسلوب كلام وشخصية مختلفة تماماً (personality فريدة) وحجة غياب فريدة ومكان مختلف (alibi فريد). ممنوع تماماً تكرار نفس الدافع أو نفس أسلوب الكلام أو ترك أي حقل ناقص!
- عدد الأدلة بالضبط: ${params.difficulty.cluesCount} موزعة على rounds (1 و 2 و 3):
  * round 1: أدلة مبهمة + دليل مضلل واحد على الأقل (isRedHerring: true) بيشاور على مشتبه بريء (misleadsSuspectId). ممنوع وضع أي دليل حاسم (decisive: true) في round 1.
  * round 2: أدلة جزئية بتضيّق الدايرة.
  * round 3: دليل الحسم (decisive: true) ورقمه يتحط في keyClueId.
- عدد التناقضات البنيوية المطلوبة: ${params.difficulty.contradictionsCount} (واحد على الأقل على الجاني)، وكل تناقض فيه بالظبط الحقول: id, suspectId, claimKey ("time"|"place"|"object"|"person"), claimA, claimB, probeQuestionA, probeQuestionB, refutingClueId. السؤالين بالعامية المصرية الطبيعية ومختلفين عن بعض تماماً (probeQuestionA !== probeQuestionB).
- استخدم فكرة الحيلة الجنائية دي أو ما يشبهها: ${params.trick.name} (${params.trick.desc}).
- قسم الطب الشرعي (forensic): يتولد في نفس الرد ويكون متسق مع الجاني والـ timeline، بس ممنوع تماماً ذكر أي اسم مشتبه أو دور الجاني في baseline أو أسماء التحقيقات، ونافذة وقت الوفاة (from/to بصيغة HH:mm) عرضها >= 90 دقيقة وتحتوي trueTimeOfDeath، وفيها ${forensicTestCount} تحقيقات (واحد على الأقل isDecoy: true) بتكلفة questionCost: 2.
${params.retryFeedback ? `\nتنبيه تصحيحي من المراجع المنطقي (عالج المشكلة دي):\n${params.retryFeedback}\n` : ''}
أعد JSON بهذه البنية بالضبط:
{
  "settingLabel": "اسم المكان المصري بالتحديد",
  "title": "عنوان مثير للقضية",
  "victim": "اسم الضحية أو صاحب المال المسروق الكامل بالعربي",
  "incidentSummary": "ملخص الجريمة أو السرقة والوقت والمكان من غير حرق الحل",
  "trickName": "اسم الحيلة الجنائية بالعربي",
  "suspects": [
    {
      "id": "s1",
      "name": "اسم مصري خيالي",
      "role": "دوره وعلاقته بالضحية",
      "personality": "أسلوب كلامه في التحقيق",
      "alibi": "حجة الغياب اللي بيقولها",
      "motive": "الدافع الظاهر",
      "secret": "سر صغير بيخبيه",
      "isCulprit": false,
      "telltaleFlaw": "تفصيلة صغيرة بتميزه أو غلطة كدب فيها لو هو الجاني"
    }
  ],
  "clues": [
    {
      "id": "c1",
      "round": 1,
      "title": "عنوان الدليل",
      "description": "وصف الدليل الملموس بوضوح",
      "isRedHerring": false,
      "decisive": false,
      "misleadsSuspectId": "s3",
      "innocentExplanation": "تفسير منطقي بريء ممكن يخدع المحققين في الأول",
      "culpritConnection": "إزاي الدليل ده بيربط الجاني الحقيقي أو يثبت إنه مضلل"
    }
  ],
  "keyClueId": "c5",
  "contradictions": [
    {
      "id": "x1",
      "suspectId": "s2",
      "claimKey": "time",
      "claimA": "الادعاء الأول اللي قاله في حجة غيابه",
      "claimB": "التفصيلة المتعارضة اللي بتبان لما يتضغط بسؤال تاني",
      "probeQuestionA": "كنت فين بين 9 و10 بالظبط؟",
      "probeQuestionB": "ومين شافك هناك في الوقت ده؟",
      "refutingClueId": "c5"
    }
  ],
  "discussionPrompts": ["مين كان عنده فرصة؟", "مين كان ليه دافع؟", "إيه اللي ما يتفسرش؟"],
  "solution": {
    "culpritId": "s2",
    "culpritName": "اسم الجاني",
    "timeline": ["الخطوة 1", "الخطوة 2", "الخطوة 3"],
    "howItWasDone": "شرح واضح إزاي الجريمة اتنفذت من الأدلة فقط",
    "keyCluesUsed": ["دليل 1", "دليل 2"],
    "commonMistakes": "فين ممكن اللاعبين يغلطوا ويتخدعوا",
    "trickExplanation": "شرح الحيلة التقنية في الجريمة"
  },
  "forensic": {
    "baseline": {
      "examinerName": "د. اسم الطبيب الشرعي بالمصري",
      "causeOfDeath": "سبب الوفاة/الإصابة بدون أي اسم مشتبه",
      "timeOfDeath": { "from": "21:00", "to": "23:00", "confidence": "medium", "basis": "أساس التقدير" },
      "injuries": [{ "id": "inj1", "location": "الموضع", "description": "وصف مهني بدون عنف مفرط" }],
      "labNotes": [{ "id": "lab1", "sample": "العينة", "finding": "النتيجة الأولية", "limitation": "حدود الفحص" }],
      "limitations": "اللي التقرير مش قادر يحسمه",
      "findingMeta": [{ "findingId": "inj1", "consistentSuspectIds": ["s1", "s2", "s3"], "misleading": true }]
    },
    "tests": [
      { "id": "ft1", "kind": "tod_refine", "titleAr": "عنوان الفحص", "descriptionAr": "وصف الفحص", "questionCost": 2, "resultAr": "النتيجة التفصيلية", "consistentSuspectIds": ["s1", "s2"], "supportsClueIds": ["c3"], "isDecoy": false }
    ],
    "truth": { "trueCause": "السبب الحقيقي", "trueTimeOfDeath": "22:15", "fitNote": "تفسير التوافق مع التقرير" }
  }
}`;
}

export function buildInspiredCasePrompt(params: {
  seed: string;
  setting: EgyptianSetting;
  difficulty: DifficultyProfile;
  trick: TrickTaxonomyItem;
  secondaryTrick?: TrickTaxonomyItem;
  retryFeedback?: string;
}): string {
  const settingDesc =
    params.setting === 'random'
      ? 'بيئة مصرية أو دولية خيالية بالكامل'
      : resolveSettingDescription(params.setting);

  const tricksText = params.secondaryTrick
    ? `${params.trick.name} (${params.trick.desc}) + ${params.secondaryTrick.name} (${params.secondaryTrick.desc})`
    : `${params.trick.name} (${params.trick.desc})`;
  const sevenSuspectBrevity =
    params.difficulty.suspectCount >= 7
      ? '\n- وضع 7 مشتبهين (مهم جداً): خلي كل حقل نصي مختصر ومباشر (8 إلى 18 كلمة كحد أقصى لكل حقل في المشتبهين والأدلة).'
      : '';

  return `صمم قضية جديدة كلياً ومبتكرة "مستوحاة من حيلة حقيقية" (seed: ${params.seed}) في ${settingDesc}.
${ARABIC_TEXT_CONSTRAINTS}
الحيلة التقنية الأساسية المطلوبة: ${tricksText}.
شرط حاسم:${sevenSuspectBrevity}
- خد الفكرة التقنية للحيلة بس.
- ممنوع تماماً تشابه القصة الجديدة مع أي قضية تاريخية مشهورة في الأسماء أو البلد أو الوظائف أو تسلسل الأحداث! اخترع أشخاص وأماكن ووقائع جديدة 100%.
- سمّي الضحية (المجني عليه) باسم مصري خيالي واضح ومكشوف من أول جملة (مثال: الحاج محسن / الأستاذ عاصم / دكتورة منى)، وممنوع تماماً كتابة "المجني عليه (شخصية رقم 1)" أو أي أرقام بدل الأسماء.
- عدد المشتبه فيهم بالضبط: ${params.difficulty.suspectCount} (واحد فقط isCulprit: true).
- شرط إلزامي لتنوع الـ ${params.difficulty.suspectCount} شخصيات: كل مشتبه فيه لازم يكون له دافع ظاهر مختلف تماماً (motive فريد خاص به) وأسلوب كلام وشخصية مميزة مختلفة عن الباقين تماماً (personality فريدة) ومكان وحجة غياب مختلفة (alibi فريد). ممنوع تكرار عبارات عامة مثل "متحفظ وحذر في الكلام" أو "خلاف قديم على حسابات ومصالح مؤجلة" أو ترك أي حقل فاضي — وإلا سيتم رفض القضية وإعادتها!
- عدد الأدلة بالضبط: ${params.difficulty.cluesCount} موزعة على rounds 1 و 2 و 3 (round 1 فيه دليل مضلل بيشاور على بريء وممنوع فيه decisive: true، وround 3 فيه دليل الحسم decisive: true وkeyClueId)، مع ${params.difficulty.redHerringsCount} أدلة مضللة و${params.difficulty.contradictionsCount} تناقضات بنيوية (كل تناقض فيه id, suspectId, claimKey, claimA, claimB, probeQuestionA, probeQuestionB, refutingClueId بأسئلة مصرية مختلفة).
${params.retryFeedback ? `\nملاحظة المراجع المنطقي لإصلاح النسخة السابقة:\n${params.retryFeedback}\n` : ''}
أعد JSON بهذه البنية الكاملة بالضبط (نفس مفاتيح clues و solution حرفياً):
{
  "settingLabel": "اسم المكان بالتحديد",
  "title": "عنوان مثير للقضية",
  "victim": "اسم الضحية الكامل بالعربي (أو صاحب المال/العهدة المسروقة)",
  "incidentSummary": "ملخص الجريمة والضحية بالاسم الكامل والوقت والمكان من غير حرق الحل",
  "trickName": "اسم الحيلة التقنية بالعربي",
  "suspects": [
    {
      "id": "s1",
      "name": "اسم مصري خيالي",
      "role": "دوره وعلاقته بالضحية",
      "personality": "أسلوب كلامه المميز في التحقيق",
      "alibi": "حجة الغياب المحددة",
      "motive": "الدافع الظاهر الفريد",
      "secret": "سر صغير بيخبيه",
      "isCulprit": false,
      "telltaleFlaw": "تفصيلة بتميزه أو غلطة كدب فيها لو هو الجاني"
    }
  ],
  "clues": [
    {
      "id": "c1",
      "round": 1,
      "title": "عنوان الدليل",
      "description": "وصف الدليل الملموس بوضوح",
      "isRedHerring": false,
      "decisive": false,
      "misleadsSuspectId": "s3",
      "innocentExplanation": "تفسير منطقي بريء محتمل",
      "culpritConnection": "إزاي الدليل ده بيربط الجاني أو يوضح التضليل"
    }
  ],
  "keyClueId": "c5",
  "contradictions": [
    {
      "id": "x1",
      "suspectId": "s2",
      "claimKey": "time",
      "claimA": "الادعاء الأول في كلامه",
      "claimB": "التفصيلة المتعارضة عند السؤال التاني",
      "probeQuestionA": "كنت فين الساعة 9 بالظبط؟",
      "probeQuestionB": "مين شافك وأكد كلامك؟",
      "refutingClueId": "c5"
    }
  ],
  "discussionPrompts": ["مين كان عنده فرصة؟", "مين كان ليه دافع؟", "إيه اللي ما يتفسرش؟"],
  "solution": {
    "culpritId": "s2",
    "culpritName": "اسم الجاني",
    "timeline": ["الخطوة 1", "الخطوة 2", "الخطوة 3"],
    "howItWasDone": "شرح تفصيلي واضح إزاي الجريمة اتنفذت من الأدلة فقط",
    "keyCluesUsed": ["دليل 1", "دليل 2"],
    "commonMistakes": "فين ممكن اللاعبين يغلطوا ويتخدعوا",
    "trickExplanation": "شرح الحيلة التقنية في الجريمة"
  },
  "forensic": {
    "baseline": {
      "examinerName": "د. اسم الطبيب الشرعي بالمصري",
      "causeOfDeath": "سبب الوفاة/الإصابة بدون أي اسم مشتبه",
      "timeOfDeath": { "from": "21:00", "to": "23:00", "confidence": "medium", "basis": "أساس التقدير" },
      "injuries": [{ "id": "inj1", "location": "الموضع", "description": "وصف مهني بدون عنف مفرط" }],
      "labNotes": [{ "id": "lab1", "sample": "العينة", "finding": "النتيجة الأولية", "limitation": "حدود الفحص" }],
      "limitations": "اللي التقرير مش قادر يحسمه",
      "findingMeta": [{ "findingId": "inj1", "consistentSuspectIds": ["s1", "s2", "s3"], "misleading": true }]
    },
    "tests": [
      { "id": "ft1", "kind": "tod_refine", "titleAr": "عنوان الفحص", "descriptionAr": "وصف الفحص", "questionCost": 2, "resultAr": "النتيجة التفصيلية", "consistentSuspectIds": ["s1", "s2"], "supportsClueIds": ["c3"], "isDecoy": false }
    ],
    "truth": { "trueCause": "السبب الحقيقي", "trueTimeOfDeath": "22:15", "fitNote": "تفسير التوافق مع التقرير" }
  }
}`;
}

export function buildHistoricalAdaptationPrompt(params: {
  record: HistoricalCaseRecord;
  suspectCount: number;
  difficulty: DifficultyProfile;
}): string {
  return `عندنا قضية تاريخية موثقة ومقفولة من الأرشيف (الأسماء فيها متغيرة أصلاً لأسماء خيالية):
- السنة والبلد: ${params.record.year} — ${params.record.country}
- الملخص الفعلي: ${params.record.summary_ar}
- الأدلة الفعلية من الأرشيف: ${JSON.stringify(params.record.clues_ar)}
- الحل والحكم الفعلي: ${params.record.resolution_ar}
- الحيلة: ${params.record.trick_ar}

مهمتك الوحيدة: حوّل القضية دي لتجربة تحقيق تفاعلية بتوليد ${params.suspectCount} شخصيات مشتبه فيهم (واحد فقط هو الجاني الفعلي المتوافق مع الملخص والحل) مع أسلوب كلامهم وحجج غيابهم ودوافعهم، من غير ما تغيّر أي وقائع أو أدلة أصلية أو الحل الفعلي، ومن غير أي أسماء حقيقية.
قواعد إخفاء الهوية والتوازن:
- الاسم لازم يكون اسم عربي خيالي عادي من كلمتين بس وبدون تكرار أي اسم (ممنوع كتابة أقواس أو وصف زي "(المتهم الرئيسي)" أو "(الجاني)").
- كل مشتبه فيه لازم يكون له علاقة مختلفة بالضحية في حقل role، ومكان مختلف تماماً في حجة الغياب وقت الجريمة، ودافع مختلف ومنطقي.
- حط تناقض صغير واحد على الأقل في حجة غياب الجاني بس يكتشفه اللاعب لما يقارن كلامه بالأدلة، من غير ما يكون الجاني أوضح من باقي المشتبه فيهم.
- ممنوع ذكر أي كلمة تكشف الحل أو البراءة في الاسم أو الدور أو حجة الغياب أو الدافع (ممنوع "غير متورط" أو "مرتبط بالحيلة" أو "يدّعي البراءة") — خلي كل الشخصيات بلهجة متقاربة ومحايدة.
- عدد الأدلة لازم يكون على الأقل ${Math.max(5, params.suspectCount - 2)} أدلة متكاملة ومتنوعة (منهم أدلة مضللة) مقسمة على rounds (1 و 2 و 3)، وأي شاهد لازم يكون له اسم مصري واقعي ودور واضح وممنوع تماماً استخدام أسماء آلية زي "الشاهد رقم 9".
- أضف تفسيرات بريئة محتملة (innocentExplanation) للأدلة عشان التحدي، مع الحفاظ على دقة الوقائع.

أعد JSON بهذه البنية:
{
  "title": "عنوان جذاب للقضية التاريخية",
  "suspects": [
    {
      "id": "s1",
      "name": "اسم خيالي متوافق مع القصة",
      "role": "دوره في الواقعة",
      "personality": "أسلوب كلامه في الاستجواب",
      "alibi": "حجة الغياب",
      "motive": "الدافع",
      "secret": "تفصيلة مخفية متوافقة مع الوقائع",
      "isCulprit": false,
      "telltaleFlaw": "نقطة ضعفه"
    }
  ],
  "clues": [
    {
      "id": "c1",
      "round": 1,
      "title": "عنوان الدليل",
      "description": "نص الدليل المعتمد على الأرشيف",
      "isRedHerring": false,
      "innocentExplanation": "تفسير محتمل يبرّر الدليل في البداية",
      "culpritConnection": "ربط الدليل بالحل الفعلي"
    }
  ],
  "contradictions": ["تناقض 1", "تناقض 2"],
  "discussionPrompts": ["مين كان عنده فرصة؟", "إيه التناقض الأوضح في الوقائع؟", "إزاي الحيلة اتنفذت؟"],
  "commonMistakes": "أشهر غلطات التخمين في القضية دي"
}`;
}

/**
 * Targeted repair prompt for attempt 2 (Decision 2b): fixes only broken fields/logic
 * from attempt 1 instead of regenerating the entire case from scratch.
 */
export function buildTargetedRepairPrompt(params: {
  previousPayload: unknown;
  errorsSummary: string;
  suspectCount: number;
}): string {
  const raw = (params.previousPayload ?? {}) as Record<string, unknown>;
  const compactSuspects = Array.isArray(raw.suspects)
    ? raw.suspects.map((s: Record<string, unknown>) => ({
        id: s.id,
        name: s.name,
        isCulprit: s.isCulprit,
        role: s.role,
      }))
    : [];
  const compactClues = Array.isArray(raw.clues)
    ? raw.clues.map((c: Record<string, unknown>) => ({
        id: c.id,
        round: c.round,
        title: c.title,
        isRedHerring: c.isRedHerring,
        decisive: c.decisive,
      }))
    : [];
  const compactSnapshot = JSON.stringify({
    title: raw.title,
    victim: raw.victim,
    settingLabel: raw.settingLabel,
    keyClueId: raw.keyClueId,
    suspects: compactSuspects,
    clues: compactClues,
    contradictions: raw.contradictions,
    solution: raw.solution,
  });
  return `أصلح القضية التالية فقط بناءً على الأخطاء المحددة — حافظ على نفس الأشخاص والأحداث السليمة وأصلح الحقول المكسورة فقط:
${ARABIC_TEXT_CONSTRAINTS}
عدد المشتبهين المطلوب: ${params.suspectCount} (واحد فقط isCulprit: true).
الأخطاء المطلوب إصلاحها:
${params.errorsSummary}

ملخص المسودة السابقة (JSON):
${compactSnapshot.slice(0, 4500)}

أعد نفس بنية JSON الكاملة بعد الإصلاح فقط.`;
}

export const EBI_VERIFIER_SYSTEM_PROMPT = `أنت محقق منطقي مستقل (Logic Verifier) في لعبة EBI.
ستصلك قضية بدون معرفة الجاني أو الحل. مهمتك تحل القضية من الأدلة وحجج الغياب المعطاة فقط، وتتحقق من وجود ثغرات منطقية حقيقية وصلاحية التناقضات البنيوية وهل القضية بتتطلب استجواب فعلاً.
التناقضات البنيوية المدرجة في القضية هي آلية اللعب ومطلوبة، ومش عيب.
logicalHoles معناها تعارض حقيقي في الوقائع نفسها: دليلين بيتناقضوا، أو timeline مستحيل، أو دليل بيشاور على شخصين في نفس اللحظة.
أي تعارض بين كلام مشتبه والأدلة هو تناقض مصمم ومكانه invalidContradictionIds بس لو مش صامد.

أعد JSON صافي فقط بهذا الشكل (بدون أي قيم افتراضية مضللة):
{
  "culpritId": "string | null",
  "evidenceClueIds": ["string"],
  "logicalHoles": [{ "where": "string", "what": "string" }],
  "invalidContradictionIds": ["string"],
  "equallyImplicatedInnocentIds": ["string"],
  "requiresInterrogation": true,
  "forensicNarrowsToSingleSuspect": false,
  "forensicConsistent": true,
  "reasoning": "شرح مختصر بالعربي ليه الأدلة بتوصل للشخص ده"
}`;

export function buildVerificationUserPrompt(candidate: GeneratedCase): string {
  const sanitizedSuspects = candidate.suspects.map((s) => ({
    id: s.id,
    name: s.name,
    role: s.role,
    alibi: s.alibi,
    motive: s.motive,
  }));

  const sanitizedClues = candidate.clues.map((c: CaseClue) => ({
    id: c.id,
    round: c.round,
    title: c.title,
    description: c.description,
    decisive: Boolean(c.decisive),
    isRedHerring: Boolean(c.isRedHerring),
    ...(c.misleadsSuspectId ? { misleadsSuspectId: c.misleadsSuspectId } : {}),
    innocentExplanation: c.innocentExplanation,
  }));

  const sanitizedContradictions = (candidate.contradictions ?? []).map((x) => ({
    id: x.id,
    suspectId: x.suspectId,
    claimKey: x.claimKey,
    claimA: x.claimA,
    claimB: x.claimB,
    probeQuestionA: x.probeQuestionA,
    probeQuestionB: x.probeQuestionB,
    refutingClueId: x.refutingClueId,
  }));

  const sanitizedForensic = candidate.forensic
    ? {
        baseline: {
          examinerName: candidate.forensic.baseline.examinerName,
          causeOfDeath: candidate.forensic.baseline.causeOfDeath,
          timeOfDeath: candidate.forensic.baseline.timeOfDeath,
          injuries: candidate.forensic.baseline.injuries,
          labNotes: candidate.forensic.baseline.labNotes,
          limitations: candidate.forensic.baseline.limitations,
          findingMeta: candidate.forensic.baseline.findingMeta,
        },
        tests: candidate.forensic.tests.map((t) => ({
          id: t.id,
          kind: t.kind,
          titleAr: t.titleAr,
          descriptionAr: t.descriptionAr,
          questionCost: t.questionCost,
        })),
        truth: {
          trueCause: candidate.forensic.truth.trueCause,
          trueTimeOfDeath: candidate.forensic.truth.trueTimeOfDeath,
        },
      }
    : undefined;

  return `حلّل القضية دي وحدد الجاني الوحيد والأدلة الداعمة (evidenceClueIds):
العنوان: ${candidate.title}
ملخص الحادثة: ${candidate.incidentSummary}
المشتبه فيهم: ${JSON.stringify(sanitizedSuspects, null, 2)}
الأدلة المتاحة للاعبين: ${JSON.stringify(sanitizedClues, null, 2)}
التناقضات البنيوية (بدون كشف الحل): ${JSON.stringify(sanitizedContradictions, null, 2)}
${sanitizedForensic ? `تقرير الطب الشرعي (بدون أسماء الجاني): ${JSON.stringify(sanitizedForensic, null, 2)}` : ''}

تحقق من الآتي:
1. لكل تناقض مدرج: هل claimA و claimB بيتعارضوا فعلاً، وهل refutingClueId بيثبت claimB؟ اللي مش صامد حطّه في invalidContradictionIds.
2. بعد كل الأدلة بما فيها round 3: هل فيه مشتبه بريء لسه بنفس قوة الجاني؟ اللي عنده إدانة قوية في round 1 بس وسقطت بعد كده، مش داخل هنا (equallyImplicatedInnocentIds).
3. هل القضية محتاجة استجواب فعلاً (requiresInterrogation: true) ولا بتتحل من كروت الأدلة لوحدها؟
4. هل في ثغرات منطقية حقيقية في الوقائع نفسها (logicalHoles)؟
5. لو في تقرير طب شرعي: هل بيضيّق الدايرة لشخص واحد من البداية (forensicNarrowsToSingleSuspect) وهل متسق مع الوقائع (forensicConsistent)؟`;
}
