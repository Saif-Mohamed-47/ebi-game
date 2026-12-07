'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Compass,
  Gavel,
  MessageSquare,
  Plus,
  Send,
  Users,
} from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { CapacityNotice } from '@/components/case/CapacityNotice';
import { ClueBoardPanel } from '@/components/investigation/ClueBoardPanel';
import { HintRiskModal } from '@/components/investigation/HintRiskModal';
import { formatArabicPoints } from '@/lib/format-arabic';
import type { ClientCaseData, FallbackReasonCode } from '@/types/cases';
import type {
  HintRecord,
  InvestigationProgress,
  RoomState,
} from '@/types/game';

interface DiscussionRoomProps {
  room: RoomState;
  caseData: ClientCaseData;
  roomToken?: string | null;
  localPlayerId: string;
  isHost: boolean;
  simCapacity?: FallbackReasonCode | null;
  simCapacitySimulated?: boolean;
  investigation: InvestigationProgress;
  onUnlockNextClueRound: () => void;
  onHintConfirmed: (hint: HintRecord, serverRoom?: RoomState) => void;
  onSubmitTheory: (payload: {
    playerId: string;
    playerName: string;
    playerAvatar: RoomState['players'][number]['avatar'];
    suspectedId?: string;
    suspectedName?: string;
    theoryText: string;
  }) => void;
  onAdjustTime: (deltaSeconds: number) => void;
  onBackToInterrogation: () => void;
  onStartVoting: () => void;
}

