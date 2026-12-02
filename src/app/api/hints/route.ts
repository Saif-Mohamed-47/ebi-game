import { NextRequest, NextResponse } from 'next/server';
import {
  buildHintPreviewOffer,
  confirmAndGenerateHint,
} from '@/lib/hints/hint-engine';
import { checkAndConsumeInterrogationQuota } from '@/lib/interrogation/interrogation-engine';
import type { GeneratedCase } from '@/types/cases';
import type {
  HintPreviewOffer,
  HintTier,
  InvestigationProgress,
  Player,
} from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: 'preview' | 'confirm';
      tier?: number;
      caseData?: GeneratedCase;
      players?: Player[];
      investigation?: InvestigationProgress;
      refusingSuspectIds?: string[];
      requestingPlayerId?: string;
      requestingPlayerName?: string;
      offer?: HintPreviewOffer;
      forceOffline?: boolean;
    };

    if (!body.caseData) {
      return NextResponse.json(
        { ok: false, error: 'بيانات القضية مطلوبة.' },
        { status: 400 },
      );
    }

    if (body.action === 'preview') {
      const tier: HintTier =
        body.tier === 3 ? 3 : body.tier === 2 ? 2 : 1;
      const offer = buildHintPreviewOffer({
        caseData: body.caseData,
        tier,
        players: body.players ?? [],
        investigation: body.investigation ?? {
          unlockedClueRound: 1,
          lostClueIds: [],
          revealedHints: [],
          roomPointsPenalty: 0,
          blockedVoterIds: [],
          discussionDurationSeconds: 180,
          theories: [],
        },
        refusingSuspectIds: body.refusingSuspectIds ?? [],
        requestingPlayerId: body.requestingPlayerId ?? 'host',
      });
      return NextResponse.json({ ok: true, offer });
    }

    if (body.action === 'confirm' && body.offer) {
      const forwardedFor = req.headers.get('x-forwarded-for') ?? 'local';
      const clientKey = forwardedFor.split(',')[0].trim() || 'local';
      const quota = checkAndConsumeInterrogationQuota(`hint:${clientKey}`);

      const hint = await confirmAndGenerateHint({
        caseData: body.caseData,
        offer: body.offer,
        requestedByPlayerId: body.requestingPlayerId ?? 'host',
        requestedByPlayerName: body.requestingPlayerName ?? 'محقق',
        forceOffline: Boolean(body.forceOffline) || !quota.allowed,
      });
      return NextResponse.json({ ok: true, hint });
    }

    return NextResponse.json(
      { ok: false, error: 'نوع طلب التلميح غير صحيح.' },
      { status: 400 },
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'تعذر تنفيذ طلب التلميح.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
