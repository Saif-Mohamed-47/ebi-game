'use client';

import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import type { FallbackReasonCode } from '@/types/cases';

export function resolveCapacityNoticeText(
  reason?: FallbackReasonCode | null,
  fallbackText?: string,
): string | null {
  if (reason && reason in USER_MESSAGES) {
    return USER_MESSAGES[reason as keyof typeof USER_MESSAGES];
  }
  const trimmed = fallbackText?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

interface CapacityNoticeProps {
  reason?: FallbackReasonCode | null;
  fallbackText?: string;
  titleAr?: string;
  isHost?: boolean;
  isRegenerating?: boolean;
  onRegenerate?: () => void;
  simulated?: boolean;
}

export const CapacityNotice: React.FC<CapacityNoticeProps> = ({
  reason,
  fallbackText,
  titleAr = 'تنبيه حول توليد القضية',
  isHost = false,
  isRegenerating = false,
  onRegenerate,
  simulated = false,
}) => {
  const body = resolveCapacityNoticeText(reason, fallbackText);
  if (!body) return null;

  return (
    <div
      data-testid="capacity-notice"
      data-capacity-reason={reason ?? ''}
      data-simulated={simulated ? '1' : undefined}
      className="mb-4 flex items-start gap-2.5 rounded-2xl border-2 border-amber-500/50 bg-amber-950/50 px-4 py-3 text-xs font-bold text-amber-100 shadow-lg"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
      <div className="space-y-1.5 flex-1">
        <div className="text-amber-300">{titleAr}</div>
        <p className="font-semibold text-amber-100/90">{body}</p>
        {isHost && onRegenerate && (
          <button
            type="button"
            disabled={isRegenerating}
            onClick={onRegenerate}
            className="mt-1 inline-flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-500/20 px-3 py-1 text-[11px] font-black text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3 w-3 ${isRegenerating ? 'animate-spin' : ''}`}
            />
            <span>جرّب توليد تاني</span>
          </button>
        )}
      </div>
    </div>
  );
};