export const DiscussionRoom: React.FC<DiscussionRoomProps> = ({
  room,
  caseData,
  roomToken,
  localPlayerId,
  isHost,
  simCapacity,
  simCapacitySimulated = false,
  investigation,
  onUnlockNextClueRound,
  onHintConfirmed,
  onSubmitTheory,
  onAdjustTime,
  onBackToInterrogation,
  onStartVoting,
}) => {
  const isSinglePhone = room.settings.mode === 'single_phone';
  const [activeAuthorId, setActiveAuthorId] = useState<string>(localPlayerId);

  const activeAuthor = useMemo(
    () =>
      room.players.find((p) => p.id === activeAuthorId) ??
      room.players.find((p) => p.id === localPlayerId) ??
      room.players[0],
    [activeAuthorId, localPlayerId, room.players],
  );

  const [suspectedId, setSuspectedId] = useState<string>('');
  const [theoryText, setTheoryText] = useState<string>('');
  const [showTranscript, setShowTranscript] = useState(false);

  // Reset draft only when switching active author in single_phone mode
  useEffect(() => {
    setSuspectedId('');
    setTheoryText('');
  }, [activeAuthor?.id]);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const startedAt = investigation.discussionStartedAt ?? nowMs;
  const endsAt = startedAt + investigation.discussionDurationSeconds * 1000;
  const secondsLeft = Math.max(0, Math.ceil((endsAt - nowMs) / 1000));
  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  const formattedClock = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  const guidedQuestions = useMemo(() => {
    const defaults = [
      'مين كان عنده فرصة حقيقية؟',
      'مين كان ليه دافع؟',
      'إيه اللي ما يتفسرش؟',
    ];
    const merged = [...caseData.discussionPrompts];
    for (const d of defaults) {
      if (!merged.includes(d)) merged.push(d);
    }
    return merged.slice(0, 4);
  }, [caseData.discussionPrompts]);

  const handleSaveTheory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAuthor) return;
    const clean = theoryText.trim();
    if (clean.length < 5) return;
    const suspect = caseData.suspects.find((s) => s.id === suspectedId);

    onSubmitTheory({
      playerId: activeAuthor.id,
      playerName: activeAuthor.name,
      playerAvatar: activeAuthor.avatar,
      suspectedId: suspect?.id,
      suspectedName: suspect?.name,
      theoryText: clean,
    });
    setTheoryText('');
    setSuspectedId('');
  };

  const messages = room.interrogation?.messages ?? [];

  return (
    <div className="space-y-6">
      <CapacityNotice
        reason={
          simCapacitySimulated
            ? simCapacity
            : caseData.generationMeta.caseGen?.capacityReason
        }
        simulated={simCapacitySimulated}
        fallbackText={caseData.generationMeta.fallbackReason}
      />
      {/* Discussion Timer & Status Header */}
      <section className="rounded-3xl border border-amber-500/30 bg-gradient-to-br from-slate-900/95 via-[#0f1628] to-slate-950 p-5 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-red-500/40 bg-red-500/15 px-3 py-0.5 text-[11px] font-black text-red-200">
                {caseData.bannerText}
              </span>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-3 py-0.5 text-[11px] font-bold text-amber-200">
                غرفة النقاش المفتوحة
              </span>
            </div>
            <h1 className="mt-2 text-xl font-black text-white sm:text-2xl">
              {caseData.title} — مين الجاني وليه؟
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Live Countdown Pill */}
            <div
              className={`flex items-center gap-2 rounded-2xl border px-4 py-2 font-mono text-lg font-black ${
                secondsLeft <= 15
                  ? 'animate-pulse border-red-500 bg-red-950/60 text-red-300'
                  : secondsLeft <= 45
                    ? 'border-amber-400 bg-amber-950/40 text-amber-300'
                    : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
              }`}
            >
              <Clock className="h-5 w-5" />
              <span dir="ltr">{formattedClock}</span>
            </div>

            {isHost && (
              <>
                <button
                  type="button"
                  onClick={() => onAdjustTime(30)}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-bold text-slate-200 hover:border-amber-400/50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>+30ث</span>
                </button>
                <button
                  type="button"
                  onClick={onBackToInterrogation}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-bold text-slate-200 hover:border-amber-400/50"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>رجوع للاستجواب</span>
                </button>
                <button
                  type="button"
                  onClick={onStartVoting}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-black text-white shadow transition hover:bg-red-500"
                >
                  <Gavel className="h-3.5 w-3.5" />
                  <span>بدء التصويت</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Active Room Penalties Summary */}
        {(investigation.roomPointsPenalty > 0 ||
          investigation.blockedVoterIds.length > 0 ||
          investigation.lostClueIds.length > 0) && (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-red-500/35 bg-red-950/30 px-4 py-2.5 text-xs text-red-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
            <span className="font-bold">تكاليف التلميحات النشطة:</span>
            {investigation.roomPointsPenalty > 0 && (
              <span className="rounded-full bg-red-950/80 px-2.5 py-0.5 font-bold">
                خصم {formatArabicPoints(investigation.roomPointsPenalty)} من نتيجة كل لاعب
              </span>
            )}
            {investigation.lostClueIds.length > 0 && (
              <span className="rounded-full bg-sky-950/80 px-2.5 py-0.5 font-bold text-sky-200">
                {investigation.lostClueIds.length} دليل ضاع
              </span>
            )}
            {investigation.blockedVoterIds.length > 0 && (
              <span className="rounded-full bg-amber-950/80 px-2.5 py-0.5 font-bold text-amber-200">
                محروم من التصويت جولة:{' '}
                {room.players
                  .filter((p) => investigation.blockedVoterIds.includes(p.id))
                  .map((p) => p.name)
                  .join('، ')}
              </span>
            )}
          </div>
        )}
      </section>

      {/* Guided Discussion Questions */}
      <section className="rounded-3xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <Compass className="h-5 w-5 text-amber-400" />
          <h2 className="text-base font-black text-white">
            أسئلة توجيهية للمناقشة
          </h2>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {guidedQuestions.map((q) => (
            <div
              key={q}
              className="rounded-2xl border border-amber-500/20 bg-slate-950/75 px-3.5 py-2.5 text-xs font-bold text-amber-200"
            >
              • {q}
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left/Right Column: Theories Board */}
        <section className="space-y-4 lg:col-span-6">
          <div className="rounded-3xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-black text-white">
                <Users className="h-5 w-5 text-amber-400" />
                <span>سجل نظريات المحققين ({investigation.theories.length})</span>
              </h2>

              <button
                type="button"
                onClick={() => setShowTranscript((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-bold text-slate-300 hover:border-amber-400/50"
              >
                <MessageSquare className="h-3.5 w-3.5 text-amber-400" />
                <span>{showTranscript ? 'إخفاء محضر الاستجواب' : `محضر الاستجواب (${messages.length})`}</span>
              </button>
            </div>

            {/* Single-phone player selector */}
            {isSinglePhone && room.players.length > 1 && (
              <div className="mb-3">
                <div className="mb-1.5 text-[11px] font-bold text-slate-400">
                  اختار المحقق اللي بيكتب نظريته دلوقتي:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {room.players.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setActiveAuthorId(p.id)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-bold transition ${
                        activeAuthor?.id === p.id
                          ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                          : 'border-slate-800 bg-slate-950 text-slate-300'
                      }`}
                    >
                      <PlayerAvatar config={p.avatar} expression="confident" size={22} />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Write/Defend Theory Form */}
            {activeAuthor && (
              <form
                onSubmit={handleSaveTheory}
                className="mb-5 space-y-3 rounded-2xl border border-amber-500/25 bg-slate-950/80 p-3.5"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                  <PlayerAvatar
                    config={activeAuthor.avatar}
                    expression={activeAuthor.expression}
                    size={28}
                  />
                  <span>اكتب نظريتك ودافع عنها يا {activeAuthor.name}:</span>
                </div>

                <select
                  value={suspectedId}
                  onChange={(e) => setSuspectedId(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-200 focus:border-amber-400 focus:outline-none"
                >
                  <option value="">لسه ما حددتش المشتبه فيه (اختياري)</option>
                  {caseData.suspects.map((s) => (
                    <option key={s.id} value={s.id}>
                      شاكك في: {s.name} ({s.role})
                    </option>
                  ))}
                </select>

                <textarea
                  rows={3}
                  maxLength={400}
                  value={theoryText}
                  onChange={(e) => setTheoryText(e.target.value)}
                  placeholder="اشرح ربطت الأدلة إزاي وليه الشخص ده هو الجاني..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs leading-relaxed text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />

                <button
                  type="submit"
                  disabled={theoryText.trim().length < 5}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 py-2.5 text-xs font-black text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>نشر نظريتي للغرفة</span>
                </button>
              </form>
            )}

            {/* Published Theories */}
            <div className="space-y-2.5">
              {investigation.theories.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-slate-800 bg-slate-950/50 p-4 text-center text-xs text-slate-500">
                  لسه محدش نشر نظريته — اكتب أول نظرية وابدأ النقاش!
                </p>
              ) : (
                investigation.theories.map((t) => (
                  <article
                    key={t.id || `${t.playerId}-${t.timestamp ?? t.updatedAt}`}
                    className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3.5"
                  >
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <PlayerAvatar
                          config={t.playerAvatar}
                          expression="confident"
                          size={32}
                        />
                        <span className="text-xs font-black text-white">
                          {t.playerName}
                        </span>
                      </div>
                      {t.suspectedName && (
                        <span className="rounded-full border border-red-500/35 bg-red-500/10 px-2.5 py-0.5 text-[10px] font-bold text-red-200">
                          يتهم: {t.suspectedName}
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-slate-200">
                      {t.theoryText}
                    </p>
                  </article>
                ))
              )}
            </div>

            {showTranscript && messages.length > 0 && (
              <div className="mt-4 max-h-60 space-y-2 overflow-y-auto rounded-2xl border border-slate-800 bg-slate-950 p-3 text-xs">
                <div className="font-bold text-amber-300">
                  ملخص أقوال المشتبه فيهم:
                </div>
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className="border-b border-slate-800/70 pb-2 last:border-0"
                  >
                    <div className="text-[11px] text-slate-400">
                      {m.playerName} ← {m.suspectName}:{' '}
                      <span className="text-slate-200">{m.question}</span>
                    </div>
                    <div className="mt-0.5 text-amber-100">{m.answer}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right/Left Column: Clues + Risk Hints */}
        <section className="space-y-5 lg:col-span-6">
          <ClueBoardPanel
            clues={caseData.clues}
            unlockedClueRound={investigation.unlockedClueRound}
            lostClueIds={investigation.lostClueIds}
            isHost={isHost}
            onUnlockNextRound={onUnlockNextClueRound}
          />

          <HintRiskModal
            roomCode={room.code}
            roomToken={roomToken}
            caseSeal={room.caseSeal}
            caseData={caseData}
            players={room.players}
            investigation={investigation}
            refusingSuspectIds={room.interrogation?.refusingSuspectIds ?? []}
            requestingPlayer={
              isSinglePhone
                ? (activeAuthor ?? room.players[0])
                : (room.players.find((p) => p.id === localPlayerId) ??
                  room.players[0])
            }
            canRequestHint={isHost || isSinglePhone}
            onHintConfirmed={onHintConfirmed}
          />
        </section>
      </div>

      {/* Phase 5 Voting CTA Footer */}
      {isHost ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/35 bg-red-950/20 px-5 py-4">
          <div className="text-xs text-slate-200">
            <span className="font-black text-red-300">خلصتوا نقاش؟ </span>
            <span>ابدأوا التصويت السري وحددوا مين الجاني الحقيقي!</span>
          </div>
          <button
            type="button"
            onClick={onStartVoting}
            className="inline-flex items-center gap-2 rounded-2xl bg-red-600 px-5 py-2.5 text-sm font-black text-white shadow-lg transition hover:bg-red-500"
          >
            <Gavel className="h-4 w-4" />
            <span>بدء التصويت النهائي</span>
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs text-slate-400">
          <Gavel className="h-4 w-4 text-red-400" />
          <span>في انتظار المضيف يفتح باب التصويت على الجاني...</span>
        </div>
      )}
    </div>
  );
};
