'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { RefreshCw, ShieldAlert } from 'lucide-react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[EBI ErrorBoundary]', error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4 text-center">
      <div className="w-full rounded-3xl border border-red-500/35 bg-slate-900/90 p-7 shadow-2xl">
        <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-red-400" />
        <h1 className="text-xl font-black text-white">
          حصل عطل مفاجئ في مكتب التحقيقات!
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-slate-300">
          ما تقلقش، بيانات أفاتارك وغرفتك محفوظة. جرّب إعادة التحميل أو ارجع
          للصفحة الرئيسية.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center gap-1.5 rounded-2xl bg-amber-500 px-5 py-2.5 text-xs font-black text-slate-950 hover:bg-amber-400"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>حاول تاني</span>
          </button>
          <Link
            href="/"
            className="rounded-2xl border border-slate-700 bg-slate-950 px-5 py-2.5 text-xs font-bold text-slate-200 hover:border-amber-400/50"
          >
            الصفحة الرئيسية
          </Link>
        </div>
      </div>
    </main>
  );
}
