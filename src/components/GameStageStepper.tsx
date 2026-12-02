'use client';

import React from 'react';
import { Compass, FileText, Gavel, MessageSquare, Trophy } from 'lucide-react';
import type { RoomPhase } from '@/types/game';

interface GameStageStepperProps {
  phase: RoomPhase;
}

const STAGES: {
  id: 'briefing' | 'interrogation' | 'discussion' | 'voting' | 'reveal';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'briefing', label: '1. ملف القضية', icon: FileText },
  { id: 'interrogation', label: '2. الاستجواب', icon: MessageSquare },
  { id: 'discussion', label: '3. النقاش', icon: Compass },
  { id: 'voting', label: '4. التصويت', icon: Gavel },
  { id: 'reveal', label: '5. الكشف', icon: Trophy },
];

function getPhaseRank(phase: RoomPhase): number {
  switch (phase) {
    case 'case_briefing':
      return 0;
    case 'interrogation':
      return 1;
    case 'discussion':
      return 2;
    case 'voting':
      return 3;
    case 'reveal':
      return 4;
    default:
      return -1;
  }
}

export const GameStageStepper: React.FC<GameStageStepperProps> = ({ phase }) => {
  const currentRank = getPhaseRank(phase);
  if (currentRank < 0) return null;

  return (
    <div className="mb-5 flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-slate-800/90 bg-slate-950/80 p-1.5">
      {STAGES.map((stage, idx) => {
        const Icon = stage.icon;
        const active = idx === currentRank;
        const passed = idx < currentRank;

        return (
          <div
            key={stage.id}
            className={`flex min-w-fit flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black transition ${
              active
                ? 'bg-amber-500 text-slate-950 shadow-[0_2px_14px_rgba(245,158,11,0.35)]'
                : passed
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-slate-500'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="whitespace-nowrap">{stage.label}</span>
          </div>
        );
      })}
    </div>
  );
};
