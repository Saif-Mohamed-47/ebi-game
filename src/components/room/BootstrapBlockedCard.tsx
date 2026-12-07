'use client';

import React from 'react';
import Link from 'next/link';
import {
  BOOTSTRAP_RETRY_BACKOFFS_MS,
  describeBootstrapAttempt,
  type BootstrapTerminal,
} from '@/lib/realtime/bootstrap';

interface BootstrapBlockedCardProps {
  code: string;
  errorMessage: string;
  attempt: number;
  terminal: BootstrapTerminal;
  hasSavedSnapshot: boolean;
  copiedCode?: boolean;
  onRetry: () => void;
  onUseSavedSnapshot?: () => void;
  onEnterCode: () => void;
  onCopyCode: () => void;
}

export const BootstrapBlockedCard: React.FC<BootstrapBlockedCardProps> = ({
  code,
  errorMessage,
  attempt,
  terminal,
  hasSavedSnapshot,
  copiedCode = false,
  onRetry,
  onUseSavedSnapshot,
  onEnterCode,
  onCopyCode,
}) => {
  const maxAttempts = BOOTSTRAP_RETRY_BACKOFFS_MS.length;
  const info = describeBootstrapAttempt({
    attempt,
    max: maxAttempts,
    terminal,
  });

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
      <div
        role="alert"
        data-testid="bootstrap-blocked-card"
        data-bootstrap-attempt={attempt}
        data-bootstrap-max-attempts={maxAttempts}
        className="w-full space-y-4 rounded-3xl border border-red-500/40 bg-slate-900/90 p-6 shadow-xl"
      >
        <div className="space-y-1">
          <h1 className="text-lg font-black text-red-300">تعذر تحميل الغرفة</h1>
          {info.attemptLabelAr && (
            <p className="text-xs font-bold text-amber-300">
              {info.attemptLabelAr}
            </p>
          )}
        </div>

        <p className="text-xs leading-relaxed text-slate-300">
          {errorMessage || 'انتهت محاولات الاتصال بالسيرفر.'}
        </p>

        {info.showAutoRetry && info.nextDelayMs !== null && (
          <p className="text-[11px] font-semibold text-slate-400">
            إعادة المحاولة تلقائياً بعد {Math.round(info.nextDelayMs / 1000)} ثانية
          </p>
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
          <button
            type="button"
            onClick={onEnterCode}
            className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
          >
            ادخل بالكود
          </button>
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
