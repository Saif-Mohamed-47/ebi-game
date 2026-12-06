export const EXTEND_EXTRA_QUESTIONS = 2;
export const EXTEND_PENALTY_POINTS = 2;

export function describeExtendAction(params: {
  budget: number;
  used: number;
  remaining: number;
  playerCount: number;
}): { label: string; reason: string; notice: string; tooltip: string } {
  void params.used;
  void params.remaining;
  void params.playerCount;
  return {
    label: 'تمديد +سؤالين (−2 نقطة من نتيجة كل لاعب)',
    reason:
      'متاح لما الميزانية تخلص — التمديد بيضيف سؤالين وبيخصم نقطتين من نتيجة كل لاعب في النهاية',
    notice: `اتضاف سؤالين للميزانية (بقت ${params.budget + EXTEND_EXTRA_QUESTIONS} بدل ${params.budget}) — خصم نقطتين من نتيجة كل لاعب`,
    tooltip:
      'الميزانية مشتركة بين اللاعبين: سؤال واحد لكل دور. مش بيحرّك الدور.',
  };
}
