import { NextRequest, NextResponse } from 'next/server';
import { interrogateSuspect } from '@/lib/interrogation/interrogation-engine';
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
  verifyRoomSessionToken,
} from '@/lib/security/server-vault';
import type { InterrogationMessage } from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const clientKey = getClientIpKey(req);
  const rl = checkApiRateLimit('interrogate', clientKey, {
    maxRequests: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (!rl.allowed) {
    return createRateLimitErrorResponse(rl.retryAfterSeconds);
  }

  try {
    const parsedBody = await parseJsonBodySafe<{
      roomCode?: string;
      roomToken?: string;
      caseId?: string;
      caseSeal?: string | null;
      suspectId?: string;
      playerName?: string;
      question?: string;
      historyForSuspect?: InterrogationMessage[];
      refusingSuspectIds?: string[];
      forceOffline?: boolean;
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
        { ok: false, error: 'جلسة الغرفة غير صالحة للاستجواب.' },
        { status: 403 },
      );
    }

    if (!body.caseId || !body.suspectId || !body.question) {
      return NextResponse.json(
        { ok: false, error: 'البيانات المطلوبة للاستجواب ناقصة.' },
        { status: 400 },
      );
    }

    const fullCase = unsealCaseForServer({
      caseSeal: body.caseSeal,
      roomCode,
      caseId: body.caseId,
    });

    if (!fullCase) {
      return NextResponse.json(
        { ok: false, error: 'ملف القضية غير صالح أو انتهت الجلسة.' },
        { status: 403 },
      );
    }

    const result = await interrogateSuspect({
      caseData: fullCase,
      suspectId: body.suspectId,
      playerName: body.playerName?.trim() || 'محقق',
      question: body.question,
      historyForSuspect: Array.isArray(body.historyForSuspect)
        ? body.historyForSuspect.slice(-16)
        : [],
      refusingSuspectIds: Array.isArray(body.refusingSuspectIds)
        ? body.refusingSuspectIds
        : [],
      forceOffline: Boolean(body.forceOffline),
      clientKey,
    });

    return NextResponse.json({
      ok: true,
      result,
    });
  } catch (err) {
    if (isSessionSecretConfigError(err)) {
      return createMissingSessionSecretResponse();
    }
    return NextResponse.json(
      { ok: false, error: 'تعذر الحصول على رد المشتبه فيه دلوقتي، جرب تاني.' },
      { status: 400 },
    );
  }
}
