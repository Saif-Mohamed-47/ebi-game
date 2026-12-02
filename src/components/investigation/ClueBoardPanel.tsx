'use client';

import React from 'react';
import {
  FileSearch,
  Flame,
  Lock,
  Snowflake,
  Unlock,
} from 'lucide-react';
import type { ClientCaseClue } from '@/types/cases';

interface ClueBoardPanelProps {
  clues: ClientCaseClue[];
  unlockedClueRound: 1 | 2 | 3;
  lostClueIds: string[];
  isHost: boolean;
  onUnlockNextRound?: () => void;
}

export const ClueBoardPanel: React.FC<ClueBoardPanelProps> = ({
  clues,
  unlockedClueRound,
  lostClueIds,
  isHost,
  onUnlockNextRound,
}) => {
  const openCluesCount = clues.filter(
    (c) => c.round <= unlockedClueRound && !lostClueIds.includes(c.id),
  ).length;
  const lockedCluesCount = clues.filter(
    (c) => c.round > unlockedClueRound && !lostClueIds.includes(c.id),
  ).length;

  return (
    <div className="rounded-3xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSearch className="h-5 w-5 text-amber-400" />
          <h3 className="text-base font-black text-white">
            لوحة كروت الأدلة (الجولة {unlockedClueRound} / 3)
          </h3>
        </div>

        <div className="flex items-center gap-2">
          <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-300">
            {openCluesCount} مفتوحة
          </span>
          {isHost && unlockedClueRound < 3 && onUnlockNextRound && (
            <button
              type="button"
              onClick={onUnlockNextRound}
              className="inline-flex items-center gap-1 rounded-xl border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25"
            >
              <Unlock className="h-3.5 w-3.5" />
              <span>افتح أدلة جولة {unlockedClueRound + 1}</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        {clues.map((clue) => {
          const isLost = lostClueIds.includes(clue.id);
          const isUnlocked = clue.round <= unlockedClueRound;

          if (isLost) {
            return (
              <div
                key={clue.id}
                className="flex flex-col justify-center rounded-2xl border border-dashed border-sky-500/35 bg-sky-950/20 p-3.5 text-xs"
              >
                <div className="mb-1 flex items-center gap-1.5 font-black text-sky-300">
                  <Snowflake className="h-4 w-4" />
                  <span>دليل برد وضاع ({clue.title})</span>
                </div>
                <p className="text-slate-400">
                  تم فقدان تفاصيل هذا الدليل كتمن للتلميح أثناء التحقيق.
                </p>
              </div>
            );
          }

          if (!isUnlocked) {
            return (
              <div
                key={clue.id}
                className="flex items-center gap-2.5 rounded-2xl border border-dashed border-slate-700/90 bg-slate-950/50 p-3.5 text-xs text-slate-500"
              >
                <Lock className="h-4 w-4 shrink-0 text-amber-500/70" />
                <div>
                  <div className="font-bold text-slate-400">
                    كارت دليل مقفول — جولة {clue.round}
                  </div>
                  <div>بيتفتح تدريجياً مع تقدم التحقيق</div>
                </div>
              </div>
            );
          }

          return (
            <article
              key={clue.id}
              className={`rounded-2xl border p-3.5 transition ${
                clue.round >= 2
                  ? 'border-amber-500/35 bg-gradient-to-br from-amber-950/20 to-slate-950/85'
                  : 'border-slate-800 bg-slate-950/80'
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs font-black text-amber-300">
                  {clue.title}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-slate-300">
                  {clue.round >= 2 && (
                    <Flame className="h-3 w-3 text-amber-400" />
                  )}
                  <span>جولة {clue.round}</span>
                </span>
              </div>
              <p className="text-xs leading-relaxed text-slate-200">
                {clue.description}
              </p>
            </article>
          );
        })}
      </div>

      {lockedCluesCount > 0 && (
        <p className="mt-3 text-[11px] text-slate-400">
          لسه باقي {lockedCluesCount} كروت أدلة ممكن تقلب نظرياتكم لما تتفتح.
        </p>
      )}
    </div>
  );
};
