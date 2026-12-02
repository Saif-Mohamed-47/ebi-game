import { NextResponse } from 'next/server';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';

export async function GET() {
  try {
    const db = loadCasesDatabase();
    const enabled = getEnabledRealOldCases(db);

    return NextResponse.json({
      ok: true,
      totalInFile: db.cases.length,
      enabledRealOldCount: enabled.length,
      caveatDisabledCount: db.cases.length - enabled.length,
      taxonomy: db.taxonomy,
      enabledCases: enabled.map((c) => ({
        id: c.id,
        year: c.year,
        country: c.country,
        region: c.region,
        category: c.category,
        trick_ar: c.trick_ar,
        difficulty_guess: c.difficulty_guess,
      })),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'تعذر قراءة ملف القضايا.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
