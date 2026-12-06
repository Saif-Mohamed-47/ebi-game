import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as generateRoute } from '@/app/api/cases/generate/route';
import { POST as roomsPost } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import {
  MAX_LEDGER_ENTRIES,
  isCaseExcludedByLedger,
  mergeLedger,
  resolveEffectiveSeed,
} from '@/lib/cache/case-ledger';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests, getStoredRoom } from '@/lib/security/room-store';
import { resetServerVaultForTests } from '@/lib/security/server-vault';

describe('Final3 Batch 4: caseLedger & new case = new case', () => {
  beforeEach(() => {
    clearMemoryRoomStoreForTests();
    resetAllApiRateLimits();
    resetServerVaultForTests();
  });

  it('resolveEffectiveSeed rotates when seed already exists in ledger', () => {
    const first = resolveEffectiveSeed('EBI-1111-AAAA', {
      caseIds: [],
      seeds: [],
    });
    expect(first).toEqual({ effectiveSeed: 'EBI-1111-AAAA', rotated: false });

    const second = resolveEffectiveSeed(
      'ebi-1111-aaaa',
      { caseIds: ['C1'], seeds: ['EBI-1111-AAAA'] },
      () => 'EBI-2222-BBBB',
    );
    expect(second).toEqual({ effectiveSeed: 'EBI-2222-BBBB', rotated: true });
  });

  it('mergeLedger deduplicates and caps entries at 60', () => {
    let ledger = mergeLedger(undefined, { caseId: 'C-0', seed: 'S-0' });
    for (let i = 1; i <= 75; i += 1) {
      ledger = mergeLedger(ledger, { caseId: `C-${i}`, seed: `S-${i}` });
    }
    expect(ledger.caseIds).toHaveLength(MAX_LEDGER_ENTRIES);
    expect(ledger.seeds).toHaveLength(MAX_LEDGER_ENTRIES);
    expect(ledger.caseIds[0]).toBe('C-16');
    expect(ledger.caseIds[ledger.caseIds.length - 1]).toBe('C-75');
  });

  it('isCaseExcludedByLedger matches caseId in ledger', () => {
    const fb = buildFallbackCase({
      seed: 'LEDGER-EXCL',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
    });
    expect(
      isCaseExcludedByLedger(fb, { caseIds: [fb.id], seeds: [] }),
    ).toBe(true);
    expect(
      isCaseExcludedByLedger(fb, { caseIds: ['OTHER-CASE'], seeds: [] }),
    ).toBe(false);
  });

  it('/api/cases/generate rotates duplicate seed and records caseLedger in stored room', async () => {
    const code = 'LDGAAA';
    const hostId = generatePlayerUuid();
    const hostRoom = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsPost(
      new NextRequest('http://localhost/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', code, room: hostRoom }),
      }),
    );
    expect(cr.status).toBe(200);
    const { roomToken } = (await cr.json()) as { roomToken: string };

    const r1 = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'SAME-SEED-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 4,
          forceFallback: true,
        }),
      }),
    );
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as {
      caseData: { id: string };
      serverMeta: { effectiveSeed?: string; rotated?: boolean };
    };
    expect(j1.serverMeta.effectiveSeed).toBe('SAME-SEED-1');
    expect(j1.serverMeta.rotated).toBe(false);

    // Second request with the exact same seed rotates and produces a different case
    const r2 = await generateRoute(
      new NextRequest('http://localhost/api/cases/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({
          roomCode: code,
          seed: 'SAME-SEED-1',
          category: 'fictional',
          egyptianSetting: 'ahwa',
          suspectCount: 4,
          forceFallback: true,
        }),
      }),
    );
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as {
      caseData: { id: string };
      serverMeta: { effectiveSeed?: string; rotated?: boolean };
    };
    expect(j2.serverMeta.rotated).toBe(true);
    expect(j2.serverMeta.effectiveSeed).not.toBe('SAME-SEED-1');
    expect(j2.caseData.id).not.toBe(j1.caseData.id);

    const stored = await getStoredRoom(code);
    expect(stored?.room.caseLedger?.caseIds).toContain(j1.caseData.id);
    expect(stored?.room.caseLedger?.caseIds).toContain(j2.caseData.id);
    expect(stored?.room.caseLedger?.seeds).toContain('SAME-SEED-1');
    expect(stored?.room.caseLedger?.seeds).toContain(j2.serverMeta.effectiveSeed);
  });
});
