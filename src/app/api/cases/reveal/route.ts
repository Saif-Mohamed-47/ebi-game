import { NextRequest, NextResponse } from 'next/server';
import { buildRevealPayload } from '@/lib/cases/case-sanitizer';
import { isValidRoomCode, normalizeRoomCode } from '@/lib/room-code';
import {
  createMissingSessionSecretResponse,
  parseJsonBodySafe,
} from '@/lib/security/http';
import {
  checkApiRateLimit,
  createRateLimitErrorResponse,
  getClientIpKey,
} from '@/lib/security/rate-limit';
import {
  isSessionSecretConfigError,
  unsealCaseForServer,
  verifyRevealAuthorizationToken,
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const ip = getClientIpKey(req);
  const rl = checkApiRateLimit('cases_reveal', ip, {
    maxRequests: 30,
    windowMs: 10 * 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const parsedBody = await parseJsonBodySafe<{
      roomCode?: string;
      roomToken?: string;
      revealToken?: string;
      caseId?: string;
      caseSeal?: string | null;
    }>(req);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }
    const body = parsedBody.data;

    const roomCode = normalizeRoomCode(body.roomCode ?? '');
    if (!isValidRoomCode(roomCode)) {
      return NextResponse.json(
        { ok: false, error: 'كود الغرفة غير صحيح.' },
        { status: 400 },
      );
    }

    const token = req.headers.get('x-ebi-room-token') ?? body.roomToken;
    const session = verifyRoomSessionToken(token, roomCode);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: 'جلسة الغرفة غير صالحة.' },
        { status: 403 },
      );
    }

    const caseId = body.caseId?.trim() ?? '';
    if (!caseId) {
      return NextResponse.json(
        { ok: false, error: 'معرّف القضية مطلوب.' },
        { status: 400 },
      );
    }

    const authorizedForReveal = verifyRevealAuthorizationToken({
      revealToken: body.revealToken,
      roomCode,
      caseId,
    });

    if (!authorizedForReveal) {
      return NextResponse.json(
        {
          ok: false,
          error: 'ممنوع كشف الحل قبل انتهاء التصويت وإغلاقه رسمياً!',
        },
        { status: 403 },
      );
    }

    const fullCase = unsealCaseForServer({
      caseSeal: body.caseSeal,
      roomCode,
      caseId,
    });

    if (!fullCase) {
      return NextResponse.json(
        { ok: false, error: 'تعذر استرجاع ملف القضية على الخادم.' },
        { status: 404 },
      );
    }

    return NextResponse.json({
      ok: true,
      reveal: buildRevealPayload(fullCase),
    });
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return createMissingSessionSecretResponse();
    }
    return NextResponse.json(
      { ok: false, error: 'تعذر فتح ملف الكشف حالياً.' },
      { status: 500 },
    );
  }
}
