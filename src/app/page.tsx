'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  DoorOpen,
  Lock,
  Smartphone,
  Sparkles,
  Users,
  Wifi,
} from 'lucide-react';
import { EbiLogo } from '@/components/EbiLogo';
import { AvatarBuilder } from '@/components/avatar/AvatarBuilder';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import {
  DEFAULT_AVATAR_CONFIG,
  loadLocalPlayerProfile,
  saveLocalPlayerProfile,
} from '@/lib/avatar';
import {
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from '@/lib/room-code';
import { createInitialRoomState } from '@/lib/room-state';
import { saveRoomSnapshotLocal } from '@/lib/realtime/room-transport';
import type { AvatarConfig, LocalPlayerProfile } from '@/types/game';

export default function HomePage() {
  const router = useRouter();
  const [profile, setProfile] = useState<LocalPlayerProfile>({
    id: 'pending',
    name: '',
    avatar: DEFAULT_AVATAR_CONFIG,
  });
  const [hydrated, setHydrated] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [showAvatarEditor, setShowAvatarEditor] = useState(true);

  useEffect(() => {
    const loaded = loadLocalPlayerProfile();
    setProfile(loaded);
    setHydrated(true);
  }, []);

  const handleNameChange = (name: string) => {
    const next = { ...profile, name: name.slice(0, 24) };
    setProfile(next);
    if (hydrated) saveLocalPlayerProfile(next);
    if (errorMsg) setErrorMsg('');
  };

  const handleAvatarChange = (avatar: AvatarConfig) => {
    const next = { ...profile, avatar };
    setProfile(next);
    if (hydrated) saveLocalPlayerProfile(next);
  };

  const ensureValidPlayerName = (): string | null => {
    const clean = profile.name.trim();
    if (clean.length < 2) {
      setErrorMsg('اكتب اسمك الأول (حرفين على الأقل) عشان نعرفك في التحقيق.');
      return null;
    }
    const saved = { ...profile, name: clean };
    setProfile(saved);
    saveLocalPlayerProfile(saved);
    return clean;
  };

  const handleCreateRoom = async (mode: 'online' | 'single_phone') => {
    const cleanName = ensureValidPlayerName();
    if (!cleanName) return;

    const code = generateRoomCode();
    const initialRoom = createInitialRoomState({
      code,
      mode,
      hostPlayer: {
        id: profile.id,
        name: cleanName,
        avatar: profile.avatar,
      },
    });
    saveRoomSnapshotLocal(initialRoom);

    if (mode === 'online') {
      try {
        await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create', code, room: initialRoom }),
        });
      } catch {
        // Ignore network errors; RoomLobby still syncs
      }
    }

    router.push(`/room/${code}?mode=${mode}`);
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = ensureValidPlayerName();
    if (!cleanName) return;

    const normalized = normalizeRoomCode(joinCode);
    if (!isValidRoomCode(normalized)) {
      setErrorMsg('كود الغرفة لازم يكون 4 حروف إنجليزية بالظبط (زي KMPW).');
      return;
    }
    router.push(`/room/${normalized}?mode=online&join=1`);
  };

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-6 sm:px-6 sm:py-10">
      {/* Top Nav / Brand */}
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <EbiLogo />
        <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/70 px-3.5 py-1.5 text-xs text-slate-300">
          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
          <span>الجاني شخصية AI مش لاعب</span>
        </div>
      </header>

      {/* Hero Banner */}
      <section className="mb-7 rounded-3xl border border-amber-500/20 bg-gradient-to-br from-slate-900/95 via-[#0e1524] to-slate-950 p-5 shadow-2xl sm:p-8">
        <div className="max-w-3xl space-y-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 text-xs font-bold text-red-300">
            <span>ملف سري للغاية • قعدات الصحاب</span>
          </div>
          <h1 className="text-2xl font-black leading-snug text-white sm:text-4xl">
            أهلاً بيكم في{' '}
            <span className="font-mono text-amber-400">EBI</span> — مكتب
            التحقيقات المصري
          </h1>
          <p className="text-sm leading-relaxed text-slate-300 sm:text-base">
            اقعدوا سوا، استجوبوا المشتبه فيهم بالذكاء الاصطناعي، افتحوا الأدلة
            والتناقضات، واكتشفوا مين الجاني قبل ما الوقت يخلص. الجاني هنا
            شخصية AI بتكدب بذكاء — وكل الصحاب في فريق واحد ضد القضية!
          </p>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="mb-6 rounded-2xl border border-red-500/40 bg-red-950/50 px-4 py-3 text-sm font-semibold text-red-200"
        >
          {errorMsg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left/Right Column 1: Player Identity & Avatar */}
        <section className="space-y-4 lg:col-span-7">
          <div className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5 backdrop-blur">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <PlayerAvatar
                  config={profile.avatar}
                  expression="confident"
                  size={52}
                />
                <div>
                  <h2 className="text-base font-extrabold text-white sm:text-lg">
                    بطاقة المحقق بتاعتك
                  </h2>
                  <p className="flex items-center gap-1.5 text-xs text-slate-400">
                    <Lock className="h-3 w-3 text-emerald-400" />
                    <span>بيتحفظ على جهازك بس — ممنوع صور أو بيانات شخصية</span>
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowAvatarEditor((v) => !v)}
                className="rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-1.5 text-xs font-semibold text-amber-300 transition hover:border-amber-500/40"
              >
                {showAvatarEditor ? 'إخفاء التعديل' : 'عدّل الأفاتار'}
              </button>
            </div>

            <div className="mb-4">
              <label
                htmlFor="detective-name"
                className="mb-1.5 block text-xs font-bold text-slate-300"
              >
                اسمك في القعدة
              </label>
              <input
                id="detective-name"
                type="text"
                maxLength={24}
                value={profile.name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="مثال: المحقق كريم، سارة، أبو حميد..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950/90 px-4 py-3 text-sm font-semibold text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/20"
              />
            </div>

            {showAvatarEditor && (
              <AvatarBuilder
                value={profile.avatar}
                onChange={handleAvatarChange}
              />
            )}
          </div>
        </section>

        {/* Column 2: Create / Join Room */}
        <section className="space-y-4 lg:col-span-5">
          {/* Online Room Card */}
          <div className="rounded-3xl border border-amber-500/25 bg-slate-900/75 p-5 shadow-xl">
            <div className="mb-3 flex items-center gap-2.5 text-amber-300">
              <Users className="h-5 w-5" />
              <h2 className="text-lg font-extrabold text-white">
                ابدأ قعدة جديدة
              </h2>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={() => void handleCreateRoom('online')}
                className="group flex w-full items-center justify-between rounded-2xl border border-amber-400/50 bg-gradient-to-l from-amber-500 to-amber-600 px-4 py-3.5 text-right text-slate-950 shadow-lg transition hover:brightness-105 active:scale-[0.99]"
              >
                <div>
                  <div className="flex items-center gap-2 text-sm font-black sm:text-base">
                    <Wifi className="h-4 w-4" />
                    <span>افتح غرفة بكود (كل واحد من موبايله)</span>
                  </div>
                  <p className="mt-0.5 text-xs font-semibold text-slate-900/80">
                    كود من 4 حروف تبعته لصحابك ويدخلوا لايف
                  </p>
                </div>
                <ArrowLeft className="h-5 w-5 shrink-0 transition group-hover:-translate-x-1" />
              </button>

              <button
                type="button"
                onClick={() => void handleCreateRoom('single_phone')}
                className="group flex w-full items-center justify-between rounded-2xl border border-slate-700 bg-slate-950/90 px-4 py-3.5 text-right text-slate-100 transition hover:border-amber-400/50 hover:bg-slate-900 active:scale-[0.99]"
              >
                <div>
                  <div className="flex items-center gap-2 text-sm font-extrabold text-amber-300 sm:text-base">
                    <Smartphone className="h-4 w-4" />
                    <span>وضع موبايل واحد على الترابيزة</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    ضف أسامي وأفاتارات الصحاب كلهم على نفس الجهاز
                  </p>
                </div>
                <ArrowLeft className="h-5 w-5 shrink-0 text-slate-400 transition group-hover:-translate-x-1 group-hover:text-amber-300" />
              </button>
            </div>
          </div>

          {/* Join Existing Room Card */}
          <form
            onSubmit={handleJoinRoom}
            className="rounded-3xl border border-slate-800 bg-slate-900/65 p-5"
          >
            <div className="mb-3 flex items-center gap-2.5 text-slate-200">
              <DoorOpen className="h-5 w-5 text-amber-400" />
              <h2 className="text-base font-extrabold text-white">
                عندك كود غرفة؟ ادخل حالاً
              </h2>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                maxLength={4}
                value={joinCode}
                onChange={(e) => {
                  setJoinCode(normalizeRoomCode(e.target.value));
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="ABCD"
                dir="ltr"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-mono text-xl font-black tracking-[0.35em] text-amber-300 placeholder:tracking-normal placeholder:text-slate-600 focus:border-amber-400 focus:outline-none sm:w-40"
              />
              <button
                type="submit"
                className="flex-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-sm font-extrabold text-amber-200 transition hover:bg-amber-500/25"
              >
                دخول الغرفة
              </button>
            </div>
          </form>

          {/* How EBI works quick summary */}
          <div className="rounded-2xl border border-slate-800/80 bg-slate-950/60 p-4 text-xs leading-relaxed text-slate-400">
            <p className="mb-1 font-bold text-slate-200">يعني إيه EBI؟</p>
            <p>
              اختصار لـ{' '}
              <span className="font-semibold text-amber-300">
                Egyptian Bureau of Investigation
              </span>{' '}
              — جهاز تحقيقات خيالي للقعدة المصرية، بتستجوبوا فيه مشتبه فيهم بالذكاء
              الاصطناعي وتربطوا الأدلة عشان تكشفوا الحيلة.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
