'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Compass,
  FileSearch,
  Gavel,
  MessageSquare,
  RefreshCw,
  Send,
  SkipForward,
  Smartphone,
  Users,
} from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { ClueBoardPanel } from '@/components/investigation/ClueBoardPanel';
import { HintRiskModal } from '@/components/investigation/HintRiskModal';
import { QUICK_INTERROGATION_QUESTIONS } from '@/lib/interrogation/interrogation-prompts';
import {
  createInitialInvestigationProgress,
  getCurrentTurnPlayer,
} from '@/lib/room-state';
import type { GeneratedCase } from '@/types/cases';
import type {
  AvatarExpression,
  HintRecord,
  InterrogationMessage,
  InterrogationReplyMode,
  RoomState,
} from '@/types/game';

interface InterrogationRoomProps {
  room: RoomState;
  caseData: GeneratedCase;
  localPlayerId: string;
  isHost: boolean;
  onRecordExchange: (exchange: {
    playerId: string;
    playerName: string;
    playerAvatar: RoomState['players'][number]['avatar'];
    suspectId: string;
    suspectName: string;
    question: string;
    answer: string;
    suspectExpression: AvatarExpression;
    mode: InterrogationReplyMode;
  }) => void;
  onSkipTurn: () => void;
  onViewBriefing: () => void;
  onUnlockNextClueRound: () => void;
  onHintConfirmed: (hint: HintRecord) => void;
  onEnterDiscussion: () => void;
  onStartVoting: () => void;
}

