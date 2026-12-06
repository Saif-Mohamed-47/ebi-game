import { describe, expect, it } from 'vitest';
import {
  EXTEND_EXTRA_QUESTIONS,
  EXTEND_PENALTY_POINTS,
  describeExtendAction,
} from '@/lib/interrogation/extend-copy';

describe('Batch 4: extend-copy', () => {
  it('returns exact Arabic copy without any misleading دورين wording', () => {
    expect(EXTEND_EXTRA_QUESTIONS).toBe(2);
    expect(EXTEND_PENALTY_POINTS).toBe(2);

    const remaining = describeExtendAction({
      budget: 9,
      used: 5,
      remaining: 4,
      playerCount: 3,
    });
    expect(remaining.label).toBe('تمديد +سؤالين (−2 نقطة من نتيجة كل لاعب)');
    expect(remaining.reason).toBe(
      'متاح لما الميزانية تخلص — التمديد بيضيف سؤالين وبيخصم نقطتين من نتيجة كل لاعب في النهاية',
    );
    expect(remaining.notice).toBe(
      'اتضاف سؤالين للميزانية (بقت 11 بدل 9) — خصم نقطتين من نتيجة كل لاعب',
    );
    expect(remaining.tooltip).toBe(
      'الميزانية مشتركة بين اللاعبين: سؤال واحد لكل دور. مش بيحرّك الدور.',
    );

    const exhausted = describeExtendAction({
      budget: 11,
      used: 11,
      remaining: 0,
      playerCount: 3,
    });
    expect(exhausted.notice).toBe(
      'اتضاف سؤالين للميزانية (بقت 13 بدل 11) — خصم نقطتين من نتيجة كل لاعب',
    );

    for (const copy of [remaining, exhausted]) {
      expect(JSON.stringify(copy)).not.toContain('دورين');
    }
  });
});
