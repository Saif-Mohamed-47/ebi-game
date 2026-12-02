import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AVATAR_CONFIG,
  randomizeAvatar,
  sanitizeAvatarConfig,
} from '@/lib/avatar';
import {
  getEnabledRealOldCases,
  loadCasesDatabase,
  validateCasesDatabase,
} from '@/lib/cases-loader';
import {
  MAX_SUSPECTS,
  MIN_SUSPECTS,
  computeDifficultyProfile,
} from '@/lib/difficulty';
import {
  generateCaseSeed,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from '@/lib/room-code';
import {
  addLocalPassAndPlayPlayer,
  createInitialRoomState,
  removePlayerFromRoom,
  setAllPlayersExpression,
  updateRoomSettings,
  upsertPlayerInRoom,
} from '@/lib/room-state';

describe('cases.json loader & caveat policy', () => {
  it('loads data/cases.json cleanly and verifies every case has valid sources', () => {
    const db = loadCasesDatabase();
    const check = validateCasesDatabase(db);
    expect(check.valid).toBe(true);
    expect(check.errors).toEqual([]);
    expect(db.taxonomy.length).toBe(11);
    expect(db.cases.length).toBeGreaterThan(0);

    for (const c of db.cases) {
      expect(c.sources.length).toBeGreaterThan(0);
      for (const s of c.sources) {
        expect(s.title.trim().length).toBeGreaterThan(0);
        expect(s.url.startsWith('http')).toBe(true);
      }
    }
  });

  it('disables cases with a caveat field from real_old mode by default', () => {
    const db = loadCasesDatabase();
    const enabled = getEnabledRealOldCases(db);
    const disabledCaveatCases = db.cases.filter((c) => Boolean(c.caveat));

    expect(disabledCaveatCases.length).toBeGreaterThan(0);
    for (const caveatCase of disabledCaveatCases) {
      expect(enabled.some((e) => e.id === caveatCase.id)).toBe(false);
    }
    expect(enabled.every((c) => !c.caveat)).toBe(true);
  });
});

describe('difficulty scaling', () => {
  it('clamps suspect count between MIN_SUSPECTS and MAX_SUSPECTS', () => {
    expect(computeDifficultyProfile(1).suspectCount).toBe(MIN_SUSPECTS);
    expect(computeDifficultyProfile(99).suspectCount).toBe(MAX_SUSPECTS);
  });

  it('increases clues, contradictions, red herrings, and connection depth as suspects increase', () => {
    const low = computeDifficultyProfile(3);
    const mid = computeDifficultyProfile(6);
    const high = computeDifficultyProfile(10);

    expect(mid.cluesCount).toBeGreaterThan(low.cluesCount);
    expect(high.cluesCount).toBeGreaterThan(mid.cluesCount);

    expect(mid.contradictionsCount).toBeGreaterThan(low.contradictionsCount);
    expect(high.contradictionsCount).toBeGreaterThan(mid.contradictionsCount);

    expect(mid.redHerringsCount).toBeGreaterThan(low.redHerringsCount);
    expect(high.redHerringsCount).toBeGreaterThan(mid.redHerringsCount);

    expect(high.connectionsDepth).toBeGreaterThan(low.connectionsDepth);
  });
});

describe('room codes and seeds', () => {
  it('generates valid 6-letter uppercase room codes', () => {
    for (let i = 0; i < 20; i += 1) {
      const code = generateRoomCode();
      expect(isValidRoomCode(code)).toBe(true);
      expect(code).toHaveLength(6);
    }
  });

  it('normalizes user input and validates 6-letter room codes', () => {
    expect(normalizeRoomCode(' ab1c d e f ! ')).toBe('ABCDEF');
    expect(isValidRoomCode('ABCDEF')).toBe(true);
    expect(isValidRoomCode('ABCD')).toBe(false);
    expect(isValidRoomCode('AB1DEF')).toBe(false);
  });

  it('generates EBI-prefixed case seeds', () => {
    const seed = generateCaseSeed();
    expect(seed).toMatch(/^EBI-[A-Z0-9]{4}$/);
  });
});

describe('avatar config sanitization', () => {
  it('produces valid traits and falls back safely for untrusted values', () => {
    const randomAvatar = randomizeAvatar();
    const sanitizedRandom = sanitizeAvatarConfig(randomAvatar);
    expect(sanitizedRandom).toEqual(randomAvatar);

    const corrupted = sanitizeAvatarConfig({
      faceShape: 'triangle',
      skinTone: '#000000',
      hairStyle: 'invalid',
      accessory: 'laser',
    });
    expect(corrupted).toEqual(DEFAULT_AVATAR_CONFIG);
  });
});

describe('room state transitions', () => {
  it('creates an online room, adds/removes players, transfers host, and updates settings', () => {
    let room = createInitialRoomState({
      code: 'KMPWRT',
      mode: 'online',
      hostPlayer: {
        id: 'p1',
        name: 'كريم',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 1000,
    });

    expect(room.players).toHaveLength(1);
    expect(room.players[0].isHost).toBe(true);

    room = upsertPlayerInRoom(
      room,
      { id: 'p2', name: 'سارة', avatar: DEFAULT_AVATAR_CONFIG },
      1100,
    );
    expect(room.players).toHaveLength(2);

    room = updateRoomSettings(room, { suspectCount: 8, category: 'real_old' }, 1200);
    expect(room.settings.suspectCount).toBe(8);
    expect(room.settings.category).toBe('real_old');

    room = setAllPlayersExpression(room, 'shocked', 1300);
    expect(room.players.every((p) => p.expression === 'shocked')).toBe(true);

    room = removePlayerFromRoom(room, 'p1', 1400);
    expect(room.players).toHaveLength(1);
    expect(room.hostId).toBe('p2');
    expect(room.players[0].isHost).toBe(true);
  });

  it('supports adding local pass-and-play players in single_phone mode', () => {
    let room = createInitialRoomState({
      code: 'NILERT',
      mode: 'single_phone',
      hostPlayer: {
        id: 'host1',
        name: 'أحمد',
        avatar: DEFAULT_AVATAR_CONFIG,
      },
      now: 2000,
    });

    room = addLocalPassAndPlayPlayer(room, 'منة', randomizeAvatar(), 2100);
    room = addLocalPassAndPlayPlayer(room, 'يوسف', randomizeAvatar(), 2200);

    expect(room.settings.mode).toBe('single_phone');
    expect(room.players).toHaveLength(3);
    expect(room.players.every((p) => p.isReady)).toBe(true);
  });
});
