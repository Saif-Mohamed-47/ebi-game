'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { USER_MESSAGES } from '@/lib/errors/user-messages';

export default function RoomErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const params = useParams<{ code?: string }>();
  const rawCode = typeof params?.code === 'string' ? params.code.toUpperCase() : 'ROOM';
  const retryKey = `ebi_room_err_retry_${rawCode}`;
  const [alreadyRetried, setAlreadyRetried] = useState(false);

  useEffect(() => {
    console.error('[EBI RoomErrorBoundary]', error);
    try {
      if (typeof window !== 'undefined') {
        setAlreadyRetried(window.sessionStorage.getItem(retryKey) === '1');
      }
    } catch {
      // Ignore sessionStorage errors
    }
  }, [error, retryKey]);

  const handleReturnToRoom = () => {
    if (alreadyRetried) return;
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem(retryKey, '1');
      }
    } catch {
      // Ignore sessionStorage errors
    }
    setAlreadyRetried(true);
    reset();
  };

  const handleClearLocalSnapshotAndRetry = () => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(`ebi_room_snapshot_${rawCode}`);
        window.localStorage.removeItem(`ebi_room_snapshot_v2_${rawCode}`);
        window.sessionStorage.removeItem(retryKey);
      }
    } catch {
      // Ignore storage errors
    }
    setAlreadyRetried(false);
    reset();
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
      <div
        role="alert"
        data-testid="room-error-boundary"
        className="w-full space-y-4 rounded-3xl border border-red-500/40 bg-slate-900/95 p-6 shadow-2xl"
      >
        <ShieldAlert className="mx-auto h-9 w-9 text-red-400" />
        <h1 className="text-lg font-black text-white">تعذر عرض الغرفة مؤقتاً</h1>
        <p className="text-xs leading-relaxed text-slate-300">
          {alreadyRetried
            ? USER_MESSAGES.room_render_failed
            : 'تقدر ترجع للغرفة أو تمسح الحالة المحلية للغرفة دي وتجرّب تاني.'}
        </p>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          {!alreadyRetried && (
            <button
              type="button"
              onClick={handleReturnToRoom}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-black text-slate-950 hover:bg-amber-400"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>ارجع للغرفة</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleClearLocalSnapshotAndRetry}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>امسح الحالة المحلية وارجع</span>
          </button>
          <Link
            href="/"
            className="rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-bold text-slate-300 hover:border-amber-400/50"
          >
            الرئيسية
          </Link>
        </div>
      </div>
    </main>
  );
}
