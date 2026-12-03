import type {
  AvatarAccessory,
  AvatarConfig,
  AvatarExpression,
  EyeStyle,
  FaceShape,
  HairStyle,
  LocalPlayerProfile,
} from '@/types/game';

/**
 * Generates a cryptographically random UUID v4 player identifier.
 */
export function generatePlayerUuid(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto) {
    if (typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    if (typeof globalThis.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  throw new Error('Web Crypto API is unavailable for generating player UUID.');
}

export const AVATAR_STORAGE_KEY = 'ebi_local_profile_v1';

export const SKIN_TONES = [
  { id: 'fair', label: 'قمحي فاتح', hex: '#F3C9A8' },
  { id: 'olive', label: 'قمحي مصري', hex: '#DDA77B' },
  { id: 'bronze', label: 'برونزي', hex: '#C28457' },
  { id: 'caramel', label: 'أسمر دافئ', hex: '#9A603A' },
  { id: 'deep', label: 'أسمر غامق', hex: '#683D24' },
] as const;

export const HAIR_COLORS = [
  { id: 'black', label: 'أسود', hex: '#1E1B24' },
  { id: 'dark_brown', label: 'بني غامق', hex: '#442C22' },
  { id: 'chestnut', label: 'كستنائي', hex: '#7A462C' },
  { id: 'blonde', label: 'أشقر', hex: '#C99746' },
  { id: 'gray', label: 'رمادي', hex: '#8A93A2' },
  { id: 'burgundy', label: 'عنابي', hex: '#6B2436' },
] as const;

export const AVATAR_BG_COLORS = [
  { id: 'navy', label: 'كحلي ليلي', hex: '#1B2845' },
  { id: 'amber', label: 'كهرماني', hex: '#7C4A15' },
  { id: 'crimson', label: 'أحمر تحري', hex: '#6E1E2B' },
  { id: 'emerald', label: 'زمردي', hex: '#164A41' },
  { id: 'plum', label: 'بنفسجي غامق', hex: '#3D2652' },
  { id: 'slate', label: 'رمادي فحمي', hex: '#283244' },
] as const;

export const FACE_SHAPES: { id: FaceShape; label: string }[] = [
  { id: 'oval', label: 'بيضاوي' },
  { id: 'round', label: 'مدوّر' },
  { id: 'square', label: 'مربّع' },
];

export const HAIR_STYLES: { id: HairStyle; label: string }[] = [
  { id: 'short_fade', label: 'قصة قصيرة' },
  { id: 'curly', label: 'كيرلي' },
  { id: 'parted', label: 'مفرود بفرق' },
  { id: 'spiky', label: 'سبايكي' },
  { id: 'long_wavy', label: 'طويل مموج' },
  { id: 'bun', label: 'كحكة' },
  { id: 'hijab', label: 'حجاب' },
  { id: 'bald', label: 'أصلع' },
];

export const EYE_STYLES: { id: EyeStyle; label: string }[] = [
  { id: 'normal', label: 'طبيعي' },
  { id: 'sharp', label: 'عيون محقّق' },
  { id: 'wide', label: 'واسعة' },
  { id: 'wink', label: 'غمزة' },
];

export const ACCESSORIES: { id: AvatarAccessory; label: string }[] = [
  { id: 'none', label: 'بدون' },
  { id: 'glasses', label: 'نظارة' },
  { id: 'sunglasses', label: 'نظارة شمس' },
  { id: 'mustache', label: 'شنب' },
  { id: 'beard', label: 'دقن' },
  { id: 'earpiece', label: 'سماعة عميل' },
  { id: 'tarboosh', label: 'طربوش' },
];

export const EXPRESSIONS: { id: AvatarExpression; label: string; badge: string }[] = [
  { id: 'neutral', label: 'عادي', badge: '🧐' },
  { id: 'confident', label: 'واثق', badge: '😏' },
  { id: 'nervous', label: 'متوتر', badge: '😰' },
  { id: 'shocked', label: 'مصدوم', badge: '😱' },
];

export const DEFAULT_AVATAR_CONFIG: AvatarConfig = {
  faceShape: 'oval',
  skinTone: SKIN_TONES[1].hex,
  hairStyle: 'short_fade',
  hairColor: HAIR_COLORS[0].hex,
  eyeStyle: 'sharp',
  accessory: 'none',
  bgColor: AVATAR_BG_COLORS[0].hex,
};

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)];
}

