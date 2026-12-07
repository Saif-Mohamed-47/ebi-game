'use client';

import React from 'react';
import Link from 'next/link';
import {
  BOOTSTRAP_RETRY_BACKOFFS_MS,
  describeBootstrapAttempt,
  describeBootstrapFailure,
  type BootstrapFailureReason,
  type BootstrapTerminal,
} from '@/lib/realtime/bootstrap';

interface BootstrapBlockedCardProps {
  code: string;
  reason: BootstrapFailureReason;
  errorMessage?: string;
  supportLine?: string;
  attempt: number;
  terminal: BootstrapTerminal;
  hasSavedSnapshot: boolean;
  copiedCode?: boolean;
  simulated?: boolean;
  onRetry: () => void;
  onUseSavedSnapshot?: () => void;
  onEnterCode: () => void;
  onCopyCode: () => void;
}

export const BootstrapBlockedCard: React.FC<BootstrapBlockedCardProps> = ({
  code,
  reason,
  errorMessage,
  supportLine,
  attempt,
  terminal,
  hasSavedSnapshot,
  copiedCode = false,
  simulated = false,
  onRetry,
  onUseSavedSnapshot,
  onEnterCode,
  onCopyCode,
}) => {
  const maxAttempts = BOOTSTRAP_RETRY_BACKOFFS_MS.length;
  const failure = describeBootstrapFailure({
    reason,
    errorMessage,
  });
  const info = describeBootstrapAttempt({
    attempt,
    max: maxAttempts,
    terminal,
    autoRetry: failure.autoRetry,
  });
  const showAutoRetry = info.showAutoRetry && failure.autoRetry;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
      <div
        role="alert"
        data-testid="bootstrap-blocked-card"
        data-bootstrap-reason={reason}
        data-bootstrap-attempt={attempt}
        data-bootstrap-max-attempts={maxAttempts}
        data-simulated={simulated ? '1' : undefined}
        className="w-full space-y-4 rounded-3xl border border-red-500/40 bg-slate-900/90 p-6 shadow-xl"
      >
        <div className="space-y-1">
          <h1 className="text-lg font-black text-red-300">{failure.titleAr}</h1>
          {info.attemptLabelAr && (
            <p className="text-xs font-bold text-amber-300">
              {info.attemptLabelAr}
            </p>
          )}
        </div>

        <p className="text-xs leading-relaxed text-slate-300">
          {failure.subtitleAr}
        </p>

        {showAutoRetry && info.nextDelayMs !== null && (
          <p className="text-[11px] font-semibold text-slate-400">
            إعادة المحاولة تلقائياً بعد {Math.round(info.nextDelayMs / 1000)} ثانية
          </p>
        )}

        {supportLine && (
          <details
            data-testid="bootstrap-support-details"
            className="rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2 text-right text-[11px] text-slate-400"
          >
            <summary className="cursor-pointer select-none font-bold text-slate-300">
              تفاصيل للدعم
            </summary>
            <code
              dir="ltr"
              className="mt-2 block overflow-x-auto whitespace-nowrap text-left font-mono text-[11px] text-slate-300 select-all"
            >
              {supportLine}
            </code>
          </details>
        )}

        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-black text-slate-950 hover:bg-amber-400"
          >
            استرجاع
          </button>
          {hasSavedSnapshot && onUseSavedSnapshot && (
            <button
              type="button"
              onClick={onUseSavedSnapshot}
              className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              ادخل بالحالة المحفوظة
            </button>
          )}
          {failure.showEnterCode && (
            <button
              type="button"
              onClick={onEnterCode}
              className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              ادخل بالكود
            </button>
          )}
          <button
            type="button"
            onClick={onCopyCode}
            className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
          >
            {copiedCode ? `اتنسخ (${code})` : 'نسخ الكود'}
          </button>
          <Link
            href="/"
            className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
          >
            الرجوع للرئيسية
          </Link>
        </div>
      </div>
    </main>
  );
};
