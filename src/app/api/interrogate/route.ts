import { NextRequest, NextResponse } from 'next/server';
import { interrogateSuspect } from '@/lib/interrogation/interrogation-engine';
import type { GeneratedCase } from '@/types/cases';
import type { InterrogationMessage } from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      caseData?: GeneratedCase;
      suspectId?: string;
      playerName?: string;
      question?: string;
      historyForSuspect?: InterrogationMessage[];
      refusingSuspectIds?: string[];
      forceOffline?: boolean;
    };

    if (!body.caseData || !body.suspectId || !body.question) {
      return NextResponse.json(
        { ok: false, error: 'البيانات المطلوبة للاستجواب ناقصة.' },
        { status: 400 },
      );
    }

    const forwardedFor = req.headers.get('x-forwarded-for') ?? 'local';
    const clientKey = forwardedFor.split(',')[0].trim() || 'local';

    const result = await interrogateSuspect({
      caseData: body.caseData,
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
    const message =
      err instanceof Error ? err.message : 'حدث خطأ أثناء استجواب المشتبه فيه.';
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
