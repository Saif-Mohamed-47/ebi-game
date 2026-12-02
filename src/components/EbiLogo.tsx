import React from 'react';
import { ShieldAlert } from 'lucide-react';

interface EbiLogoProps {
  compact?: boolean;
}

export const EbiLogo: React.FC<EbiLogoProps> = ({ compact = false }) => {
  return (
    <div className="inline-flex items-center gap-3">
      <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-400/50 bg-gradient-to-br from-amber-500/25 via-amber-900/20 to-slate-900 shadow-[0_0_24px_rgba(245,158,11,0.2)]">
        <ShieldAlert className="h-6 w-6 text-amber-400" />
        <span className="absolute -bottom-1 -left-1 rounded bg-red-700 px-1 text-[9px] font-black tracking-wider text-white">
          AI
        </span>
      </div>
      <div className="text-right">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xl font-black tracking-widest text-amber-400 sm:text-2xl">
            EBI
          </span>
          <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-200">
            Egyptian Bureau of Investigation
          </span>
        </div>
        {!compact && (
          <p className="text-xs font-medium text-slate-300 sm:text-sm">
            لعبة تحقيق مصرية بالذكاء الاصطناعي
          </p>
        )}
      </div>
    </div>
  );
};
