'use client';

import React, { useId } from 'react';
import { sanitizeAvatarConfig } from '@/lib/avatar';
import type { AvatarConfig, AvatarExpression } from '@/types/game';

interface PlayerAvatarProps {
  config: AvatarConfig;
  expression?: AvatarExpression;
  size?: number;
  className?: string;
  label?: string;
}

function darkenHex(hex: string, amount = 22): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const num = parseInt(clean, 16);
  const r = Math.max(0, (num >> 16) - amount);
  const g = Math.max(0, ((num >> 8) & 0xff) - amount);
  const b = Math.max(0, (num & 0xff) - amount);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export const PlayerAvatar: React.FC<PlayerAvatarProps> = ({
  config: rawConfig,
  expression = 'neutral',
  size = 80,
  className = '',
  label,
}) => {
  const clipId = useId();
  const config = sanitizeAvatarConfig(rawConfig);
  const shadowTone = darkenHex(config.skinTone, 24);
  const hairShade = darkenHex(config.hairColor, 18);

  const headPath = (() => {
    switch (config.faceShape) {
      case 'round':
        return 'M31 56 C31 32, 89 32, 89 56 C89 82, 76 92, 60 92 C44 92, 31 82, 31 56 Z';
      case 'square':
        return 'M32 52 C32 33, 88 33, 88 52 L87 75 C87 87, 75 92, 60 92 C45 92, 33 87, 33 75 Z';
      case 'oval':
      default:
        return 'M33 54 C33 31, 87 31, 87 54 C87 77, 74 93, 60 93 C46 93, 33 77, 33 54 Z';
    }
  })();

  const renderEyes = () => {
    if (expression === 'shocked') {
      return (
        <g>
          <circle cx="48" cy="58" r="6" fill="#FFFFFF" stroke="#1A1A1A" strokeWidth="1.4" />
          <circle cx="72" cy="58" r="6" fill="#FFFFFF" stroke="#1A1A1A" strokeWidth="1.4" />
          <circle cx="48" cy="58" r="2.2" fill="#141414" />
          <circle cx="72" cy="58" r="2.2" fill="#141414" />
        </g>
      );
    }

    if (config.eyeStyle === 'wink') {
      return (
        <g>
          <ellipse cx="48" cy="58" rx="4.2" ry="4.6" fill="#171717" />
          <circle cx="49.3" cy="56.5" r="1.4" fill="#FFFFFF" />
          <path
            d="M67 58.5 Q72 54.5 77 58.5"
            fill="none"
            stroke="#171717"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </g>
      );
    }

    const ry = config.eyeStyle === 'wide' ? 5.2 : config.eyeStyle === 'sharp' ? 3.5 : 4.3;
    const rx = config.eyeStyle === 'wide' ? 4.8 : 4.2;

    return (
      <g>
        <ellipse cx="48" cy="58" rx={rx} ry={ry} fill="#171717" />
        <ellipse cx="72" cy="58" rx={rx} ry={ry} fill="#171717" />
        <circle cx="49.4" cy="56.6" r="1.4" fill="#FFFFFF" />
        <circle cx="73.4" cy="56.6" r="1.4" fill="#FFFFFF" />
        {config.eyeStyle === 'sharp' && (
          <>
            <line x1="42" y1="55.5" x2="53" y2="56" stroke="#171717" strokeWidth="1.5" strokeLinecap="round" />
            <line x1="78" y1="55.5" x2="67" y2="56" stroke="#171717" strokeWidth="1.5" strokeLinecap="round" />
          </>
        )}
      </g>
    );
  };

  const renderEyebrows = () => {
    const browColor = config.hairStyle === 'bald' ? '#2A221E' : config.hairColor;
    switch (expression) {
      case 'nervous':
        return (
          <g stroke={browColor} strokeWidth="2.6" strokeLinecap="round" fill="none">
            <path d="M41 51 Q47 47 54 49" />
            <path d="M66 49 Q73 47 79 51" />
          </g>
        );
      case 'confident':
        return (
          <g stroke={browColor} strokeWidth="2.8" strokeLinecap="round" fill="none">
            <path d="M41 49 L54 51" />
            <path d="M66 49.5 Q73 46 79 48.5" />
          </g>
        );
      case 'shocked':
        return (
          <g stroke={browColor} strokeWidth="2.6" strokeLinecap="round" fill="none">
            <path d="M41 46 Q48 41 54 45" />
            <path d="M66 45 Q72 41 79 46" />
          </g>
        );
      case 'neutral':
      default:
        return (
          <g stroke={browColor} strokeWidth="2.6" strokeLinecap="round" fill="none">
            <path d="M42 50 Q48 47.5 54 49.5" />
            <path d="M66 49.5 Q72 47.5 78 50" />
          </g>
        );
    }
  };

  const renderMouth = () => {
    switch (expression) {
      case 'nervous':
        return (
          <path
            d="M50 77 Q54 74 57 77 Q60 80 63 77 Q66 74 70 77"
            fill="none"
            stroke="#592622"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        );
      case 'confident':
        return (
          <path
            d="M51 75 Q60 79 71 72"
            fill="none"
            stroke="#592622"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        );
      case 'shocked':
        return (
          <ellipse
            cx="60"
            cy="77"
            rx="5.2"
            ry="6.4"
            fill="#52191B"
            stroke="#2D0C0E"
            strokeWidth="1.5"
          />
        );
      case 'neutral':
      default:
        return (
          <path
            d="M52 75 Q60 80 68 75"
            fill="none"
            stroke="#592622"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        );
    }
  };

  const renderBackHair = () => {
    if (config.hairStyle === 'long_wavy') {
      return (
        <path
          d="M27 52 C24 30, 42 20, 60 20 C78 20, 96 30, 93 52 L96 92 C90 98, 78 96, 76 90 L44 90 C42 96, 30 98, 24 92 Z"
          fill={hairShade}
        />
      );
    }
    if (config.hairStyle === 'bun') {
      return <circle cx="60" cy="21" r="12" fill={hairShade} />;
    }
    if (config.hairStyle === 'hijab') {
      return (
        <path
          d="M25 58 C25 27, 41 20, 60 20 C79 20, 95 27, 95 58 L97 104 L23 104 Z"
          fill={config.hairColor}
        />
      );
    }
    return null;
  };

  const renderFrontHair = () => {
    switch (config.hairStyle) {
      case 'bald':
        return (
          <path
            d="M46 37 Q54 33 63 35"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity="0.28"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        );
      case 'hijab':
        return (
          <g>
            <path
              d="M29 56 C29 31, 44 25, 60 25 C76 25, 91 31, 91 56 C87 42, 74 37, 60 37 C46 37, 33 42, 29 56 Z"
              fill={hairShade}
            />
            <path
              d="M32 76 Q60 99 88 76 L92 106 L28 106 Z"
              fill={config.hairColor}
            />
          </g>
        );
      case 'curly':
        return (
          <g fill={config.hairColor}>
            <circle cx="40" cy="36" r="10" />
            <circle cx="52" cy="30" r="11" />
            <circle cx="67" cy="30" r="11" />
            <circle cx="80" cy="36" r="10" />
            <circle cx="33" cy="46" r="7" />
            <circle cx="87" cy="46" r="7" />
          </g>
        );
      case 'spiky':
        return (
          <path
            d="M32 49 L30 33 L42 37 L47 21 L57 32 L66 19 L73 33 L86 27 L84 41 L91 49 C82 39, 71 37, 60 37 C49 37, 38 39, 32 49 Z"
            fill={config.hairColor}
          />
        );
      case 'parted':
        return (
          <path
            d="M31 53 C30 29, 46 23, 62 23 C79 23, 90 31, 89 53 C82 41, 70 38, 56 39 C47 40, 39 45, 31 53 Z"
            fill={config.hairColor}
          />
        );
      case 'long_wavy':
      case 'bun':
        return (
          <path
            d="M31 52 C32 29, 46 24, 60 24 C74 24, 88 29, 89 52 C81 40, 71 37, 60 37 C49 37, 39 40, 31 52 Z"
            fill={config.hairColor}
          />
        );
      case 'short_fade':
      default:
        return (
          <path
            d="M32 50 C32 30, 44 23, 60 23 C76 23, 88 30, 88 50 C83 41, 73 37, 60 37 C47 37, 37 41, 32 50 Z"
            fill={config.hairColor}
          />
        );
    }
  };

  const renderAccessory = () => {
    switch (config.accessory) {
      case 'glasses':
        return (
          <g stroke="#E5B94C" strokeWidth="2.2" fill="rgba(255,255,255,0.08)">
            <rect x="38" y="51" width="19" height="14" rx="4" />
            <rect x="63" y="51" width="19" height="14" rx="4" />
            <line x1="57" y1="57" x2="63" y2="57" />
            <line x1="33" y1="56" x2="38" y2="56" />
            <line x1="82" y1="56" x2="87" y2="56" />
          </g>
        );
      case 'sunglasses':
        return (
          <g>
            <rect x="37" y="51" width="20" height="14" rx="4" fill="#12141A" stroke="#D4AF37" strokeWidth="1.6" />
            <rect x="63" y="51" width="20" height="14" rx="4" fill="#12141A" stroke="#D4AF37" strokeWidth="1.6" />
            <line x1="57" y1="56" x2="63" y2="56" stroke="#D4AF37" strokeWidth="2" />
            <line x1="40" y1="62" x2="49" y2="53" stroke="#FFFFFF" strokeOpacity="0.28" strokeWidth="1.8" />
            <line x1="66" y1="62" x2="75" y2="53" stroke="#FFFFFF" strokeOpacity="0.28" strokeWidth="1.8" />
          </g>
        );
      case 'mustache':
        return (
          <path
            d="M46 70 Q53 65 60 69 Q67 65 74 70 Q68 74 60 72 Q52 74 46 70 Z"
            fill={config.hairColor}
          />
        );
      case 'beard':
        return (
          <path
            d="M34 65 C35 84, 46 95, 60 95 C74 95, 85 84, 86 65 C83 72, 74 76, 60 76 C46 76, 37 72, 34 65 Z"
            fill={config.hairColor}
            fillOpacity="0.92"
          />
        );
      case 'earpiece':
        return (
          <g>
            <rect x="87" y="56" width="5" height="10" rx="2" fill="#1F2937" stroke="#F59E0B" strokeWidth="1.1" />
            <path d="M89.5 66 Q90 78 83 84" fill="none" stroke="#9CA3AF" strokeWidth="1.8" strokeDasharray="2 2" />
          </g>
        );
      case 'tarboosh':
        return (
          <g>
            <path d="M40 31 L44 12 L76 12 L80 31 Z" fill="#9E1B24" stroke="#680E15" strokeWidth="1.4" />
            <ellipse cx="60" cy="12" rx="16" ry="3.2" fill="#B5222C" />
            <path d="M74 13 Q83 18 81 30" fill="none" stroke="#18181B" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="81" cy="31" r="2.2" fill="#18181B" />
          </g>
        );
      case 'none':
      default:
        return null;
    }
  };

  const renderExpressionOverlays = () => {
    if (expression === 'nervous') {
      return (
        <path
          d="M84 40 C84 40, 89 47, 89 50 A5 5 0 1 1 79 50 C79 47, 84 40, 84 40 Z"
          fill="#60A5FA"
          stroke="#EFF6FF"
          strokeWidth="1"
        />
      );
    }
    if (expression === 'shocked') {
      return (
        <g stroke="#FBBF24" strokeWidth="2.2" strokeLinecap="round">
          <line x1="16" y1="30" x2="24" y2="36" />
          <line x1="14" y1="43" x2="22" y2="45" />
          <line x1="104" y1="30" x2="96" y2="36" />
          <line x1="106" y1="43" x2="98" y2="45" />
        </g>
      );
    }
    if (expression === 'confident') {
      return (
        <path
          d="M93 26 L95 31 L100 33 L95 35 L93 40 L91 35 L86 33 L91 31 Z"
          fill="#FBBF24"
        />
      );
    }
    return null;
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={className}
      role="img"
      aria-label={label ?? 'أفاتار المحقق'}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x="2" y="2" width="116" height="116" rx="28" />
        </clipPath>
      </defs>

      <g clipPath={`url(#${clipId})`}>
        {/* Background */}
        <rect x="0" y="0" width="120" height="120" fill={config.bgColor} />
        <circle cx="60" cy="54" r="46" fill="#FFFFFF" fillOpacity="0.06" />

        {/* Back hair / hijab base */}
        {renderBackHair()}

        {/* Detective coat & collar */}
        <path d="M22 120 C24 96, 40 90, 60 90 C80 90, 96 96, 98 120 Z" fill="#1F2937" />
        <path d="M46 92 L60 112 L74 92" fill="#E5E7EB" />
        <path d="M41 94 L53 116 L46 92 Z" fill="#374151" />
        <path d="M79 94 L67 116 L74 92 Z" fill="#374151" />

        {/* Neck */}
        <rect x="52" y="81" width="16" height="16" rx="6" fill={shadowTone} />

        {/* Ears */}
        {config.hairStyle !== 'hijab' && (
          <g fill={shadowTone}>
            <circle cx="31" cy="60" r="6" />
            <circle cx="89" cy="60" r="6" />
          </g>
        )}

        {/* Face */}
        <path d={headPath} fill={config.skinTone} />

        {/* Soft nose */}
        <path
          d="M60 58 L58 67 Q60 69 62 67"
          fill="none"
          stroke={shadowTone}
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Eyes & Eyebrows */}
        {renderEyes()}
        {renderEyebrows()}

        {/* Beard / Mustache goes under mouth or around mouth cleanly */}
        {config.accessory === 'beard' && renderAccessory()}

        {/* Mouth */}
        {renderMouth()}

        {config.accessory === 'mustache' && renderAccessory()}

        {/* Front Hair */}
        {renderFrontHair()}

        {/* Glasses / Sunglasses / Earpiece / Tarboosh */}
        {config.accessory !== 'beard' && config.accessory !== 'mustache' && renderAccessory()}

        {/* Expression FX */}
        {renderExpressionOverlays()}
      </g>

      {/* Crisp Border */}
      <rect
        x="2"
        y="2"
        width="116"
        height="116"
        rx="28"
        fill="none"
        stroke="rgba(245, 158, 11, 0.35)"
        strokeWidth="2.5"
      />
    </svg>
  );
};
