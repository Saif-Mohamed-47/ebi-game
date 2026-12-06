import React from 'react';
import { RoomLobby } from '@/components/room/RoomLobby';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';
import type { RoomMode } from '@/types/game';

interface RoomPageProps {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ mode?: string; join?: string }>;
}

export default async function RoomPage({ params, searchParams }: RoomPageProps) {
  const { code } = await params;
  const { mode, join } = await searchParams;
  const initialMode: RoomMode =
    mode === 'single_phone'
      ? 'single_phone'
      : mode === 'duel'
        ? 'duel'
        : 'online';
  const isJoinFlow = join === '1';

  const db = loadCasesDatabase();
  const enabledRealOld = getEnabledRealOldCases(db);
  const caveatDisabledCount = db.cases.length - enabledRealOld.length;

  return (
    <RoomLobby
      rawCode={code}
      initialMode={initialMode}
      isJoinFlow={isJoinFlow}
      enabledRealOldCount={enabledRealOld.length}
      caveatDisabledCount={caveatDisabledCount}
      enabledHistoricalOptions={enabledRealOld.map((c) => ({
        id: c.id,
        year: c.year,
        country: c.country,
        category: c.category,
        trick_ar: c.trick_ar,
      }))}
    />
  );
}
