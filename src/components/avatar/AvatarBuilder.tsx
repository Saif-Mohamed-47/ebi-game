'use client';

import React, { useState } from 'react';
import { Dices } from 'lucide-react';
import {
  ACCESSORIES,
  AVATAR_BG_COLORS,
  EXPRESSIONS,
  EYE_STYLES,
  FACE_SHAPES,
  HAIR_COLORS,
  HAIR_STYLES,
  SKIN_TONES,
  randomizeAvatar,
} from '@/lib/avatar';
import type { AvatarConfig, AvatarExpression } from '@/types/game';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';

interface AvatarBuilderProps {
  value: AvatarConfig;
  onChange: (next: AvatarConfig) => void;
  compact?: boolean;
}

export const AvatarBuilder: React.FC<AvatarBuilderProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const [previewExpression, setPreviewExpression] =
    useState<AvatarExpression>('neutral');

  const updateField = <K extends keyof AvatarConfig>(
    key: K,
    val: AvatarConfig[K],
  ) => {
    onChange({ ...value, [key]: val });
  };

  return (
    <div className="rounded-2xl border border-amber-500/20 bg-slate-900/80 p-4 sm:p-5">
      <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
        {/* Live Preview + Expression Switcher */}
        <div className="flex shrink-0 flex-col items-center gap-3">
          <div className="relative">
            <PlayerAvatar
              config={value}
              expression={previewExpression}
              size={compact ? 104 : 128}
              className="drop-shadow-[0_8px_20px_rgba(0,0,0,0.5)]"
            />
            <button
              type="button"
              onClick={() => onChange(randomizeAvatar())}
              className="absolute -bottom-2 -left-2 flex items-center gap-1 rounded-full border border-amber-400/40 bg-slate-950 px-2.5 py-1 text-xs font-semibold text-amber-300 shadow-lg transition hover:bg-amber-500/20"
              title="تغيير عشوائي"
            >
              <Dices className="h-3.5 w-3.5" />
              <span>عشوائي</span>
            </button>
          </div>

          <div className="w-full max-w-[220px]">
            <p className="mb-1.5 text-center text-[11px] text-slate-400">
              جرّب تعبير وشك وقت الاتهام والكشف:
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {EXPRESSIONS.map((exp) => {
                const active = previewExpression === exp.id;
                return (
                  <button
                    key={exp.id}
                    type="button"
                    onClick={() => setPreviewExpression(exp.id)}
                    className={`rounded-lg border px-2 py-1 text-xs transition ${
                      active
                        ? 'border-amber-400 bg-amber-500/20 font-bold text-amber-200'
                        : 'border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    {exp.badge} {exp.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Trait Controls */}
        <div className="flex-1 space-y-3.5 text-right">
          {/* Skin & Background Swatches */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                لون البشرة
              </label>
              <div className="flex flex-wrap gap-2">
                {SKIN_TONES.map((tone) => (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() => updateField('skinTone', tone.hex)}
                    aria-label={tone.label}
                    title={tone.label}
                    className={`h-7 w-7 rounded-full border-2 transition ${
                      value.skinTone === tone.hex
                        ? 'scale-110 border-amber-400 ring-2 ring-amber-400/30'
                        : 'border-slate-700 hover:scale-105'
                    }`}
                    style={{ backgroundColor: tone.hex }}
                  />
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                لون الخلفية
              </label>
              <div className="flex flex-wrap gap-2">
                {AVATAR_BG_COLORS.map((bg) => (
                  <button
                    key={bg.id}
                    type="button"
                    onClick={() => updateField('bgColor', bg.hex)}
                    aria-label={bg.label}
                    title={bg.label}
                    className={`h-7 w-7 rounded-full border-2 transition ${
                      value.bgColor === bg.hex
                        ? 'scale-110 border-amber-400 ring-2 ring-amber-400/30'
                        : 'border-slate-700 hover:scale-105'
                    }`}
                    style={{ backgroundColor: bg.hex }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Face Shape */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">
              شكل الوش
            </label>
            <div className="flex flex-wrap gap-1.5">
              {FACE_SHAPES.map((face) => (
                <button
                  key={face.id}
                  type="button"
                  onClick={() => updateField('faceShape', face.id)}
                  className={`rounded-lg border px-3 py-1 text-xs transition ${
                    value.faceShape === face.id
                      ? 'border-amber-400 bg-amber-500/20 font-semibold text-amber-200'
                      : 'border-slate-700 bg-slate-950/70 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {face.label}
                </button>
              ))}
            </div>
          </div>

          {/* Hair Style & Color */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">
              الشعر أو الحجاب
            </label>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {HAIR_STYLES.map((hair) => (
                <button
                  key={hair.id}
                  type="button"
                  onClick={() => updateField('hairStyle', hair.id)}
                  className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                    value.hairStyle === hair.id
                      ? 'border-amber-400 bg-amber-500/20 font-semibold text-amber-200'
                      : 'border-slate-700 bg-slate-950/70 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {hair.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-400">اللون:</span>
              {HAIR_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => updateField('hairColor', c.hex)}
                  aria-label={c.label}
                  title={c.label}
                  className={`h-6 w-6 rounded-full border-2 transition ${
                    value.hairColor === c.hex
                      ? 'scale-110 border-amber-400'
                      : 'border-slate-700 hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>
          </div>

          {/* Eyes & Accessories */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                العيون
              </label>
              <div className="flex flex-wrap gap-1.5">
                {EYE_STYLES.map((eye) => (
                  <button
                    key={eye.id}
                    type="button"
                    onClick={() => updateField('eyeStyle', eye.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                      value.eyeStyle === eye.id
                        ? 'border-amber-400 bg-amber-500/20 font-semibold text-amber-200'
                        : 'border-slate-700 bg-slate-950/70 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    {eye.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                الإكسسوار
              </label>
              <div className="flex flex-wrap gap-1.5">
                {ACCESSORIES.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => updateField('accessory', acc.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                      value.accessory === acc.id
                        ? 'border-amber-400 bg-amber-500/20 font-semibold text-amber-200'
                        : 'border-slate-700 bg-slate-950/70 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    {acc.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