/**
 * Generates a randomized avatar configuration using curated trait palettes.
 */
export function randomizeAvatar(rng: () => number = Math.random): AvatarConfig {
  return {
    faceShape: pickRandom(FACE_SHAPES, rng).id,
    skinTone: pickRandom(SKIN_TONES, rng).hex,
    hairStyle: pickRandom(HAIR_STYLES, rng).id,
    hairColor: pickRandom(HAIR_COLORS, rng).hex,
    eyeStyle: pickRandom(EYE_STYLES, rng).id,
    accessory: pickRandom(ACCESSORIES, rng).id,
    bgColor: pickRandom(AVATAR_BG_COLORS, rng).hex,
  };
}

/**
 * Validates and sanitizes an untrusted AvatarConfig loaded from storage or peers.
 */
export function sanitizeAvatarConfig(raw: unknown): AvatarConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AVATAR_CONFIG };
  const obj = raw as Partial<AvatarConfig>;

  const validFace = FACE_SHAPES.some((f) => f.id === obj.faceShape)
    ? (obj.faceShape as FaceShape)
    : DEFAULT_AVATAR_CONFIG.faceShape;
  const validSkin = SKIN_TONES.some((s) => s.hex === obj.skinTone)
    ? (obj.skinTone as string)
    : DEFAULT_AVATAR_CONFIG.skinTone;
  const validHair = HAIR_STYLES.some((h) => h.id === obj.hairStyle)
    ? (obj.hairStyle as HairStyle)
    : DEFAULT_AVATAR_CONFIG.hairStyle;
  const validHairColor = HAIR_COLORS.some((c) => c.hex === obj.hairColor)
    ? (obj.hairColor as string)
    : DEFAULT_AVATAR_CONFIG.hairColor;
  const validEye = EYE_STYLES.some((e) => e.id === obj.eyeStyle)
    ? (obj.eyeStyle as EyeStyle)
    : DEFAULT_AVATAR_CONFIG.eyeStyle;
  const validAccessory = ACCESSORIES.some((a) => a.id === obj.accessory)
    ? (obj.accessory as AvatarAccessory)
    : DEFAULT_AVATAR_CONFIG.accessory;
  const validBg = AVATAR_BG_COLORS.some((b) => b.hex === obj.bgColor)
    ? (obj.bgColor as string)
    : DEFAULT_AVATAR_CONFIG.bgColor;

  return {
    faceShape: validFace,
    skinTone: validSkin,
    hairStyle: validHair,
    hairColor: validHairColor,
    eyeStyle: validEye,
    accessory: validAccessory,
    bgColor: validBg,
  };
}

/**
 * Loads the player's local profile (nickname + SVG avatar config) from localStorage.
 * Stores zero images and zero personal data.
 */
export function loadLocalPlayerProfile(): LocalPlayerProfile {
  if (typeof window === 'undefined') {
    return {
      id: 'local_ssr',
      name: '',
      avatar: { ...DEFAULT_AVATAR_CONFIG },
    };
  }

  try {
    const raw = window.localStorage.getItem(AVATAR_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalPlayerProfile>;
      const rawId = typeof parsed.id === 'string' ? parsed.id.trim() : '';
      const hasLegacyDetId = !rawId || rawId.startsWith('det_');
      const profile: LocalPlayerProfile = {
        id: hasLegacyDetId ? generatePlayerUuid() : rawId,
        name: typeof parsed.name === 'string' ? parsed.name.slice(0, 24) : '',
        avatar: sanitizeAvatarConfig(parsed.avatar),
      };
      if (hasLegacyDetId) {
        saveLocalPlayerProfile(profile);
      }
      return profile;
    }
  } catch {
    // Ignore corrupted storage and regenerate cleanly
  }

  const fresh: LocalPlayerProfile = {
    id: generatePlayerUuid(),
    name: '',
    avatar: randomizeAvatar(),
  };
  saveLocalPlayerProfile(fresh);
  return fresh;
}

/**
 * Saves the player's local profile to localStorage.
 */
export function saveLocalPlayerProfile(profile: LocalPlayerProfile): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanId =
      typeof profile.id === 'string' &&
      profile.id.trim() &&
      !profile.id.trim().startsWith('det_')
        ? profile.id.trim()
        : generatePlayerUuid();
    const safe: LocalPlayerProfile = {
      id: cleanId,
      name: (profile.name || '').trim().slice(0, 24),
      avatar: sanitizeAvatarConfig(profile.avatar),
    };
    window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}
