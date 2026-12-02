import { NextRequest, NextResponse } from 'next/server';
import { generateOrLoadCase } from '@/lib/cases/case-engine';
import { clampSuspectCount } from '@/lib/difficulty';
import type { CaseCategory, EgyptianSetting } from '@/types/game';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const VALID_CATEGORIES = new Set<CaseCategory>([
  'fictional',
  'real_old',
  'inspired_by_real',
]);

const VALID_SETTINGS = new Set<EgyptianSetting>([
  'random',
  'ahwa',
  'farah',
  'yacht_marina',
  'ezba_saeid',
  'wust_elbalad',
]);

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      seed?: string;
      category?: string;
      egyptianSetting?: string;
      suspectCount?: number;
      preferredHistoricalCaseId?: string;
      forceFallback?: boolean;
      bypassCache?: boolean;
    };

    const seed =
      typeof body.seed === 'string' && body.seed.trim()
        ? body.seed.trim().toUpperCase().slice(0, 24)
        : 'EBI-DEFAULT';

    const category: CaseCategory = VALID_CATEGORIES.has(
      body.category as CaseCategory,
    )
      ? (body.category as CaseCategory)
      : 'fictional';

    const egyptianSetting: EgyptianSetting = VALID_SETTINGS.has(
      body.egyptianSetting as EgyptianSetting,
    )
      ? (body.egyptianSetting as EgyptianSetting)
      : 'random';

    const suspectCount = clampSuspectCount(Number(body.suspectCount ?? 5));

    const forwardedFor = req.headers.get('x-forwarded-for') ?? 'local';
    const clientKey = forwardedFor.split(',')[0].trim() || 'local';

    const caseData = await generateOrLoadCase({
      seed,
      category,
      egyptianSetting,
      suspectCount,
      preferredHistoricalCaseId: body.preferredHistoricalCaseId,
      forceFallback: Boolean(body.forceFallback),
      bypassCache: Boolean(body.bypassCache),
      clientKey,
    });

    return NextResponse.json({
      ok: true,
      caseData,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'حدث خطأ أثناء تجهيز القضية.';
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500 },
    );
  }
}
