import Link from 'next/link';
import { EbiLogo } from '@/components/EbiLogo';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4 text-center">
      <div className="mb-6">
        <EbiLogo />
      </div>
      <div className="w-full rounded-3xl border border-amber-500/25 bg-slate-900/85 p-7 shadow-2xl">
        <div className="font-mono text-4xl font-black text-amber-400">404</div>
        <h1 className="mt-2 text-xl font-black text-white">
          الملف ده مش موجود في أرشيف EBI
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          الرابط اللي فتحته غير صحيح أو اتنقل. ارجع للصفحة الرئيسية وافتح غرفة
          جديدة مع صحابك.
        </p>
        <Link
          href="/"
          className="mt-5 inline-flex items-center justify-center rounded-2xl bg-amber-500 px-5 py-3 text-sm font-black text-slate-950 transition hover:bg-amber-400"
        >
          الرجوع للصفحة الرئيسية
        </Link>
      </div>
    </main>
  );
}
