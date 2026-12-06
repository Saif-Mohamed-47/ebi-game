'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Dices,
  DoorOpen,
  Lock,
  Palette,
  Search,
  Smartphone,
  Sparkles,
  Swords,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { EbiLogo } from '@/components/EbiLogo';
import { AvatarBuilder } from '@/components/avatar/AvatarBuilder';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import {
  DEFAULT_AVATAR_CONFIG,
  loadLocalPlayerProfile,
  randomizeAvatar,
  saveLocalPlayerProfile,
} from '@/lib/avatar';
import { saveRoomSnapshotLocal } from '@/lib/realtime/room-transport';
import {
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from '@/lib/room-code';
import { createInitialRoomState } from '@/lib/room-state';
import { saveRoomTokenLocal } from '@/lib/security/client-session';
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
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);

  useEffect(() => {
    const loaded = loadLocalPlayerProfile();
    setProfile(loaded);
    const joinParam = new URLSearchParams(window.location.search).get('join');
    if (joinParam) {
      const normalized = normalizeRoomCode(joinParam);
      if (normalized) setJoinCode(normalized);
    }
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
      setErrorMsg('اكتب اسمك الأول (حرفين على الأقل) عشان تبدأ التحقيق!');
      return null;
    }
    const saved = { ...profile, name: clean };
    setProfile(saved);
    saveLocalPlayerProfile(saved);
    return clean;
  };

  const handleCreateRoom = async (mode: 'online' | 'single_phone' | 'duel') => {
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

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create', code, room: initialRoom }),
        });
        if (res.ok) {
          const data = (await res.json()) as { roomToken?: string };
          if (data.roomToken) {
            saveRoomTokenLocal(code, profile.id, data.roomToken);
          }
          break;
        }
        if (res.status < 500) break;
      } catch {
        // Retry briefly on transient cold-start network errors
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 300));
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
      setErrorMsg('كود الغرفة لازم يكون 6 حروف إنجليزية بالظبط (مثال: KMPWRT).');
      return;
    }
    router.push(`/room/${normalized}?mode=online&join=1`);
  };

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-6 sm:px-6 sm:py-9">
      {/* Header */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <EbiLogo />
        <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/35 bg-amber-500/10 px-3.5 py-1.5 text-xs font-black text-amber-200 shadow-lg">
          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
          <span>الجاني شخصية ذكاء اصطناعي مش لاعب!</span>
        </div>
      </header>

      {/* Atmospheric Spotlight Hero */}
      <section className="ebi-card relative mb-6 overflow-hidden rounded-3xl border border-amber-500/30 p-6 sm:p-8">
        <div className="ebi-lamp-cone pointer-events-none absolute inset-0" />
        <div className="relative z-10 flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <div className="max-w-2xl space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="ebi-stamp inline-block -rotate-2 rounded-md px-2.5 py-0.5 text-[11px] font-black text-red-400">
                سري للغاية • ملف EBI
              </span>
              <span className="text-xs font-bold text-amber-300">
                قعدة صحاب × تحقيق جنائي
              </span>
            </div>

            <h1 className="text-3xl font-black leading-tight text-white sm:text-4xl">
              اقعدوا مع بعض... و{' '}
              <span className="text-amber-400">استجوبوا المشتبه فيهم!</span>
            </h1>

            <p className="text-sm leading-relaxed text-slate-300 sm:text-base">
              انتم المحققين في قضية واحدة، والمشتبه فيهم شخصيات ذكاء اصطناعي
              قاعدة قدامكم تحت اللمبة. اسألوهم، اقفشوا الكدب والتناقضات، واكشفوا
              الجاني قبل ما يهرب!
            </p>
          </div>

          {/* 3-Step Game Loop Badges */}
          <div className="grid shrink-0 grid-cols-3 gap-2 md:w-64 md:grid-cols-1">
            <div className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/85 px-3 py-2 text-xs font-bold text-slate-200">
              <Search className="h-4 w-4 shrink-0 text-amber-400" />
              <span>1. اسألوا المشتبهين</span>
            </div>
            <div className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/85 px-3 py-2 text-xs font-bold text-slate-200">
              <Users className="h-4 w-4 shrink-0 text-sky-400" />
              <span>2. اربطوا الأدلة سوا</span>
            </div>
            <div className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/85 px-3 py-2 text-xs font-bold text-slate-200">
              <Sparkles className="h-4 w-4 shrink-0 text-red-400" />
              <span>3. اتّهموا الجاني</span>
            </div>
          </div>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="mb-5 rounded-2xl border border-red-500/50 bg-red-950/70 px-4 py-3 text-sm font-black text-red-200 shadow-lg"
        >
          {errorMsg}
        </div>
      )}

      {/* Main Play Hub: Detective Pass + Party Mode Actions */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Detective ID Card (Compact, Game-Like) */}
        <section className="ebi-card relative overflow-hidden rounded-3xl border border-slate-700/80 p-5 sm:p-6 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <span className="text-[11px] font-black tracking-wider text-amber-400">
                بطاقة محقق EBI
              </span>
              <h2 className="text-lg font-black text-white">بطاقة المحقق بتاعتك</h2>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold text-emerald-300">
              <Lock className="h-3 w-3" />
              <span>محفوظ محلياً</span>
            </span>
          </div>

          <div className="mb-5 flex flex-col items-center rounded-2xl border border-slate-800/90 bg-slate-950/80 p-5 text-center">
            <div className="relative mb-3">
              <PlayerAvatar
                config={profile.avatar}
                expression="confident"
                size={104}
                className="drop-shadow-[0_12px_24px_rgba(0,0,0,0.65)]"
              />
              <button
                type="button"
                onClick={() => handleAvatarChange(randomizeAvatar())}
                title="تغيير عشوائي سريع"
                className="ebi-btn-dark absolute -bottom-2 -left-2 flex h-8 w-8 items-center justify-center rounded-full border border-amber-400/50 bg-slate-900 text-amber-300 hover:bg-amber-500/20"
              >
                <Dices className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAvatarModalOpen(true)}
              className="ebi-btn-dark mt-2 inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-slate-900 px-4 py-2 text-xs font-black text-amber-300 hover:border-amber-400"
            >
              <Palette className="h-3.5 w-3.5" />
              <span>تعديل شكلك والأفاتار</span>
            </button>
          </div>

          <div>
            <label
              htmlFor="detective-name"
              className="mb-1.5 block text-xs font-black text-slate-300"
            >
              اسمك على الترابيزة
            </label>
            <input
              id="detective-name"
              type="text"
              maxLength={24}
              value={profile.name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="اكتب اسمك (مثال: المحقق كريم)..."
              className="w-full rounded-2xl border-2 border-slate-700 bg-slate-950 px-4 py-3 text-sm font-bold text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>
        </section>

        {/* Party Launchpad */}
        <section className="flex flex-col justify-between gap-4 lg:col-span-7">
          <div className="ebi-card rounded-3xl border border-amber-500/30 p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-xl font-black text-white">ابدأ قعدة جديدة</h2>
              <span className="rounded-full bg-amber-500/15 px-3 py-0.5 text-xs font-bold text-amber-300">
                3 لـ 12 مشتبه فيه
              </span>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void handleCreateRoom('online')}
                className="ebi-btn-amber group flex flex-col justify-between rounded-2xl border border-amber-300/60 bg-gradient-to-br from-amber-400 to-amber-500 p-4 text-right text-slate-950"
              >
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-950/15">
                    <Wifi className="h-5 w-5" />
                  </div>
                  <ArrowLeft className="h-5 w-5 transition group-hover:-translate-x-1" />
                </div>
                <div>
                  <div className="text-base font-black">افتح غرفة بكود</div>
                  <p className="mt-1 text-xs font-bold text-slate-900/80">
                    كل واحد من موبايله بكود من 6 حروف
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => void handleCreateRoom('single_phone')}
                className="ebi-btn-dark group flex flex-col justify-between rounded-2xl border-2 border-slate-700 bg-slate-900/95 p-4 text-right text-white hover:border-amber-400/60"
              >
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300">
                    <Smartphone className="h-5 w-5" />
                  </div>
                  <ArrowLeft className="h-5 w-5 text-slate-400 transition group-hover:-translate-x-1 group-hover:text-amber-300" />
                </div>
                <div>
                  <div className="text-base font-black text-amber-300">
                    موبايل واحد على الترابيزة
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    مرّروا نفس الموبايل بينكم في القعدة
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => void handleCreateRoom('duel')}
                className="ebi-btn-dark group flex flex-col justify-between rounded-2xl border-2 border-red-500/40 bg-slate-900/95 p-4 text-right text-white hover:border-red-400"
              >
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-500/15 text-red-300">
                    <Swords className="h-5 w-5" />
                  </div>
                  <ArrowLeft className="h-5 w-5 text-slate-400 transition group-hover:-translate-x-1 group-hover:text-red-300" />
                </div>
                <div>
                  <div className="text-base font-black text-red-300">
                    تحدي 1vs1
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    نفس القضية للاعبين — اللي يحلها أسرع يكسب!
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Join By Code Ticket */}
          <form
            onSubmit={handleJoinRoom}
            className="ebi-card rounded-3xl border border-slate-800 p-5 sm:p-6"
          >
            <div className="mb-3 flex items-center gap-2">
              <DoorOpen className="h-5 w-5 text-amber-400" />
              <h2 className="text-base font-black text-white">
                صحابك فتحوا غرفة؟ ادخل بالكود
              </h2>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                maxLength={6}
                value={joinCode}
                onChange={(e) => {
                  setJoinCode(normalizeRoomCode(e.target.value));
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="KMPWRT"
                dir="ltr"
                className="w-full rounded-2xl border-2 border-dashed border-amber-500/45 bg-slate-950 px-4 py-3 text-center font-mono text-xl font-black tracking-[0.28em] text-amber-300 placeholder:tracking-normal placeholder:text-slate-600 focus:border-amber-400 focus:outline-none sm:w-52"
              />
              <button
                type="submit"
                className="ebi-btn-red flex-1 rounded-2xl border border-red-400/40 bg-red-600 px-5 py-3.5 text-sm font-black text-white"
              >
                ادخل الغرفة دلوقتي
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Avatar Customization Modal */}
      {avatarModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="تعديل الأفاتار"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-amber-500/40 bg-[#0b101b] p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-lg font-black text-amber-300">
                ظبّط شكل المحقق بتاعك
              </h3>
              <button
                type="button"
                onClick={() => setAvatarModalOpen(false)}
                className="rounded-xl border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-amber-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <AvatarBuilder
              value={profile.avatar}
              onChange={handleAvatarChange}
            />

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setAvatarModalOpen(false)}
                className="ebi-btn-amber rounded-2xl bg-amber-500 px-6 py-2.5 text-sm font-black text-slate-950"
              >
                حفظ الشكل ✓
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
