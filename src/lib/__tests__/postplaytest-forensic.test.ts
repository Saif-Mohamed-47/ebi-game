import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getRoomsRoute, POST as roomsRoute } from '@/app/api/rooms/route';
import { OFFLINE_FALLBACK_CASES, buildFallbackCase } from '@/data/fallback-cases';
import { DEFAULT_AVATAR_CONFIG, generatePlayerUuid } from '@/lib/avatar';
import { getCachedCase, setCachedCase, clearCaseCache } from '@/lib/cache/case-cache';
import {
  adaptHistoricalCaseOffline,
  ensureForensic,
  generateOrLoadCase,
  type LlmCaller,
} from '@/lib/cases/case-engine';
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

  it('validates all enabled real_old records, all OFFLINE_FALLBACK_CASES templates, AI real_old without forensic, and ensureForensic', async () => {
    const db = await loadCasesDatabase();
    const enabledRecords = getEnabledRealOldCases(db);
    expect(enabledRecords.length).toBeGreaterThanOrEqual(8);

    for (const record of enabledRecords) {
      const adapted = adaptHistoricalCaseOffline({
        seed: `REAL-${record.id}`,
        record,
        suspectCount: 5,
      });
      expect(adapted.forensic).toBeDefined();
      expect(validateCaseForensic(adapted, { requireForensic: true }).valid).toBe(true);
      expect(adapted.forensic!.tests.length).toBeGreaterThanOrEqual(4);
      expect(adapted.forensic!.tests.some((t) => t.isDecoy)).toBe(true);
      expect(adapted.forensic!.tests.every((t) => t.questionCost === 2)).toBe(true);
    }

    // All OFFLINE_FALLBACK_CASES templates via excludeCaseIds cycle
    const seenExcluded: string[] = [];
    for (let i = 0; i < OFFLINE_FALLBACK_CASES.length; i += 1) {
      const fb = buildFallbackCase({
        seed: `FB-ALL-${i}`,
        category: 'fictional',
        egyptianSetting: 'random',
        suspectCount: 5,
        excludeCaseIds: seenExcluded,
      });
      seenExcluded.push(fb.id.split('-FB-')[0]!);
      expect(fb.forensic).toBeDefined();
      expect(validateCaseForensic(fb, { requireForensic: true }).valid).toBe(true);
      expect(fb.forensic!.tests.length).toBeGreaterThanOrEqual(4);
      expect(fb.forensic!.tests.some((t) => t.isDecoy)).toBe(true);
      expect(fb.forensic!.tests.every((t) => t.questionCost === 2)).toBe(true);
    }

    // AI real_old payload WITHOUT forensic must return valid forensic on first call (no cache)
    const realOldAiStub: LlmCaller = async <T>() => ({
      provider: 'gemini',
      model: 'gemini-test',
      data: {
        title: 'ملف تاريخي (1898): لغز الباخرة',
        suspects: [
          { id: 's1', name: 'سليم المنصوري', role: 'ضابط بحري', personality: 'هادئ', alibi: 'كنت على السطح.', motive: 'دين قديم.', secret: 'أخفى التذكرة.', isCulprit: true, telltaleFlaw: 'توقيت متأخر.' },
          { id: 's2', name: 'فؤاد الحلبي', role: 'تاجر', personality: 'عصبي', alibi: 'كنت في القاعة.', motive: 'خلاف تجاري.', secret: 'زور فاتورة.', isCulprit: false, telltaleFlaw: 'ارتباك.' },
          { id: 's3', name: 'كمال رشدي', role: 'طبيب', personality: 'متحفظ', alibi: 'كنت في العيادة.', motive: 'منافسة.', secret: 'تأخر.', isCulprit: false, telltaleFlaw: 'صمت.' },
          { id: 's4', name: 'نجيب عطية', role: 'محاسب', personality: 'حذر', alibi: 'كنت في المكتب.', motive: 'طمع.', secret: 'ديون.', isCulprit: false, telltaleFlaw: 'قلق.' },
        ],
        clues: [
          { id: 'c1', round: 1, title: 'ورقة مبلولة', description: 'ورقة على السلم.', isRedHerring: true, innocentExplanation: 'مطر.', culpritConnection: 'تضليل.' },
          { id: 'c2', round: 2, title: 'ساعة واقفة', description: 'الساعة وقفت 9:15.', isRedHerring: false, innocentExplanation: 'عطل.', culpritConnection: 'وقت الحادث.' },
          { id: 'c3', round: 3, title: 'مفتاح مفقود', description: 'مفتاح الكابينة.', isRedHerring: false, innocentExplanation: 'وقع.', culpritConnection: 'دليل حاسم.' },
        ],
        contradictions: ['تضارب في التوقيت.'],
        discussionPrompts: ['مين كان بره؟'],
        commonMistakes: 'التسرع.',
      } as unknown as T,
    });

    const aiRealOld = await generateOrLoadCase({
      seed: 'AI-REALOLD-1898',
      category: 'real_old',
      egyptianSetting: 'ahwa',
      suspectCount: 4,
      preferredHistoricalCaseId: enabledRecords[0]!.id,
      bypassCache: true,
      llmCaller: realOldAiStub,
    });
    expect(aiRealOld.generationMeta.mode).toBe('ai_gemini');
    expect(aiRealOld.forensic).toBeDefined();
    expect(validateCaseForensic(aiRealOld, { requireForensic: true }).valid).toBe(true);
    expect(aiRealOld.forensic!.tests.every((t) => t.questionCost === 2)).toBe(true);

    // ensureForensic: repairs missing, leaves valid untouched
    const withoutForensic = { ...aiRealOld };
    delete withoutForensic.forensic;
    const repaired = ensureForensic(withoutForensic);
    expect(repaired.forensic).toBeDefined();
    expect(ensureForensic(aiRealOld)).toBe(aiRealOld);
  });
});
