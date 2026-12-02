import type { AvatarConfig, AvatarExpression } from '@/types/game';

function darkenHex(hex: string, amount = 22): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const num = parseInt(clean, 16);
  const r = Math.max(0, (num >> 16) - amount);
  const g = Math.max(0, ((num >> 8) & 0xff) - amount);
  const b = Math.max(0, (num & 0xff) - amount);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

/**
 * Generates a standalone SVG string matching PlayerAvatar.tsx
 * for rendering player avatars onto the Phase 5 Canvas share card.
 */
export function renderAvatarSvgString(
  config: AvatarConfig,
  expression: AvatarExpression = 'neutral',
  size = 120,
): string {
  const shadowTone = darkenHex(config.skinTone, 24);
  const hairShade = darkenHex(config.hairColor, 18);
  const browColor = config.hairStyle === 'bald' ? '#2A221E' : config.hairColor;

  const headPath =
    config.faceShape === 'round'
      ? 'M31 56 C31 32, 89 32, 89 56 C89 82, 76 92, 60 92 C44 92, 31 82, 31 56 Z'
      : config.faceShape === 'square'
        ? 'M32 52 C32 33, 88 33, 88 52 L87 75 C87 87, 75 92, 60 92 C45 92, 33 87, 33 75 Z'
        : 'M33 54 C33 31, 87 31, 87 54 C87 77, 74 93, 60 93 C46 93, 33 77, 33 54 Z';

  const backHair =
    config.hairStyle === 'long_wavy'
      ? `<path d="M27 52 C24 30, 42 20, 60 20 C78 20, 96 30, 93 52 L96 92 C90 98, 78 96, 76 90 L44 90 C42 96, 30 98, 24 92 Z" fill="${hairShade}" />`
      : config.hairStyle === 'bun'
        ? `<circle cx="60" cy="21" r="12" fill="${hairShade}" />`
        : config.hairStyle === 'hijab'
          ? `<path d="M25 58 C25 27, 41 20, 60 20 C79 20, 95 27, 95 58 L97 104 L23 104 Z" fill="${config.hairColor}" />`
          : '';

  const eyes =
    expression === 'shocked'
      ? `<circle cx="48" cy="58" r="6" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="1.4" />
         <circle cx="72" cy="58" r="6" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="1.4" />
         <circle cx="48" cy="58" r="2.2" fill="#141414" />
         <circle cx="72" cy="58" r="2.2" fill="#141414" />`
      : config.eyeStyle === 'wink'
        ? `<ellipse cx="48" cy="58" rx="4.2" ry="4.6" fill="#171717" />
           <circle cx="49.3" cy="56.5" r="1.4" fill="#FFFFFF" />
           <path d="M67 58.5 Q72 54.5 77 58.5" fill="none" stroke="#171717" stroke-width="2.5" stroke-linecap="round" />`
        : (() => {
            const ry = config.eyeStyle === 'wide' ? 5.2 : config.eyeStyle === 'sharp' ? 3.5 : 4.3;
            const rx = config.eyeStyle === 'wide' ? 4.8 : 4.2;
            return `<ellipse cx="48" cy="58" rx="${rx}" ry="${ry}" fill="#171717" />
                    <ellipse cx="72" cy="58" rx="${rx}" ry="${ry}" fill="#171717" />
                    <circle cx="49.4" cy="56.6" r="1.4" fill="#FFFFFF" />
                    <circle cx="73.4" cy="56.6" r="1.4" fill="#FFFFFF" />`;
          })();

  const brows =
    expression === 'nervous'
      ? `<g stroke="${browColor}" stroke-width="2.6" stroke-linecap="round" fill="none"><path d="M41 51 Q47 47 54 49" /><path d="M66 49 Q73 47 79 51" /></g>`
      : expression === 'confident'
        ? `<g stroke="${browColor}" stroke-width="2.8" stroke-linecap="round" fill="none"><path d="M41 49 L54 51" /><path d="M66 49.5 Q73 46 79 48.5" /></g>`
        : expression === 'shocked'
          ? `<g stroke="${browColor}" stroke-width="2.6" stroke-linecap="round" fill="none"><path d="M41 46 Q48 41 54 45" /><path d="M66 45 Q72 41 79 46" /></g>`
          : `<g stroke="${browColor}" stroke-width="2.6" stroke-linecap="round" fill="none"><path d="M42 50 Q48 47.5 54 49.5" /><path d="M66 49.5 Q72 47.5 78 50" /></g>`;

  const mouth =
    expression === 'nervous'
      ? `<path d="M50 77 Q54 74 57 77 Q60 80 63 77 Q66 74 70 77" fill="none" stroke="#592622" stroke-width="2.3" stroke-linecap="round" />`
      : expression === 'confident'
        ? `<path d="M51 75 Q60 79 71 72" fill="none" stroke="#592622" stroke-width="2.5" stroke-linecap="round" />`
        : expression === 'shocked'
          ? `<ellipse cx="60" cy="77" rx="5.2" ry="6.4" fill="#52191B" stroke="#2D0C0E" stroke-width="1.5" />`
          : `<path d="M52 75 Q60 80 68 75" fill="none" stroke="#592622" stroke-width="2.4" stroke-linecap="round" />`;

  const frontHair =
    config.hairStyle === 'bald'
      ? `<path d="M46 37 Q54 33 63 35" fill="none" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="2.4" stroke-linecap="round" />`
      : config.hairStyle === 'hijab'
        ? `<path d="M29 56 C29 31, 44 25, 60 25 C76 25, 91 31, 91 56 C87 42, 74 37, 60 37 C46 37, 33 42, 29 56 Z" fill="${hairShade}" />
           <path d="M32 76 Q60 99 88 76 L92 106 L28 106 Z" fill="${config.hairColor}" />`
        : config.hairStyle === 'curly'
          ? `<g fill="${config.hairColor}"><circle cx="40" cy="36" r="10" /><circle cx="52" cy="30" r="11" /><circle cx="67" cy="30" r="11" /><circle cx="80" cy="36" r="10" /></g>`
          : config.hairStyle === 'spiky'
            ? `<path d="M32 49 L30 33 L42 37 L47 21 L57 32 L66 19 L73 33 L86 27 L84 41 L91 49 C82 39, 71 37, 60 37 C49 37, 38 39, 32 49 Z" fill="${config.hairColor}" />`
            : `<path d="M32 50 C32 30, 44 23, 60 23 C76 23, 88 30, 88 50 C83 41, 73 37, 60 37 C47 37, 37 41, 32 50 Z" fill="${config.hairColor}" />`;

  const accessory =
    config.accessory === 'glasses'
      ? `<g stroke="#E5B94C" stroke-width="2.2" fill="rgba(255,255,255,0.08)"><rect x="38" y="51" width="19" height="14" rx="4" /><rect x="63" y="51" width="19" height="14" rx="4" /><line x1="57" y1="57" x2="63" y2="57" /></g>`
      : config.accessory === 'sunglasses'
        ? `<g><rect x="37" y="51" width="20" height="14" rx="4" fill="#12141A" stroke="#D4AF37" stroke-width="1.6" /><rect x="63" y="51" width="20" height="14" rx="4" fill="#12141A" stroke="#D4AF37" stroke-width="1.6" /><line x1="57" y1="56" x2="63" y2="56" stroke="#D4AF37" stroke-width="2" /></g>`
        : config.accessory === 'mustache'
          ? `<path d="M46 70 Q53 65 60 69 Q67 65 74 70 Q68 74 60 72 Q52 74 46 70 Z" fill="${config.hairColor}" />`
          : config.accessory === 'beard'
            ? `<path d="M34 65 C35 84, 46 95, 60 95 C74 95, 85 84, 86 65 C83 72, 74 76, 60 76 C46 76, 37 72, 34 65 Z" fill="${config.hairColor}" fill-opacity="0.92" />`
            : config.accessory === 'tarboosh'
              ? `<g><path d="M40 31 L44 12 L76 12 L80 31 Z" fill="#9E1B24" stroke="#680E15" stroke-width="1.4" /><ellipse cx="60" cy="12" rx="16" ry="3.2" fill="#B5222C" /><path d="M74 13 Q83 18 81 30" fill="none" stroke="#18181B" stroke-width="2.4" stroke-linecap="round" /></g>`
              : '';

  const fx =
    expression === 'nervous'
      ? `<path d="M84 40 C84 40, 89 47, 89 50 A5 5 0 1 1 79 50 C79 47, 84 40, 84 40 Z" fill="#60A5FA" stroke="#EFF6FF" stroke-width="1" />`
      : expression === 'shocked'
        ? `<g stroke="#FBBF24" stroke-width="2.2" stroke-linecap="round"><line x1="16" y1="30" x2="24" y2="36" /><line x1="104" y1="30" x2="96" y2="36" /></g>`
        : expression === 'confident'
          ? `<path d="M93 26 L95 31 L100 33 L95 35 L93 40 L91 35 L86 33 L91 31 Z" fill="#FBBF24" />`
          : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 120 120">
    <defs><clipPath id="clip"><rect x="2" y="2" width="116" height="116" rx="28" /></clipPath></defs>
    <g clip-path="url(#clip)">
      <rect x="0" y="0" width="120" height="120" fill="${config.bgColor}" />
      <circle cx="60" cy="54" r="46" fill="#FFFFFF" fill-opacity="0.06" />
      ${backHair}
      <path d="M22 120 C24 96, 40 90, 60 90 C80 90, 96 96, 98 120 Z" fill="#1F2937" />
      <path d="M46 92 L60 112 L74 92" fill="#E5E7EB" />
      <rect x="52" y="81" width="16" height="16" rx="6" fill="${shadowTone}" />
      <path d="${headPath}" fill="${config.skinTone}" />
      ${eyes}
      ${brows}
      ${config.accessory === 'beard' ? accessory : ''}
      ${mouth}
      ${config.accessory === 'mustache' ? accessory : ''}
      ${frontHair}
      ${config.accessory !== 'beard' && config.accessory !== 'mustache' ? accessory : ''}
      ${fx}
    </g>
    <rect x="2" y="2" width="116" height="116" rx="28" fill="none" stroke="rgba(245, 158, 11, 0.4)" stroke-width="2.5" />
  </svg>`;
}

export function avatarSvgToDataUrl(
  config: AvatarConfig,
  expression: AvatarExpression = 'neutral',
  size = 120,
): string {
  const svg = renderAvatarSvgString(config, expression, size);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
