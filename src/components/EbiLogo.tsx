import React from 'react';
import { Shield } from 'lucide-react';

interface EbiLogoProps {
  compact?: boolean;
}

export const EbiLogo: React.FC<EbiLogoProps> = ({ compact = false }) => {
  return (
    <div className="inline-flex items-center gap-3">
      <div className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border-2 border-amber-400/60 bg-gradient-to-br from-amber-500/30 via-amber-900/30 to-slate-950 shadow-[0_0_28px_rgba(245,158,11,0.28)]">
        <Shield className="h-6 w-6 fill-amber-400/20 text-amber-300" />
        <span className="absolute -bottom-1.5 -left-1.5 rounded-md border border-red-400/50 bg-red-600 px-1.5 py-0.5 font-mono text-[9px] font-black tracking-wider text-white shadow">
          AI
        </span>
      </div>
      <div className="text-right">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-2xl font-black tracking-widest text-amber-400 drop-shadow-[0_2px_10px_rgba(245,158,11,0.3)]">
            EBI
          </span>
          <span className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold tracking-wide text-amber-200">
            Egyptian Bureau of Investigation
          </span>
        </div>
        {!compact && (
          <p className="mt-0.5 text-xs font-semibold text-slate-300 sm:text-sm">
            لعبة تحقيق مصرية بالذكاء الاصطناعي
          </p>
        )}
      </div>
    </div>
  );
};
