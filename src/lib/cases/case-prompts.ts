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
7. أرجع JSON صافي مطابق تماماً للبنية المطلوبة، وتجنب وضع علامات التنصيص المزدوجة (") داخل النصوص العربية (استخدم أقواس «» أو علامات مفردة بدلاً منها عشان صيغة الـ JSON تفضل سليمة 100%).`;

function resolveSettingDescription(setting: EgyptianSetting): string {
  const found = EGYPTIAN_SETTING_OPTIONS.find((s) => s.id === setting);
  if (!found || found.id === 'random') {
    return 'مكان مصري مميز (قهوة بلدي أو فرح شعبي أو يخت في مارينا أو عزبة في الصعيد أو شقة في وسط البلد)';
  }
  return found.label;
}

export function buildFictionalCasePrompt(params: {
  seed: string;
  setting: EgyptianSetting;
  difficulty: DifficultyProfile;
  trick: TrickTaxonomyItem;
  retryFeedback?: string;
}): string {
  const settingDesc = resolveSettingDescription(params.setting);
  return `صمم قضية تحقيق جديدة بالكامل بأجواء مصرية (${settingDesc}) مستخدماً seed: ${params.seed}.
مستوى التعقيد المطلوب:
- عدد المشتبه فيهم بالضبط: ${params.difficulty.suspectCount} (واحد بس isCulprit: true).
- شرط حاسم للتنوع: كل واحد من الـ ${params.difficulty.suspectCount} مشتبه فيهم لازم يكون له دافع مختلف تماماً (motive فريد) وأسلوب كلام وشخصية مختلفة تماماً (personality فريدة) وحجة غياب فريدة ومكان مختلف (alibi فريد). ممنوع تماماً تكرار نفس الدافع أو نفس أسلوب الكلام أو ترك أي حقل ناقص!
- عدد الأدلة بالضبط: ${params.difficulty.cluesCount} موزعة على rounds (1 و 2 و 3)، منهم على الأقل دليلين في round 1، وحوالي ${params.difficulty.redHerringsCount} أدلة مضللة (isRedHerring: true).
- عدد التناقضات المنطقية: ${params.difficulty.contradictionsCount}.
- استخدم فكرة الحيلة الجنائية دي أو ما يشبهها: ${params.trick.name} (${params.trick.desc}).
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
      "innocentExplanation": "تفسير منطقي بريء ممكن يخدع المحققين في الأول",
      "culpritConnection": "إزاي الدليل ده بيربط الجاني الحقيقي أو يثبت إنه مضلل"
    }
  ],
  "contradictions": ["تناقض 1", "تناقض 2"],
  "discussionPrompts": ["مين كان عنده فرصة؟", "مين كان ليه دافع؟", "إيه اللي ما يتفسرش؟"],
  "solution": {
    "culpritId": "s2",
    "culpritName": "اسم الجاني",
    "timeline": ["الخطوة 1", "الخطوة 2", "الخطوة 3"],
    "howItWasDone": "شرح واضح إزاي الجريمة اتنفذت من الأدلة فقط",
    "keyCluesUsed": ["دليل 1", "دليل 2"],
    "commonMistakes": "فين ممكن اللاعبين يغلطوا ويتخدعوا",
    "trickExplanation": "شرح الحيلة التقنية في الجريمة"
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

  return `صمم قضية جديدة كلياً ومبتكرة "مستوحاة من حيلة حقيقية" (seed: ${params.seed}) في ${settingDesc}.
الحيلة التقنية الأساسية المطلوبة: ${tricksText}.
شرط حاسم:
- خد الفكرة التقنية للحيلة بس.
- ممنوع تماماً تشابه القصة الجديدة مع أي قضية تاريخية مشهورة في الأسماء أو البلد أو الوظائف أو تسلسل الأحداث! اخترع أشخاص وأماكن ووقائع جديدة 100%.
- سمّي الضحية (المجني عليه) باسم مصري خيالي واضح ومكشوف من أول جملة (مثال: الحاج محسن / الأستاذ عاصم / دكتورة منى)، وممنوع تماماً كتابة "المجني عليه (شخصية رقم 1)" أو أي أرقام بدل الأسماء.
- عدد المشتبه فيهم بالضبط: ${params.difficulty.suspectCount} (واحد فقط isCulprit: true).
- شرط إلزامي لتنوع الـ ${params.difficulty.suspectCount} شخصيات: كل مشتبه فيه لازم يكون له دافع ظاهر مختلف تماماً (motive فريد خاص به) وأسلوب كلام وشخصية مميزة مختلفة عن الباقين تماماً (personality فريدة) ومكان وحجة غياب مختلفة (alibi فريد). ممنوع تكرار عبارات عامة مثل "متحفظ وحذر في الكلام" أو "خلاف قديم على حسابات ومصالح مؤجلة" أو ترك أي حقل فاضي — وإلا سيتم رفض القضية وإعادتها!
- عدد الأدلة بالضبط: ${params.difficulty.cluesCount} موزعة على rounds 1 و 2 و 3، مع ${params.difficulty.redHerringsCount} أدلة مضللة و${params.difficulty.contradictionsCount} تناقضات.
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
      "innocentExplanation": "تفسير منطقي بريء محتمل",
      "culpritConnection": "إزاي الدليل ده بيربط الجاني أو يوضح التضليل"
    }
  ],
  "contradictions": ["تناقض 1", "تناقض 2"],
  "discussionPrompts": ["مين كان عنده فرصة؟", "مين كان ليه دافع؟", "إيه اللي ما يتفسرش؟"],
  "solution": {
    "culpritId": "s2",
    "culpritName": "اسم الجاني",
    "timeline": ["الخطوة 1", "الخطوة 2", "الخطوة 3"],
    "howItWasDone": "شرح تفصيلي واضح إزاي الجريمة اتنفذت من الأدلة فقط",
    "keyCluesUsed": ["دليل 1", "دليل 2"],
    "commonMistakes": "فين ممكن اللاعبين يغلطوا ويتخدعوا",
    "trickExplanation": "شرح الحيلة التقنية في الجريمة"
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

export const EBI_VERIFIER_SYSTEM_PROMPT = `أنت محقق منطقي مستقل (Logic Verifier) في لعبة EBI.
ستصلك قضية بدون معرفة الجاني أو الحل. مهمتك تحل القضية من الأدلة وحجج الغياب المعطاة فقط، وتتأكد إن في جاني واحد منطقي لا لبس فيه.
أعد JSON صافي فقط بهذا الشكل:
{
  "culpritId": "معرّف المشتبه فيه الوحيد اللي الأدلة بتدينه",
  "hasContradiction": false,
  "multiplePossibleCulprits": false,
  "reasoning": "شرح مختصر بالعربي ليه الأدلة بتوصل للشخص ده وهل في أي ثغرة منطقية"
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
  }));

  return `حلّل القضية دي وحدد الجاني الوحيد من الأدلة بس:
العنوان: ${candidate.title}
ملخص الحادثة: ${candidate.incidentSummary}
المشتبه فيهم: ${JSON.stringify(sanitizedSuspects, null, 2)}
الأدلة المتاحة للاعبين: ${JSON.stringify(sanitizedClues, null, 2)}

هل الأدلة بتوصل بشكل منطقي لمشتبه واحد بعينه؟ لو في أكتر من مشتبه بنفس القوة أو تناقض في التواريخ/الأدلة حدده فوراً.`;
}
