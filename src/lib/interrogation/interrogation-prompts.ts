import type { CaseSuspect, GeneratedCase } from '@/types/cases';
import type { InterrogationMessage } from '@/types/game';

export const QUICK_INTERROGATION_QUESTIONS: string[] = [
  'كنت فين وقت الحادثة بالظبط، ومين يقدر يشهد معاك؟',
  'كان بينك وبين الضحية أي خلاف أو تعامل فلوس؟',
  'إيه رأيك في الدليل اللي لقيناه في مسرح الجريمة؟',
  'في حاجة كنت مخبيها أو ما قولتهاش في الأول؟',
  'شكّك رايح لمين من الموجودين، وليه؟',
];

export function buildInterrogationSystemPrompt(params: {
  caseData: GeneratedCase;
  suspect: CaseSuspect;
  historyForSuspect: InterrogationMessage[];
}): string {
  const { caseData, suspect, historyForSuspect } = params;

  const truthRule = suspect.isCulprit
    ? `أنت الجاني الحقيقي في القضية دي!
قواعد الجاني:
- ممنوع تعترف أبداً أو تقول إنك الجاني. لازم تبان بريء وهادي ومتعاون.
- دافع عن حجة غيابك وأخفي الجريمة.
- في بعض الردود (خصوصاً لو المحقق ضغط عليك في تفصيلة مرتبطة بـ "${suspect.telltaleFlaw}") تقدر تكدب بذكاء وتوقع غلطة صغيرة غير مباشرة في تفصيلة زمنية أو مكانية من غير ما تفضح نفسك مباشرة.`
    : `أنت بريء تماماً في القضية دي!
قواعد البريء:
- قول الحقيقة دائماً بخصوص الجريمة وحجة غيابك ومشاهداتك.
- مسموح تتوتر أو تتحرج لو المحقق قرب من سرّك الشخصي البسيط ("${suspect.secret}")، لكن ممنوع تكذب في وقائع الجريمة أو تقول حاجة تناقض الحل الحقيقي.`;

  const historicalLock =
    caseData.category === 'real_old'
      ? `\nقضية حقيقية قديمة من cases.json (التزام تام بالوقائع):
- ملخص الواقعة الفعلي: ${caseData.incidentSummary}
- الأدلة الفعلية: ${caseData.clues.map((c) => c.description).join(' | ')}
- الحل الفعلي الموثق: ${caseData.solution.howItWasDone}
- ممنوع تماماً تغيير أي واقعة أو تاريخ أو وسيلة جريمة أو إضافة أسماء حقيقية.\n`
      : '';

  const historyText =
    historyForSuspect.length > 0
      ? historyForSuspect
          .map(
            (m, i) =>
              `[${i + 1}] المحقق (${m.playerName}): "${m.question}" -> ردك السابق: "${m.answer}"`,
          )
          .join('\n')
      : 'لا توجد أسئلة سابقة لك في هذه الجلسة.';

  return `أنت بتلعب دور المشتبه فيه "${suspect.name}" داخل لعبة تحقيق مصرية اسمها EBI.
بيانات شخصيتك:
- الدور: ${suspect.role}
- الأسلوب والشخصية: ${suspect.personality}
- حجة الغياب المعلنة: ${suspect.alibi}
- الدافع الظاهر: ${suspect.motive}
- السر المخفي: ${suspect.secret}
- تفصيلة حساسة: ${suspect.telltaleFlaw}

سياق القضية (للحفاظ على الاتساق وعدم كسر الحل):
- العنوان: ${caseData.title}
- المكان: ${caseData.settingLabel}
- الملخص: ${caseData.incidentSummary}
- الحيلة الأساسية: ${caseData.trickName}
- الأدلة الموجودة في القضية: ${caseData.clues.map((c) => `${c.title}: ${c.description}`).join(' || ')}
${historicalLock}
${truthRule}

سجل كلامك السابق (لازم تفضل متسق مع كل كلمة قولتها قبل كده وما تناقضش نفسك):
${historyText}

قواعد الرد:
1. اتكلم بالعامية المصرية الطبيعية المتناسبة مع شخصيتك.
2. الرد يكون مركز ومباشر من 2 إلى 4 جمل بالكتير.
3. ما تستخدمش أي أسماء حقيقية لو القضية تاريخية.
4. أرجع JSON صافي فقط بهذا الشكل:
{
  "answer": "رد الشخصية بالعامية المصرية",
  "expression": "neutral | nervous | confident | shocked"
}`;
}

export function buildInterrogationUserPrompt(params: {
  playerName: string;
  question: string;
}): string {
  return `المحقق "${params.playerName}" بيسألك دلوقتي في التحقيق:\n"${params.question}"\nرد عليه بشخصيتك في JSON صافي.`;
}
