export const USER_MESSAGES = {
  store_write_failed:
    'تعذر حفظ حالة الغرفة على السيرفر — بنعيد المحاولة مرة واحدة تلقائياً.',
  store_write_retry_failed:
    'تعذر حفظ حالة الغرفة بعد إعادة المحاولة. جرّب تاني بعد شوية.',
  room_budget_exhausted:
    'تم استهلاك حد التوليد الذكي لهذه الغرفة (6 قضايا كل 10 دقائق). القضية الحالية احتياطية — تقدر تكمل بيها أو تستنى شوية وتجرب تاني.',
  client_window_exhausted:
    'تم تجاوز حد طلبات التوليد الذكي على الجهاز مؤقتاً. القضية الحالية احتياطية — استنى شوية وجرب تاني.',
} as const;

export type UserMessageKey = keyof typeof USER_MESSAGES;
