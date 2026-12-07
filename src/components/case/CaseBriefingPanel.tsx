'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FileSearch,
  Lock,
  MapPin,
  Pin,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { deriveCaseStatusLabel } from '@/lib/cases/case-shape';
import { USER_MESSAGES } from '@/lib/errors/user-messages';
import type { CaseServerMeta, ClientCaseData } from '@/types/cases';
import type { Player, RoomMode } from '@/types/game';

const ENABLE_DEV_SPOILER =
  process.env.NODE_ENV === 'development' &&
  process.env.NEXT_PUBLIC_EBI_DEV_TOOLS === 'true';

interface CaseBriefingPanelProps {
  caseData: ClientCaseData;
  players: Player[];
  mode?: RoomMode;
  isHost: boolean;
  isRegenerating: boolean;
  hasActiveInterrogation?: boolean;
  issue?: { message: string; code?: string; requestId?: string } | null;
  /** Host-only measurement metadata from `/api/cases/generate`. */
  serverMeta?: CaseServerMeta | null;
  onRetry?: () => void;
  onUseFallback?: () => void;
  onStartInterrogation: () => void;
  onRegenerateNewSeed: () => void;
  onBackToLobby: () => void;
}

export const CaseBriefingPanel: React.FC<CaseBriefingPanelProps> = ({
  caseData,
  players,
  mode = 'online',
  isHost,
  isRegenerating,
  hasActiveInterrogation = false,
  issue = null,
  serverMeta = null,
  onRetry,
  onUseFallback,
  onStartInterrogation,
  onRegenerateNewSeed,
  onBackToLobby,
}) => {
  const [showSpoilerDebug, setShowSpoilerDebug] = useState(false);
  const [copiedSeed, setCopiedSeed] = useState(false);

  const round1Clues = caseData.clues.filter((c) => c.round === 1);
  const laterCluesCount = caseData.clues.length - round1Clues.length;

  const handleCopySeed = async () => {
    try {
      await navigator.clipboard.writeText(caseData.seed);
      setCopiedSeed(true);
      setTimeout(() => setCopiedSeed(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const modeBadge = deriveCaseStatusLabel(caseData.generationMeta);

  return (
    <div className="space-y-6">
      {/* Top-Secret Case Dossier Folder */}
      <section className="ebi-card relative overflow-hidden rounded-3xl border-2 border-amber-500/35 p-5 sm:p-7">
        <div className="ebi-lamp-cone pointer-events-none absolute inset-0" />

        <div className="relative z-10">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="ebi-stamp -rotate-2 rounded-md px-2.5 py-0.5 text-[11px] font-black text-red-400">
                {caseData.bannerText}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${modeBadge.color}`}
              >
                {modeBadge.kind === 'unverified_ai' ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                <span>{modeBadge.label}</span>
              </span>
              {isHost && modeBadge.kind === 'unverified_ai' && (
                <button
                  type="button"
                  disabled={isRegenerating}
                  onClick={onRegenerateNewSeed}
                  className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-[11px] font-black text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isRegenerating ? 'animate-spin' : ''}`}
                  />
                  <span>جرّب توليد تاني</span>
                </button>
              )}
              {caseData.generationMeta.cached && (
                <span className="inline-flex items-center gap-1 rounded-full border border-purple-400/30 bg-purple-500/15 px-2.5 py-1 text-[11px] font-bold text-purple-200">
                  <Database className="h-3 w-3" />
                  <span>من الكاش</span>
                </span>
              )}
              {isHost && serverMeta && (
                <span
                  dir="ltr"
                  data-testid="casegen-served-from"
                  title={`requestId: ${serverMeta.requestId} | total: ${(serverMeta.serverTimings.totalMs / 1000).toFixed(1)}s / target: ${((serverMeta.targetMs ?? 20_000) / 1000).toFixed(0)}s / budget: ${((serverMeta.budgetMs ?? serverMeta.deadlineMs) / 1000).toFixed(0)}s | cache: ${(serverMeta.serverTimings.cacheMs / 1000).toFixed(2)}s | lockWait: ${((serverMeta.serverTimings.lockWaitMs ?? 0) / 1000).toFixed(2)}s | post: ${((serverMeta.serverTimings.postMs ?? 0) / 1000).toFixed(2)}s | gen: ${(serverMeta.serverTimings.generationMs / 1000).toFixed(1)}s | verify: ${serverMeta.verifierRan === false ? 'skipped' : `${(serverMeta.serverTimings.verificationMs / 1000).toFixed(1)}s`} | queue: ${(serverMeta.serverTimings.queueMs / 1000).toFixed(1)}s${serverMeta.crossRoomGuard ? ` | crossRoomGuard: ${serverMeta.crossRoomGuard} (${serverMeta.crossRoomExcluded ?? 0})` : ''}${serverMeta.fallbackReason ? ` | reason: ${serverMeta.fallbackReason}` : ''}`}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-900/80 px-2.5 py-1 font-mono text-[10px] font-bold text-slate-300"
                >
                  {serverMeta.servedFrom} •{' '}
                  {(serverMeta.serverTimings.totalMs / 1000).toFixed(1)}s
                  {serverMeta.servedFrom === 'fallback' &&
                  serverMeta.fallbackReason
                    ? ` • ${serverMeta.fallbackReason}`
                    : ''}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopySeed}
                className="ebi-btn-dark inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-amber-300 hover:border-amber-400/50"
              >
                <span>كود القضية:</span>
                <span dir="ltr" className="font-mono">
                  {caseData.seed}
                </span>
                {copiedSeed ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>

              {isHost && (
                <>
                  <button
                    type="button"
                    disabled={isRegenerating}
                    onClick={onRegenerateNewSeed}
                    className="ebi-btn-dark inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isRegenerating ? 'animate-spin' : ''}`}
                    />
                    <span>قضية جديدة</span>
                  </button>
                  <button
                    type="button"
                    onClick={onBackToLobby}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-300 hover:border-slate-500"
                  >
                    إعدادات الغرفة
                  </button>
                </>
              )}
            </div>
          </div>

          {issue && (
            <div
              role="alert"
              className="mb-4 rounded-2xl border-2 border-red-500/50 bg-red-950/60 px-4 py-3 text-xs font-bold text-red-100 shadow-lg"
            >
              <p>{issue.message}</p>
              {issue.code && (
                <p className="mt-0.5 text-[10px] font-mono text-red-300/80">
                  code: {issue.code}
                </p>
              )}
              <div className="mt-2.5 flex flex-wrap gap-2">
                {isHost && (
                  <button
                    type="button"
                    disabled={isRegenerating}
                    onClick={onRetry ?? onRegenerateNewSeed}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-400/50 bg-red-500/25 px-3 py-1 text-[11px] font-black text-red-100 hover:bg-red-500/35 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${isRegenerating ? 'animate-spin' : ''}`}
                    />
                    <span>جرّب توليد تاني</span>
                  </button>
                )}
                {onUseFallback && (
                  <button
                    type="button"
                    onClick={onUseFallback}
                    className="rounded-xl border border-slate-600 bg-slate-900/80 px-3 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-800"
                  >
                    كمّل بالقضية الحالية
                  </button>
                )}
              </div>
            </div>
          )}

          {(() => {
            const capacityReason = caseData.generationMeta.caseGen?.capacityReason;
            const capacityMessage =
              capacityReason === 'room_budget_exhausted' ||
              capacityReason === 'client_window_exhausted'
                ? USER_MESSAGES[capacityReason]
                : undefined;
            const bannerBody =
              capacityMessage ??
              (modeBadge.kind === 'unverified_ai' && modeBadge.reasonAr
                ? modeBadge.reasonAr
                : caseData.generationMeta.fallbackReason);
            if (!bannerBody) return null;
            return (
              <div
                data-testid="capacity-notice"
                data-capacity-reason={capacityReason ?? ''}
                className="mb-4 flex items-start gap-2.5 rounded-2xl border-2 border-amber-500/50 bg-amber-950/50 px-4 py-3 text-xs font-bold text-amber-100 shadow-lg"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div className="space-y-1.5 flex-1">
                  <div className="text-amber-300">
                    {caseData.generationMeta.mode === 'fallback'
                      ? 'تم التحويل للوضع الاحتياطي (بدون الذكاء الاصطناعي)'
                      : 'تنبيه حول توليد القضية'}
                  </div>
                  <p className="font-semibold text-amber-100/90">
                    {bannerBody}
                  </p>
                  {isHost &&
                    (caseData.generationMeta.mode === 'fallback' ||
                      modeBadge.kind === 'unverified_ai') && (
                    <button
                      type="button"
                      disabled={isRegenerating}
                      onClick={onRegenerateNewSeed}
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
          })()}

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-amber-400">
              <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500/10 px-2.5 py-1">
                <MapPin className="h-3.5 w-3.5" />
                {caseData.settingLabel}
              </span>
              {caseData.victim && (
                <span className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-red-200">
                  الضحية / صاحب البلاغ: {caseData.victim}
                </span>
              )}
              <span className="rounded-lg bg-slate-900 px-2.5 py-1 text-slate-300">
                الصعوبة: {caseData.difficulty.levelLabel} ({caseData.suspectCount} مشتبه فيهم)
              </span>
            </div>

            <h1 className="text-2xl font-black leading-snug text-white sm:text-3xl">
              {caseData.title}
            </h1>

            <div className="rounded-2xl border border-amber-500/20 bg-slate-950/85 p-4 text-sm leading-relaxed text-slate-200 shadow-inner sm:text-base">
              {caseData.incidentSummary}
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Mugshot Suspects Lineup */}
        <section className="space-y-4 lg:col-span-7">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-lg font-black text-white">
              <Users className="h-5 w-5 text-amber-400" />
              <span>ملفات المشتبه فيهم ({caseData.suspects.length})</span>
            </h2>
            <span className="rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 text-[11px] font-bold text-red-200">
              واحد منهم الجاني!
            </span>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            {caseData.suspects.map((suspect, idx) => (
              <article
                key={suspect.id}
                className="ebi-card relative overflow-hidden rounded-2xl border border-slate-700/80 p-4 transition hover:-translate-y-0.5 hover:border-amber-400/50"
              >
                <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-2 text-[10px] font-bold text-slate-400">
                  <span>ملف مشتبه به #{String(idx + 1).padStart(2, '0')}</span>
                  <Pin className="h-3.5 w-3.5 text-red-400" />
                </div>

                <div className="mb-3 flex items-center gap-3">
                  <PlayerAvatar
                    config={suspect.avatar}
                    expression="neutral"
                    size={58}
                  />
                  <div>
                    <h3 className="text-base font-black text-white">
                      {suspect.name}
                    </h3>
                    <p className="text-xs font-bold text-amber-300">
                      {suspect.role}
                    </p>
                  </div>
                </div>

                <div className="space-y-2 text-xs leading-relaxed text-slate-300">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/85 p-2.5">
                    <span className="font-bold text-amber-200/80">حجة الغياب: </span>
                    <span>{suspect.alibi}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400">الدافع الظاهر: </span>
                    <span>{suspect.motive}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400">الأسلوب: </span>
                    <span className="text-slate-400">{suspect.personality}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Initial Clues + CTA to Interrogation */}
        <section className="space-y-5 lg:col-span-5">
          {/* CTA to Interrogation right at the top of sidebar on desktop for instant action */}
          <div className="ebi-card relative overflow-hidden rounded-3xl border-2 border-amber-400/50 p-5">
            <div className="ebi-lamp-cone pointer-events-none absolute inset-0" />
            <div className="relative z-10">
              <div className="mb-2 flex items-center gap-2 text-sm font-black text-amber-300">
                <Bot className="h-5 w-5" />
                <span>غرفة الاستجواب جاهزة!</span>
              </div>
              <p className="mb-4 text-xs leading-relaxed text-slate-200">
                المشتبه فيهم قدامكم على الكرسي تحت اللمبة. اسألوهم بالدور،
                امسكوا التناقضات، واكتشفوا مين بيكدب!
              </p>
              {isHost ? (
                <button
                  type="button"
                  onClick={onStartInterrogation}
                  className="ebi-btn-amber flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 py-3.5 text-sm font-black text-slate-950"
                >
                  <span>
                    {mode === 'duel'
                      ? 'ابدأ التحدي 1vs1'
                      : hasActiveInterrogation
                        ? 'العودة لغرفة الاستجواب'
                        : 'دخول غرفة الاستجواب ←'}
                  </span>
                </button>
              ) : (
                <div className="rounded-2xl border border-slate-800 bg-slate-950/80 py-3 text-center text-xs font-bold text-slate-300">
                  {mode === 'duel'
                    ? 'في انتظار المضيف يبدأ التحدي 1vs1...'
                    : 'في انتظار المضيف يفتح باب الاستجواب...'}
                </div>
              )}
            </div>
          </div>

          {/* Evidence Corkboard Round 1 */}
          <div className="ebi-card rounded-3xl border border-slate-800 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-black text-white">
                <FileSearch className="h-5 w-5 text-amber-400" />
                <span>أدلة البداية (جولة 1)</span>
              </h2>
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-300">
                {round1Clues.length} مفتوحة
              </span>
            </div>

            <div className="space-y-2.5">
              {round1Clues.map((clue, idx) => (
                <div
                  key={clue.id}
                  className="rounded-2xl border border-amber-500/20 bg-slate-950/85 p-3.5"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-amber-300">
                      {clue.title}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      دليل #{idx + 1}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {clue.description}
                  </p>
                </div>
              ))}
            </div>

            {laterCluesCount > 0 && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-950/50 px-3 py-2.5 text-xs text-slate-400">
                <Lock className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  فيه {laterCluesCount} كروت أدلة تانية هتتفتح تدريجياً وقت
                  الاستجواب والنقاش.
                </span>
              </div>
            )}
          </div>

          {/* Investigators Team */}
          <div className="ebi-card rounded-3xl border border-slate-800 p-4">
            <h3 className="mb-3 text-xs font-bold text-slate-400">
              فريق التحقيق ({players.length})
            </h3>
            <div className="flex flex-wrap gap-2">
              {players.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/85 px-2.5 py-1.5"
                >
                  <PlayerAvatar config={p.avatar} expression={p.expression} size={30} />
                  <span className="text-xs font-bold text-white">{p.name}</span>
                  {p.isHost && <Crown className="h-3 w-3 text-amber-400" />}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Spoiler-Protected Dev/Test Inspector (strictly dev-only behind env flag) */}
      {ENABLE_DEV_SPOILER && caseData.solution && (
        <section className="rounded-3xl border border-slate-800/80 bg-slate-950/75 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-xs font-black text-slate-300">
              <Sparkles className="h-4 w-4 text-amber-400" />
              <span>معاينة الحل والتحقق (للاختبار فقط — تحرق اللعبة)</span>
            </h3>
          </div>

          <button
            type="button"
            onClick={() => setShowSpoilerDebug((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-bold text-red-200 hover:bg-red-500/20"
          >
            {showSpoilerDebug ? (
              <>
                <EyeOff className="h-3.5 w-3.5" />
                <span>إخفاء الحل</span>
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" />
                <span>إظهار الحل للتجربة</span>
              </>
            )}
          </button>
        </div>

        {showSpoilerDebug && (
          <div className="mt-4 space-y-4 border-t border-slate-800 pt-4 text-xs leading-relaxed">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-red-500/30 bg-red-950/20 p-3.5">
                <div className="font-bold text-red-300">الجاني الحقيقي</div>
                <div className="mt-1 text-base font-black text-white">
                  {caseData.solution.culpritName} ({caseData.solution.culpritId})
                </div>
                <p className="mt-1.5 text-slate-300">
                  <span className="font-bold text-slate-200">الحيلة: </span>
                  {caseData.trickName} — {caseData.solution.trickExplanation}
                </p>
              </div>

              {caseData.generationMeta.verifiedByAi &&
                caseData.generationMeta.verifierConclusion && (
                  <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-3.5">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>نتيجة التحقق المنطقي</span>
                    </div>
                    <p className="mt-1 text-slate-200">
                      {caseData.generationMeta.verifierConclusion}
                    </p>
                    <p className="mt-1 text-slate-400">
                      عدد المحاولات: {caseData.generationMeta.attempts}
                    </p>
                  </div>
                )}
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5">
              <div className="mb-1 font-bold text-amber-300">إزاي الجريمة اتعملت</div>
              <p className="text-slate-200">{caseData.solution.howItWasDone}</p>
            </div>

            {caseData.historicalMeta?.trickOriginNote && (
              <div className="rounded-2xl border border-sky-500/30 bg-sky-950/20 p-3.5 text-sky-200">
                {caseData.historicalMeta.trickOriginNote}
              </div>
            )}

            {caseData.historicalMeta?.sources &&
              caseData.historicalMeta.sources.length > 0 && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-950/15 p-3.5">
                  <div className="mb-2 font-bold text-amber-300">
                    مصادر القضية التاريخية:
                  </div>
                  <ul className="space-y-1.5">
                    {caseData.historicalMeta.sources.map((src) => (
                      <li key={src.url}>
                        <a
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-amber-200 underline hover:text-amber-100"
                        >
                          <span>{src.title}</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        )}
        </section>
      )}
    </div>
  );
};
