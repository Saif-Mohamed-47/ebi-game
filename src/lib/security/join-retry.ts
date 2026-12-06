export interface JoinFailure {
  code: string;
  messageAr: string;
  requestId?: string;
  retryable: boolean;
}

export function shouldRetryJoin(input: {
  status: number | null;
  retryable?: boolean;
  attempt: number;
  maxAttempts?: number;
}): boolean {
  const maxAttempts = input.maxAttempts ?? 2;
  if (input.attempt + 1 >= maxAttempts) {
    return false;
  }
  if (
    input.status === 404 ||
    input.status === 400 ||
    input.status === 403 ||
    input.status === 429
  ) {
    return false;
  }
  if (input.retryable === false) {
    return false;
  }
  if (input.status === null || input.status >= 500) {
    return true;
  }
  return false;
}

function isSafeArabicMessage(text: unknown): text is string {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/\b(Error:|TypeError|SyntaxError|HTTP \d{3}|at\s+\S+\s+\()/i.test(trimmed)) {
    return false;
  }
  return true;
}

export function toJoinFailureFromResponse(input: {
  status: number | null;
  payload?: {
    code?: unknown;
    messageAr?: unknown;
    error?: unknown;
    requestId?: unknown;
    retryable?: unknown;
  } | null;
}): JoinFailure {
  const { status, payload } = input;

  let code =
    typeof payload?.code === 'string' && payload.code.trim()
      ? payload.code.trim()
      : '';
  if (!code) {
    if (status === null) code = 'network';
    else if (status === 404) code = 'not_found';
    else if (status === 429) code = 'rate_limited';
    else if (status === 403) code = 'unauthorized';
    else if (status >= 500) code = 'internal';
    else code = 'bad_request';
  }

  let retryable: boolean;
  if (
    status === 404 ||
    status === 400 ||
    status === 403 ||
    status === 429
  ) {
    retryable = false;
  } else if (typeof payload?.retryable === 'boolean') {
    retryable = payload.retryable;
  } else {
    retryable = status === null || status >= 500;
  }

  let messageAr = '';
  if (isSafeArabicMessage(payload?.messageAr)) {
    messageAr = payload.messageAr.trim();
  } else if (isSafeArabicMessage(payload?.error)) {
    messageAr = payload.error.trim();
  } else if (code === 'not_found') {
    messageAr =
      'الغرفة غير موجودة أو انتهت صلاحيتها — تأكد من الكود أو اطلب من المضيف كود جديد.';
  } else if (code === 'rate_limited') {
    messageAr = 'محاولات دخول كثيرة في وقت قصير. استنى دقيقة وجرّب تاني.';
  } else if (code === 'network') {
    messageAr = 'تعذر الاتصال بالسيرفر للتحقق من الغرفة. جرّب تاني بعد ثواني.';
  } else {
    messageAr = 'تعذر دخول الغرفة حالياً. جرّب تاني.';
  }

  const requestId =
    typeof payload?.requestId === 'string' && payload.requestId.trim()
      ? payload.requestId.trim()
      : undefined;

  return {
    code,
    messageAr,
    ...(requestId ? { requestId } : {}),
    retryable,
  };
}