export const InterrogationRoom: React.FC<InterrogationRoomProps> = ({
  room,
  caseData,
  localPlayerId,
  isHost,
  onRecordExchange,
  onSkipTurn,
  onViewBriefing,
  onUnlockNextClueRound,
  onHintConfirmed,
  onEnterDiscussion,
  onStartVoting,
}) => {
  const interrogation = room.interrogation;
  const investigation =
    room.investigation ??
    createInitialInvestigationProgress(room.settings.discussionMinutes);
  const messages = useMemo(
    () => interrogation?.messages ?? [],
    [interrogation?.messages],
  );
  const suspectExpressions = interrogation?.suspectExpressions ?? {};
  const refusingSuspectIds = interrogation?.refusingSuspectIds ?? [];

  const [selectedSuspectId, setSelectedSuspectId] = useState<string>(
    caseData.suspects[0]?.id ?? '',
  );
  const [questionText, setQuestionText] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [askError, setAskError] = useState('');
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [showReferenceDrawer, setShowReferenceDrawer] = useState(false);

  const logBottomRef = useRef<HTMLDivElement | null>(null);

  const currentTurnPlayer = getCurrentTurnPlayer(room);
  const isSinglePhone = room.settings.mode === 'single_phone';
  const isMyTurn =
    isSinglePhone ||
    (Boolean(currentTurnPlayer) && currentTurnPlayer?.id === localPlayerId);

  const selectedSuspect = useMemo(
    () =>
      caseData.suspects.find((s) => s.id === selectedSuspectId) ??
      caseData.suspects[0],
    [caseData.suspects, selectedSuspectId],
  );

  const historyForSelectedSuspect = useMemo(
    () => messages.filter((m) => m.suspectId === selectedSuspect?.id),
    [messages, selectedSuspect?.id],
  );

  const displayedMessages: InterrogationMessage[] = useMemo(
    () => (showAllLogs ? messages : historyForSelectedSuspect),
    [historyForSelectedSuspect, messages, showAllLogs],
  );

  const round1Clues = useMemo(
    () => caseData.clues.filter((c) => c.round === 1),
    [caseData.clues],
  );

  const handleSubmitQuestion = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedSuspect || !currentTurnPlayer || !isMyTurn || isAsking) return;

    const clean = questionText.trim();
    if (clean.length < 3) {
      setAskError('اكتب سؤال واضح للمشتبه فيه (3 حروف على الأقل).');
      return;
    }

    setIsAsking(true);
    setAskError('');

    try {
      const res = await fetch('/api/interrogate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caseData,
          suspectId: selectedSuspect.id,
          playerName: currentTurnPlayer.name,
          question: clean,
          historyForSuspect: historyForSelectedSuspect,
          refusingSuspectIds,
        }),
      });

      const payload = (await res.json()) as {
        ok?: boolean;
        error?: string;
        result?: {
          answer: string;
          expression: AvatarExpression;
          mode: InterrogationReplyMode;
          refused: boolean;
        };
      };

      if (!res.ok || !payload.ok || !payload.result) {
        throw new Error(payload.error || 'تعذر الحصول على رد المشتبه فيه.');
      }

      onRecordExchange({
        playerId: currentTurnPlayer.id,
        playerName: currentTurnPlayer.name,
        playerAvatar: currentTurnPlayer.avatar,
        suspectId: selectedSuspect.id,
        suspectName: selectedSuspect.name,
        question: clean,
        answer: payload.result.answer,
        suspectExpression: payload.result.expression,
        mode: payload.result.mode,
      });

      setQuestionText('');
      setTimeout(() => {
        logBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      setAskError(
        err instanceof Error ? err.message : 'حصل خطأ أثناء إرسال السؤال.',
      );
    } finally {
      setIsAsking(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Turn & Case Header */}
      <section className="rounded-3xl border border-amber-500/30 bg-gradient-to-br from-slate-900/95 via-[#0e1525] to-slate-950 p-4 shadow-2xl sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-red-500/40 bg-red-500/15 px-3 py-0.5 text-[11px] font-black text-red-200">
              {caseData.bannerText}
            </span>
            <span className="text-xs font-bold text-amber-300">
              {caseData.title}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowReferenceDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-amber-400/50"
            >
              <FileSearch className="h-3.5 w-3.5 text-amber-400" />
              <span>ملخص وأدلة البداية</span>
              {showReferenceDrawer ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {isHost && (
              <>
                <button
                  type="button"
                  onClick={onEnterDiscussion}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-black text-slate-950 transition hover:bg-amber-400"
                >
                  <Compass className="h-3.5 w-3.5" />
                  <span>غرفة النقاش</span>
                </button>
                <button
                  type="button"
                  onClick={onStartVoting}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-black text-white transition hover:bg-red-500"
                >
                  <Gavel className="h-3.5 w-3.5" />
                  <span>التصويت</span>
                </button>
                <button
                  type="button"
                  onClick={onViewBriefing}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-300 hover:border-slate-500"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>ملف القضية</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Reference Drawer */}
        {showReferenceDrawer && (
          <div className="mb-4 space-y-3 rounded-2xl border border-slate-800 bg-slate-950/85 p-3.5 text-xs">
            <p className="leading-relaxed text-slate-200">
              <span className="font-bold text-amber-300">ملخص الواقعة: </span>
              {caseData.incidentSummary}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {round1Clues.map((c) => (
                <div
                  key={c.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-2.5"
                >
                  <div className="font-bold text-amber-300">{c.title}</div>
                  <div className="mt-0.5 text-slate-300">{c.description}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Active Turn Banner */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/25 bg-slate-950/80 px-4 py-3">
          {currentTurnPlayer && (
            <div className="flex items-center gap-3">
              <PlayerAvatar
                config={currentTurnPlayer.avatar}
                expression={currentTurnPlayer.expression}
                size={46}
              />
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-amber-300">
                  <span>
                    الجولة {interrogation?.roundNumber ?? 1} • سؤال #
                    {(interrogation?.turnIndex ?? 0) + 1}
                  </span>
                  {isSinglePhone && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200">
                      <Smartphone className="h-3 w-3" />
                      مرّر الموبايل
                    </span>
                  )}
                </div>
                <div className="text-sm font-black text-white">
                  {isSinglePhone
                    ? `دور المحقق: ${currentTurnPlayer.name} — اسأل سؤال واحد`
                    : isMyTurn
                      ? `دورك تسأل دلوقتي يا ${currentTurnPlayer.name}!`
                      : `في انتظار سؤال المحقق: ${currentTurnPlayer.name}`}
                </div>
              </div>
            </div>
          )}

          {isHost && room.players.length > 1 && (
            <button
              type="button"
              onClick={onSkipTurn}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-bold text-slate-300 hover:border-amber-400/40 hover:text-amber-200"
            >
              <SkipForward className="h-3.5 w-3.5" />
              <span>تخطي الدور</span>
            </button>
          )}
        </div>
      </section>

      {/* Main Split: Suspects Strip + Interrogation Chat */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Suspects Selector */}
        <aside className="space-y-3 lg:col-span-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-black text-white">
              <Users className="h-4 w-4 text-amber-400" />
              <span>اختار مشتبه فيه للاستجواب</span>
            </h2>
            <span className="text-[11px] text-slate-400">
              {messages.length} سؤال إجمالي
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
            {caseData.suspects.map((suspect) => {
              const selected = suspect.id === selectedSuspect?.id;
              const askedCount = messages.filter(
                (m) => m.suspectId === suspect.id,
              ).length;
              const liveExpr = suspectExpressions[suspect.id] ?? 'neutral';
              const isRefusing = refusingSuspectIds.includes(suspect.id);

              return (
                <button
                  key={suspect.id}
                  type="button"
                  onClick={() => setSelectedSuspectId(suspect.id)}
                  className={`flex items-center justify-between gap-3 rounded-2xl border p-3 text-right transition ${
                    selected
                      ? 'border-amber-400 bg-amber-500/12 shadow-lg'
                      : 'border-slate-800 bg-slate-900/75 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <PlayerAvatar
                      config={suspect.avatar}
                      expression={liveExpr}
                      size={48}
                    />
                    <div>
                      <div className="text-sm font-black text-white">
                        {suspect.name}
                      </div>
                      <div className="text-[11px] text-amber-300/90">
                        {suspect.role}
                      </div>
                      {isRefusing && (
                        <div className="mt-0.5 text-[10px] font-bold text-red-300">
                          رافض يتكلم الدور ده
                        </div>
                      )}
                    </div>
                  </div>

                  <span className="shrink-0 rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 font-mono text-[11px] font-bold text-slate-300">
                    {askedCount}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Active Suspect Interrogation Box */}
        <section className="flex flex-col rounded-3xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5 lg:col-span-8">
          {selectedSuspect && (
            <>
              {/* Suspect Header */}
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                <div className="flex items-center gap-3.5">
                  <PlayerAvatar
                    config={selectedSuspect.avatar}
                    expression={
                      suspectExpressions[selectedSuspect.id] ?? 'neutral'
                    }
                    size={64}
                  />
                  <div>
                    <h3 className="text-lg font-black text-white">
                      {selectedSuspect.name}
                    </h3>
                    <p className="text-xs font-semibold text-amber-300">
                      {selectedSuspect.role}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      <span className="font-bold text-slate-300">حجة الغياب: </span>
                      {selectedSuspect.alibi}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setShowAllLogs(false)}
                    className={`rounded-lg px-2.5 py-1 font-bold transition ${
                      !showAllLogs
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    محضر {selectedSuspect.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAllLogs(true)}
                    className={`rounded-lg px-2.5 py-1 font-bold transition ${
                      showAllLogs
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    كل السجل ({messages.length})
                  </button>
                </div>
              </div>

              {/* Transcript Feed */}
              <div className="mb-4 max-h-[380px] min-h-[220px] flex-1 space-y-3 overflow-y-auto pl-1">
                {displayedMessages.length === 0 ? (
                  <div className="flex h-full min-h-[200px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center">
                    <MessageSquare className="mb-2 h-7 w-7 text-amber-400/70" />
                    <p className="text-sm font-bold text-slate-300">
                      لسه مفيش أسئلة اتسألت لـ {selectedSuspect.name}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      اختار سؤال سريع من تحت أو اكتب سؤالك بنفسك لكشف أي تناقض.
                    </p>
                  </div>
                ) : (
                  displayedMessages.map((msg) => {
                    const suspectObj = caseData.suspects.find(
                      (s) => s.id === msg.suspectId,
                    );
                    return (
                      <div
                        key={msg.id}
                        className="space-y-2 rounded-2xl border border-slate-800/90 bg-slate-950/65 p-3.5"
                      >
                        {/* Player Question */}
                        <div className="flex items-start gap-2.5">
                          <PlayerAvatar
                            config={msg.playerAvatar}
                            expression="confident"
                            size={34}
                          />
                          <div className="flex-1">
                            <div className="flex items-center gap-2 text-[11px] text-slate-400">
                              <span className="font-bold text-amber-300">
                                {msg.playerName}
                              </span>
                              <span>• دور #{msg.turnNumber}</span>
                              {showAllLogs && (
                                <span className="text-slate-500">
                                  (إلى {msg.suspectName})
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-sm font-semibold text-white">
                              {msg.question}
                            </p>
                          </div>
                        </div>

                        {/* Suspect Answer */}
                        <div className="mr-6 flex items-start gap-2.5 rounded-2xl border border-slate-800 bg-slate-900/90 p-3">
                          {suspectObj && (
                            <PlayerAvatar
                              config={suspectObj.avatar}
                              expression={msg.suspectExpression}
                              size={36}
                            />
                          )}
                          <div className="flex-1">
                            <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-extrabold text-amber-200">
                                {msg.suspectName}
                              </span>
                              <span className="rounded bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-400">
                                {msg.mode === 'offline_scripted'
                                  ? 'رد تفاعلي محلي'
                                  : 'AI شخصية'}
                              </span>
                            </div>
                            <p className="text-sm leading-relaxed text-slate-200">
                              {msg.answer}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={logBottomRef} />
              </div>

              {/* Quick Question Chips */}
              <div className="mb-3">
                <div className="mb-1.5 text-[11px] font-bold text-slate-400">
                  أسئلة سريعة:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_INTERROGATION_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={!isMyTurn || isAsking}
                      onClick={() => setQuestionText(q)}
                      className="rounded-xl border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-45"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              {askError && (
                <div
                  role="alert"
                  className="mb-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200"
                >
                  {askError}
                </div>
              )}

              {/* Question Input Form */}
              <form
                onSubmit={(e) => void handleSubmitQuestion(e)}
                className="flex flex-col gap-2.5 sm:flex-row"
              >
                <input
                  type="text"
                  maxLength={280}
                  disabled={!isMyTurn || isAsking}
                  value={questionText}
                  onChange={(e) => setQuestionText(e.target.value)}
                  placeholder={
                    isMyTurn
                      ? `اسأل ${selectedSuspect.name} سؤال واحد في دورك...`
                      : `استنى دور ${currentTurnPlayer?.name ?? 'المحقق'}...`
                  }
                  className="flex-1 rounded-2xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={!isMyTurn || isAsking}
                  className="inline-flex items-center justify-center gap-2 rounded-2xl bg-amber-500 px-5 py-3 text-sm font-black text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  {isAsking ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>بيرد...</span>
                    </>
                  ) : (
                    <>
                      <Send className="h-4 w-4" />
                      <span>وجّه السؤال</span>
                    </>
                  )}
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      {/* Phase 4: Gradual Clues & 3-Tier Story Hints */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <ClueBoardPanel
            clues={caseData.clues}
            unlockedClueRound={investigation.unlockedClueRound}
            lostClueIds={investigation.lostClueIds}
            isHost={isHost}
            onUnlockNextRound={onUnlockNextClueRound}
          />
        </div>
        <div className="lg:col-span-6">
          <HintRiskModal
            caseData={caseData}
            players={room.players}
            investigation={investigation}
            refusingSuspectIds={refusingSuspectIds}
            requestingPlayer={
              currentTurnPlayer ??
              room.players.find((p) => p.id === localPlayerId) ??
              room.players[0]
            }
            canRequestHint={isHost || isSinglePhone}
            onHintConfirmed={onHintConfirmed}
          />
        </div>
      </div>
    </div>
  );
};
