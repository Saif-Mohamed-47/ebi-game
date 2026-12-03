import { NextResponse, type NextRequest } from 'next/server';

export type SafeJsonParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; response: NextResponse };

/**
 * Safely parses a JSON request body from a NextRequest, returning HTTP 400
 * with a clean Arabic message on empty bodies, malformed JSON, or non-object payloads.
 */
export async function parseJsonBodySafe<T extends object>(
  req: NextRequest,
): Promise<SafeJsonParseResult<T>> {
  let rawText = '';
  try {
    rawText = await req.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'تعذر قراءة بيانات الطلب.' },
        { status: 400 },
      ),
    };
  }

  if (!rawText || !rawText.trim()) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'جسم الطلب فاضي، ابعت بيانات JSON صالحة.' },
        { status: 400 },
      ),
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'صيغة البيانات المرسلة لازم تكون كائن JSON صالح.' },
          { status: 400 },
        ),
      };
    }
    return { ok: true, data: parsed as T };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'صيغة JSON غير صالحة في الطلب.' },
        { status: 400 },
      ),
    };
  }
}

/**
 * Returns HTTP 503 with a generic Arabic error when server signing secret is misconfigured in production.
 */
export function createMissingSessionSecretResponse(): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: 'الخدمة غير متوفرة حالياً بسبب إعدادات الأمان في الخادم.',
    },
    {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
