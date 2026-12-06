import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { getCachedCase, setCachedCase, clearCaseCache } from '@/lib/cache/case-cache';
import { adaptHistoricalCaseOffline } from '@/lib/cases/case-engine';
import { buildRevealPayload, sanitizeCaseForClient } from '@/lib/cases/case-sanitizer';
import { validateCaseForensic } from '@/lib/cases/case-validator';
import { getEnabledRealOldCases, loadCasesDatabase } from '@/lib/cases-loader';
import { createInitialRoomState } from '@/lib/room-state';
import { resetAllApiRateLimits } from '@/lib/security/rate-limit';
import { clearMemoryRoomStoreForTests } from '@/lib/security/room-store';
import { resetServerVaultForTests, sealCaseForServer } from '@/lib/security/server-vault';
import type { PublicCaseData } from '@/types/cases';
import type { RoomState } from '@/types/game';

function makeJsonReq(url: string, body: unknown, ip = '198.51.100.81'): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Post-Playtest C1: Forensic Report on All Cases & Room Scrubbing', () => {
  beforeEach(() => {
    resetAllApiRateLimits();
    clearMemoryRoomStoreForTests();
    resetServerVaultForTests();
    clearCaseCache();
  });

  it('attaches valid forensic reports to fallback cases of 3, 5, 8, and 12 suspects without public leaks', () => {
    for (const count of [3, 5, 8, 12]) {
      const c = buildFallbackCase({
        seed: `FOR-FB-${count}`,
        category: 'fictional',
        egyptianSetting: 'ahwa',
        suspectCount: count,
      });
      expect(c.forensic).toBeDefined();
      const validation = validateCaseForensic(c);
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
      expect(c.forensic!.tests.length).toBeGreaterThanOrEqual(count >= 7 ? 5 : 4);

      const pub = sanitizeCaseForClient(c);
      expect(pub.forensic).toBeDefined();
      expect(JSON.stringify(pub)).not.toContain(c.forensic!.truth.trueCause);
      expect(JSON.stringify(pub)).not.toContain('findingMeta');

      const reveal = buildRevealPayload(c);
      expect(reveal.forensic?.truth.trueTimeOfDeath).toBe(c.forensic!.truth.trueTimeOfDeath);
    }
  });

  it('attaches valid forensic reports to offline historical adaptations and repairs legacy cache entries', async () => {
    const db = await loadCasesDatabase();
    const records = getEnabledRealOldCases(db);
    expect(records.length).toBeGreaterThan(0);
    const adapted = adaptHistoricalCaseOffline({
      seed: 'FOR-HIST-1',
      record: records[0]!,
      suspectCount: 6,
    });
    expect(adapted.forensic).toBeDefined();
    expect(validateCaseForensic(adapted).valid).toBe(true);

    // Simulate legacy cache entry missing forensic
    const legacy = { ...adapted };
    delete legacy.forensic;
    setCachedCase('legacy-key', legacy);
    const repaired = getCachedCase('legacy-key');
    expect(repaired?.forensic).toBeDefined();
    expect(validateCaseForensic(repaired!).valid).toBe(true);
  });

  it('preserves public forensic and difficultyTag when rooms/route scrubs activeCase', async () => {
    const code = 'FORSCR';
    const hostId = generatePlayerUuid();
    const fullCase = buildFallbackCase({
      seed: 'FOR-SCRUB-1',
      category: 'fictional',
      egyptianSetting: 'ahwa',
      suspectCount: 5,
    });
    fullCase.difficultyTag = 'interrogation_required';
    const clientCase = sanitizeCaseForClient(fullCase);
    const caseSeal = sealCaseForServer(fullCase, code);

    const room = createInitialRoomState({
      code,
      mode: 'online',
      hostPlayer: { id: hostId, name: 'سيف', avatar: DEFAULT_AVATAR_CONFIG },
    });
    const cr = await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', { action: 'create', code, room }),
    );
    const { roomToken } = (await cr.json()) as { roomToken: string };

    await roomsRoute(
      makeJsonReq('http://localhost/api/rooms', {
        action: 'sync',
        code,
        roomToken,
        room: {
          ...room,
          phase: 'interrogation',
          activeCase: clientCase,
          caseSeal,
          updatedAt: Date.now() + 100,
        },
      }),
    );

    const getRes = await getRoomsRoute(
      new NextRequest(`http://localhost/api/rooms?code=${code}`, {
        method: 'GET',
        headers: {
          'x-ebi-room-token': roomToken,
          'x-forwarded-for': '198.51.100.81',
        },
      }),
    );
    expect(getRes.status).toBe(200);
    const payload = (await getRes.json()) as {
      room: RoomState & { activeCase: PublicCaseData };
    };
    expect(payload.room.activeCase.forensic).toBeDefined();
    expect(payload.room.activeCase.forensic?.tests.length).toBeGreaterThanOrEqual(4);
    expect(payload.room.activeCase.difficultyTag).toBe('interrogation_required');
  });
});
