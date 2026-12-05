'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Award,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSearch,
  ListOrdered,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldAlert,
  Sparkles,
  Trophy,
  XCircle,
} from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { formatContradictionText } from '@/lib/cases/case-shape';
import { getArabicPointsLabelOnly } from '@/lib/format-arabic';
import { computeGameScoreSummary } from '@/lib/scoring/scoring';
import { generateResultShareCardPng } from '@/lib/share/result-card-canvas';
import type { GeneratedCase } from '@/types/cases';
import type { RevealStep, RoomState } from '@/types/game';

interface StagedRevealPanelProps {
  room: RoomState;
  caseData: GeneratedCase;
  isHost: boolean;
  onChangeRevealStep: (step: RevealStep) => void;
  onPlayNewCase: () => void;
  onReplaySameSeed: () => void;
}

const REVEAL_STEPS: { step: RevealStep; label: string }[] = [
  { step: 1, label: '1. الجاني' },
  { step: 2, label: '2. الأدلة' },
  { step: 3, label: '3. التسلسل' },
  { step: 4, label: '4. الغلطات والترتيب' },
];

export const StagedRevealPanel: React.FC<StagedRevealPanelProps> = ({
  room,
  caseData,
  isHost,
  onChangeRevealStep,
  onPlayNewCase,
  onReplaySameSeed,
}) => {
  const step: RevealStep = room.revealStep ?? 1;
  const summary = useMemo(() => computeGameScoreSummary(room), [room]);
  const culprit = useMemo(
    () => caseData.suspects.find((s) => s.id === summary.culpritId),
    [caseData.suspects, summary.culpritId],
  );

  // Share card generation state
  const [shareImageUrl, setShareImageUrl] = useState<string | null>(null);
  const [shareBlob, setShareBlob] = useState<Blob | null>(null);
  const [isGeneratingCard, setIsGeneratingCard] = useState(false);
  const [shareStatusMsg, setShareStatusMsg] = useState('');

  const handleBuildShareImage = async () => {
    setIsGeneratingCard(true);
    setShareStatusMsg('');
    try {
      const result = await generateResultShareCardPng({
        caseData,
        summary,
        roomCode: room.code,
      });
      setShareImageUrl(result.dataUrl);
      setShareBlob(result.blob);
    } catch {
      setShareStatusMsg('تعذر إنشاء الصورة على المتصفح.');
    } finally {
      setIsGeneratingCard(false);
    }
  };

  useEffect(() => {
    if (step === 4 && !shareImageUrl && !isGeneratingCard) {
      void handleBuildShareImage();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const handleDownloadPng = () => {
    if (!shareImageUrl) return;
    const link = document.createElement('a');
    link.href = shareImageUrl;
    link.download = `EBI-${room.code}-${caseData.seed}.png`;
    link.click();
    setShareStatusMsg('تم تحميل صورة النتيجة بنجاح!');
  };

  const handleNativeShare = async () => {
    if (!shareBlob || !shareImageUrl) return;
    const file = new File([shareBlob], `EBI-${room.code}-${caseData.seed}.png`, {
      type: 'image/png',
    });

    const caption = `نتيجة قضية "${caseData.title}" في EBI (Seed: ${caseData.seed}) — الجاني طلع: ${summary.culpritName}!`;

    if (
      typeof navigator !== 'undefined' &&
      'canShare' in navigator &&
      navigator.canShare({ files: [file] })
    ) {
      try {
        await navigator.share({
          title: 'EBI — Egyptian Bureau of Investigation',
          text: caption,
          files: [file],
        });
        setShareStatusMsg('تمت المشاركة بنجاح!');
        return;
      } catch {
        // User cancelled or browser rejected
      }
    }

    handleDownloadPng();
    try {
      await navigator.clipboard.writeText(caption);
      setShareStatusMsg('تم تحميل الصورة ونسخ ملخص النتيجة للمشاركة!');
    } catch {
      setShareStatusMsg('تم تحميل الصورة للمشاركة!');
    }
  };

  const voteCountsBySuspect = useMemo(() => {
    const map = new Map<string, number>();
    for (const v of room.voting?.votes ?? []) {
      map.set(v.suspectId, (map.get(v.suspectId) ?? 0) + 1);
    }
    return map;
  }, [room.voting?.votes]);

  return (
    <div className="space-y-6">
      {/* Staged Stepper Bar */}
      <nav
        aria-label="مراحل كشف الحقيقة"
        className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-800 bg-slate-900/80 p-2 sm:grid-cols-4"
      >
        {REVEAL_STEPS.map((item) => {
          const active = step === item.step;
          return (
            <button
              key={item.step}
              type="button"
              disabled={!isHost && item.step > step}
              onClick={() => isHost && onChangeRevealStep(item.step)}
              className={`rounded-xl px-3 py-2 text-xs font-black transition ${
                active
                  ? 'bg-amber-500 text-slate-950 shadow'
                  : item.step < step
                    ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'bg-slate-950/60 text-slate-400'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* STEP 1: The Real Culprit */}
      {step === 1 && (
        <section className="ebi-card relative space-y-5 overflow-hidden rounded-3xl border-2 border-red-500/45 p-6 shadow-2xl">
          <div className="ebi-lamp-cone pointer-events-none absolute inset-0" />
          <div className="relative z-10 text-center">
            <span className="ebi-stamp inline-flex -rotate-1 items-center gap-1.5 rounded-md px-3 py-1 text-xs font-black text-red-400">
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>تم كشف الجاني الحقيقي!</span>
            </span>

            {culprit && (
              <div className="mt-5 flex flex-col items-center">
                <PlayerAvatar
                  config={culprit.avatar}
                  expression="shocked"
                  size={120}
                  className="drop-shadow-[0_12px_28px_rgba(239,68,68,0.4)]"
                />
                <h1 className="mt-3 text-3xl font-black text-white">
                  {culprit.name}
                </h1>
                <p className="text-sm font-bold text-amber-300">{culprit.role}</p>
                <div className="mt-3 rounded-2xl border border-amber-500/30 bg-slate-950/80 px-4 py-2 text-xs font-bold text-amber-200">
                  الحيلة الجنائية: {caseData.trickName}
                </div>
              </div>
            )}

            <div
              className={`mx-auto mt-5 max-w-xl rounded-2xl border px-4 py-3 text-sm font-black ${
                summary.teamWon
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-red-500/40 bg-red-500/15 text-red-200'
              }`}
            >
              {summary.teamWon
                ? `برافو يا مكتب EBI! ${summary.correctVotersCount} من ${summary.eligibleVotersCount} كشفوا الجاني!`
                : `الجاني خدع الأغلبية المرة دي! (${summary.correctVotersCount} من ${summary.eligibleVotersCount} بس صوّتوا صح)`}
            </div>
          </div>

          {/* Players reactions */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {summary.leaderboard.map((entry) => (
              <div
                key={entry.playerId}
                className={`flex flex-col items-center rounded-2xl border p-3 text-center ${
                  entry.votedCorrectly
                    ? 'border-emerald-500/40 bg-emerald-950/20'
                    : 'border-red-500/30 bg-red-950/15'
                }`}
              >
                <PlayerAvatar
                  config={entry.avatar}
                  expression={entry.finalExpression}
                  size={64}
                />
                <div className="mt-2 text-xs font-black text-white">
                  {entry.playerName}
                </div>
                <div className="mt-1 flex items-center gap-1 text-[11px] font-bold">
                  {entry.votedCorrectly ? (
                    <span className="inline-flex items-center gap-1 text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      صوّت صح
                    </span>
                  ) : entry.wasBlocked ? (
                    <span className="text-amber-300">محروم من التصويت</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-red-300">
                      <XCircle className="h-3.5 w-3.5" />
                      اختار {entry.votedSuspectName ?? 'محدش'}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Historical Source / Inspired Note */}
          {caseData.category === 'real_old' &&
            caseData.historicalMeta?.sources && (
              <div className="rounded-2xl border border-amber-500/35 bg-amber-950/20 p-4 text-xs">
                <div className="mb-1.5 font-black text-amber-300">
                  الحقيقة التاريخية والمصادر ({caseData.bannerText}):
                </div>
                <p className="mb-2 leading-relaxed text-slate-200">
                  {caseData.solution.howItWasDone}
                </p>
                <div className="flex flex-wrap gap-3">
                  {caseData.historicalMeta.sources.map((src) => (
                    <a
                      key={src.url}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-amber-200 underline hover:text-amber-100"
                    >
                      <span>{src.title}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ))}
                </div>
              </div>
            )}

          {caseData.category === 'inspired_by_real' &&
            caseData.historicalMeta?.trickOriginNote && (
              <div className="rounded-2xl border border-sky-500/35 bg-sky-950/20 p-4 text-xs text-sky-200">
                <span className="font-black">أصل الحيلة: </span>
                {caseData.historicalMeta.trickOriginNote}
              </div>
            )}

          {caseData.forensic?.truth && (
            <div className="rounded-2xl border border-emerald-500/35 bg-emerald-950/20 p-4 text-xs">
              <div className="mb-1.5 font-black text-emerald-300">
                الطب الشرعي: الحقيقة
              </div>
              <p className="text-slate-200">
                <span className="font-bold text-white">السبب الحقيقي: </span>
                {caseData.forensic.truth.trueCause} —{' '}
                <span className="font-bold text-white">وقت الوفاة: </span>
                {caseData.forensic.truth.trueTimeOfDeath}
              </p>
              <p className="mt-1 text-slate-300">{caseData.forensic.truth.fitNote}</p>
            </div>
          )}
        </section>
      )}

      {/* STEP 2: The Clues That Were Right in Front of Them */}
      {step === 2 && (
        <section className="space-y-4 rounded-3xl border border-amber-500/30 bg-slate-900/85 p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <FileSearch className="h-5 w-5 text-amber-400" />
            <h2 className="text-xl font-black text-white">
              الأدلة اللي كانت قدام عينيكم!
            </h2>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {caseData.clues.map((clue) => (
              <article
                key={clue.id}
                className={`rounded-2xl border p-4 text-xs ${
                  clue.isRedHerring
                    ? 'border-sky-500/35 bg-sky-950/20'
                    : 'border-emerald-500/35 bg-emerald-950/15'
                }`}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="font-black text-white">{clue.title}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      clue.isRedHerring
                        ? 'bg-sky-500/20 text-sky-200'
                        : 'bg-emerald-500/20 text-emerald-200'
                    }`}
                  >
                    {clue.isRedHerring ? 'دليل مضلل (فخ)' : 'دليل حاسم'}
                  </span>
                </div>
                <p className="mb-2 text-slate-300">{clue.description}</p>
                <div className="space-y-1 border-t border-slate-800 pt-2">
                  <p className="text-slate-400">
                    <span className="font-bold text-slate-300">التمويه في الأول: </span>
                    {clue.innocentExplanation}
                  </p>
                  <p className="text-amber-200">
                    <span className="font-bold text-amber-300">الحقيقة: </span>
                    {clue.culpritConnection}
                  </p>
                </div>
              </article>
            ))}
          </div>

          {caseData.contradictions.length > 0 && (
            <div className="rounded-2xl border border-red-500/30 bg-red-950/20 p-4 text-xs">
              <div className="mb-1.5 font-black text-red-300">
                التناقضات اللي فضحت الجاني:
              </div>
              <ul className="space-y-1 text-slate-200">
                {caseData.contradictions.map((c, idx) => (
                  <li key={typeof c === 'string' ? c : c.id || idx}>
                    • {typeof c === 'string' ? c : formatContradictionText(c)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* STEP 3: Crime Timeline & Trick Explanation */}
      {step === 3 && (
        <section className="space-y-4 rounded-3xl border border-amber-500/30 bg-slate-900/85 p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <ListOrdered className="h-5 w-5 text-amber-400" />
            <h2 className="text-xl font-black text-white">
              تسلسل الجريمة وإزاي اتنفذت
            </h2>
          </div>

          <div className="space-y-3">
            {caseData.solution.timeline.map((event, idx) => (
              <div
                key={event}
                className="flex items-start gap-3 rounded-2xl border border-slate-800 bg-slate-950/80 p-3.5 text-xs"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500 font-mono text-xs font-black text-slate-950">
                  {idx + 1}
                </span>
                <p className="leading-relaxed text-slate-100">{event}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-amber-500/25 bg-slate-950/80 p-4 text-xs">
              <div className="mb-1 font-black text-amber-300">ملخص التنفيذ</div>
              <p className="leading-relaxed text-slate-200">
                {caseData.solution.howItWasDone}
              </p>
            </div>
            <div className="rounded-2xl border border-purple-500/25 bg-slate-950/80 p-4 text-xs">
              <div className="mb-1 font-black text-purple-300">
                شرح الحيلة ({caseData.trickName})
              </div>
              <p className="leading-relaxed text-slate-200">
                {caseData.solution.trickExplanation}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* STEP 4: Where They Went Wrong, Leaderboard & Share Card */}
      {step === 4 && (
        <div className="space-y-6">
          {/* Where they went wrong */}
          <section className="rounded-3xl border border-red-500/30 bg-slate-900/85 p-5">
            <div className="mb-2 flex items-center gap-2 text-base font-black text-red-300">
              <AlertCircle className="h-5 w-5" />
              <span>فين الناس بتغلط في القضية دي؟</span>
            </div>
            <p className="text-xs leading-relaxed text-slate-200 sm:text-sm">
              {caseData.solution.commonMistakes ||
                'التركيز على المشتبه فيهم أصحاب الخيوط المضللة وتجاهل التناقضات الدقيقة في حجة الغياب.'}
            </p>

            {/* Vote Distribution */}
            <div className="mt-4 flex flex-wrap gap-2">
              {caseData.suspects.map((s) => {
                const count = voteCountsBySuspect.get(s.id) ?? 0;
                if (count === 0 && !s.isCulprit) return null;
                return (
                  <span
                    key={s.id}
                    className={`rounded-full border px-3 py-1 text-xs font-bold ${
                      s.isCulprit
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-700 bg-slate-950 text-slate-300'
                    }`}
                  >
                    {s.name}: {count} صوت {s.isCulprit ? '(الجاني ✓)' : ''}
                  </span>
                );
              })}
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Leaderboard */}
            <section className="space-y-3 rounded-3xl border border-amber-500/30 bg-slate-900/85 p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-lg font-black text-white">
                  <Trophy className="h-5 w-5 text-amber-400" />
                  <span>لوحة الترتيب والنقاط</span>
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {summary.roomHintPenalty > 0 && (
                    <span className="rounded-full bg-red-500/15 px-2.5 py-0.5 text-[11px] font-bold text-red-300">
                      خصم تلميحات الغرفة: -{summary.roomHintPenalty}
                    </span>
                  )}
                  <span className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-[10px] font-semibold text-slate-400">
                    الحد الأدنى 0
                  </span>
                </div>
              </div>

              <div className="space-y-2.5">
                {summary.leaderboard.map((entry) => {
                  const rawNet =
                    entry.basePoints + entry.speedBonus - entry.hintPenalty;
                  const wasClampedToZero = rawNet < 0;
                  return (
                    <div
                      key={entry.playerId}
                      className={`flex items-center justify-between gap-3 rounded-2xl border p-3 ${
                        entry.rank === 1
                          ? 'border-amber-400/60 bg-amber-500/10'
                          : 'border-slate-800 bg-slate-950/75'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-900 font-mono text-xs font-black text-amber-300">
                          #{entry.rank}
                        </span>
                        <PlayerAvatar
                          config={entry.avatar}
                          expression={entry.finalExpression}
                          size={46}
                        />
                        <div>
                          <div className="flex items-center gap-1.5 text-sm font-black text-white">
                            <span>{entry.playerName}</span>
                            {entry.rank === 1 && (
                              <Award className="h-4 w-4 text-amber-400" />
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {entry.wasBlocked
                              ? 'محروم من التصويت'
                              : entry.votedCorrectly
                                ? `صح (+${entry.basePoints})${entry.speedBonus > 0 ? ` + سرعة (+${entry.speedBonus})` : ''}`
                                : `غلط (0)`}
                            {entry.hintPenalty > 0
                              ? ` • خصم تلميح (-${entry.hintPenalty})`
                              : ''}
                            {wasClampedToZero ? ' • الحد الأدنى 0' : ''}
                          </div>
                        </div>
                      </div>

                      <div className="text-left">
                        <div className="font-mono text-xl font-black text-amber-300">
                          {entry.totalPoints}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {getArabicPointsLabelOnly(entry.totalPoints)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Share Result Image Card */}
            <section className="space-y-4 rounded-3xl border border-amber-500/30 bg-slate-900/85 p-5 lg:col-span-5">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-base font-black text-white">
                  <Share2 className="h-5 w-5 text-amber-400" />
                  <span>شارك النتيجة</span>
                </h2>
                <button
                  type="button"
                  disabled={isGeneratingCard}
                  onClick={() => void handleBuildShareImage()}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-bold text-slate-300 hover:border-amber-400/50"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isGeneratingCard ? 'animate-spin' : ''}`}
                  />
                  <span>تحديث الصورة</span>
                </button>
              </div>

              {shareImageUrl ? (
                <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={shareImageUrl}
                    alt="صورة نتيجة التحقيق في EBI"
                    className="w-full object-contain"
                  />
                </div>
              ) : (
                <div className="flex h-56 items-center justify-center rounded-2xl border border-dashed border-slate-700 bg-slate-950/60 text-xs text-slate-400">
                  {isGeneratingCard
                    ? 'جاري رسم صورة النتيجة بالأفاتار...'
                    : 'اضغط تحديث الصورة لتجهيز الكارت'}
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={!shareImageUrl}
                  onClick={() => void handleNativeShare()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-black text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  <Share2 className="h-4 w-4" />
                  <span>شارك النتيجة</span>
                </button>
                <button
                  type="button"
                  disabled={!shareImageUrl}
                  onClick={handleDownloadPng}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-xs font-bold text-slate-200 transition hover:border-amber-400/50 disabled:opacity-50"
                >
                  <Download className="h-4 w-4" />
                  <span>تحميل الصورة</span>
                </button>
              </div>

              {shareStatusMsg && (
                <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                  <Check className="h-3.5 w-3.5" />
                  <span>{shareStatusMsg}</span>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* Navigation & Replay Footer */}
      <footer className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="flex items-center gap-2">
          {isHost && step > 1 && (
            <button
              type="button"
              onClick={() =>
                onChangeRevealStep((step - 1) as RevealStep)
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-bold text-slate-200 hover:border-amber-400/50"
            >
              <ArrowRight className="h-3.5 w-3.5" />
              <span>المرحلة السابقة</span>
            </button>
          )}
          {isHost && step < 4 && (
            <button
              type="button"
              onClick={() =>
                onChangeRevealStep((step + 1) as RevealStep)
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-black text-slate-950 shadow hover:bg-amber-400"
            >
              <span>كشف المرحلة التالية</span>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          )}
          {!isHost && (
            <span className="text-xs text-slate-400">
              المضيف بيتحكم في التنقل بين مراحل الكشف...
            </span>
          )}
        </div>

        {isHost && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onReplaySameSeed}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-bold text-slate-200 hover:border-amber-400/50"
            >
              <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
              <span>إعادة نفس القضية ({caseData.seed})</span>
            </button>
            <button
              type="button"
              onClick={onPlayNewCase}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-black text-emerald-200 hover:bg-emerald-500/25"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>قضية جديدة</span>
            </button>
          </div>
        )}
      </footer>
    </div>
  );
};
