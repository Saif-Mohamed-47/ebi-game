'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Eye,
  Gavel,
  Lock,
  RefreshCw,
  Smartphone,
  Users,
} from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { getVoteConfirmationState } from '@/lib/room-state';
import type { ClientCaseData } from '@/types/cases';
import type { RoomState } from '@/types/game';

interface VotingPanelProps {
  room: RoomState;
  caseData: ClientCaseData;
  localPlayerId: string;
  isHost: boolean;
  isSubmittingVote?: boolean;
  voteError?: string;
  isClosingVoting?: boolean;
  revealError?: string;
  votesAreServerConfirmed?: boolean;
  onCastVote: (payload: {
    playerId: string;
    playerName: string;
    suspectId: string;
    suspectName: string;
    reactionMs?: number;
  }) => Promise<boolean> | boolean | void;
  onCloseVotingAndReveal: () => void;
}

export const VotingPanel: React.FC<VotingPanelProps> = ({
  room,
  caseData,
  localPlayerId,
  isHost,
  isSubmittingVote = false,
  voteError = '',
  isClosingVoting = false,
  revealError = '',
  votesAreServerConfirmed = true,
  onCastVote,
  onCloseVotingAndReveal,
}) => {
  const isSinglePhone = room.settings.mode === 'single_phone';
  const blockedIds = useMemo(
    () => room.investigation?.blockedVoterIds ?? [],
    [room.investigation?.blockedVoterIds],
  );
  const votes = useMemo(
    () => room.voting?.votes ?? [],
    [room.voting?.votes],
  );

  const eligiblePlayers = useMemo(
    () => room.players.filter((p) => !blockedIds.includes(p.id)),
    [blockedIds, room.players],
  );

  const voteConfirmation = useMemo(
    () => getVoteConfirmationState(room),
    [room],
  );
  const allEligibleVoted = voteConfirmation.allVoted;
  const confirmedVotesCount = voteConfirmation.confirmedIds.length;
  const canCloseVoting = voteConfirmation.canClose;

  // Online mode local selection & last failed payload for retry
  const [selectedSuspectId, setSelectedSuspectId] = useState<string>('');
  const [lastPendingVote, setLastPendingVote] = useState<{
    playerId: string;
    playerName: string;
    suspectId: string;
    suspectName: string;
    reactionMs?: number;
  } | null>(null);

  // Single-phone secret pass-and-play ballot state
  const nextSinglePhoneVoter = useMemo(
    () => eligiblePlayers.find((p) => !votes.some((v) => v.playerId === p.id)) ?? null,
    [eligiblePlayers, votes],
  );
  const [unlockedVoterId, setUnlockedVoterId] = useState<string | null>(null);
  const [ballotOpenedAt, setBallotOpenedAt] = useState<number>(() => Date.now());

  const activeVoter = isSinglePhone
    ? nextSinglePhoneVoter
    : room.players.find((p) => p.id === localPlayerId);

  const isLocalBlocked =
    !isSinglePhone && Boolean(activeVoter && blockedIds.includes(activeVoter.id));
  const localExistingVote =
    !isSinglePhone && activeVoter
      ? votes.find((v) => v.playerId === activeVoter.id)
      : undefined;

  const isBallotOpenForSinglePhone =
    isSinglePhone &&
    Boolean(nextSinglePhoneVoter && unlockedVoterId === nextSinglePhoneVoter.id);

  const handleConfirmVote = async () => {
    if (!activeVoter || !selectedSuspectId || isSubmittingVote) return;
    const suspect = caseData.suspects.find((s) => s.id === selectedSuspectId);
    if (!suspect) return;

    const reactionMs = isSinglePhone
      ? Math.max(200, Date.now() - ballotOpenedAt)
      : undefined;

    const votePayload = {
      playerId: activeVoter.id,
      playerName: activeVoter.name,
      suspectId: suspect.id,
      suspectName: suspect.name,
      reactionMs,
    };
    setLastPendingVote(votePayload);

    const outcome = await onCastVote(votePayload);
    if (outcome !== false) {
      setSelectedSuspectId('');
      setUnlockedVoterId(null);
      setLastPendingVote(null);
    }
  };

  const handleRetryVote = async () => {
    if (isSubmittingVote) return;
    if (lastPendingVote) {
      const outcome = await onCastVote(lastPendingVote);
      if (outcome !== false) {
        setSelectedSuspectId('');
        setUnlockedVoterId(null);
        setLastPendingVote(null);
      }
    } else {
      await handleConfirmVote();
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="rounded-3xl border border-red-500/35 bg-gradient-to-br from-slate-900/95 via-[#180d16] to-slate-950 p-5 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/15 px-3 py-0.5 text-xs font-black text-red-200">
              <Gavel className="h-3.5 w-3.5" />
              <span>لحظة الاتهام النهائية</span>
            </div>
            <h1 className="mt-2 text-2xl font-black text-white">
              صوّتوا على الجاني الحقيقي!
            </h1>
            <p className="mt-1 text-xs text-slate-300">
              +10 نقاط للتصويت الصح، ومكافأة سرعة إضافية لأسرع 3 محققين صح!
            </p>
          </div>

          <div className="rounded-2xl border border-amber-500/30 bg-slate-950/85 px-4 py-2.5 text-center">
            <div className="font-mono text-xl font-black text-amber-300">
              {votes.length} / {eligiblePlayers.length}
            </div>
            <div className="text-[11px] text-slate-400">أصوات اتسجلت</div>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Ballot Area */}
        <section className="space-y-4 lg:col-span-8">
          {isSinglePhone ? (
            allEligibleVoted ? (
              <div className="rounded-3xl border border-emerald-500/35 bg-emerald-950/20 p-6 text-center">
                <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-400" />
                <h2 className="text-xl font-black text-white">
                  كل المحققين صوّتوا!
                </h2>
                <p className="mt-1 text-xs text-slate-300">
                  جاهزين نكشف الجاني والأدلة وتسلسل الجريمة على مراحل؟
                </p>
                <button
                  type="button"
                  disabled={isClosingVoting}
                  onClick={onCloseVotingAndReveal}
                  className="mt-5 inline-flex items-center gap-2 rounded-2xl bg-amber-500 px-6 py-3.5 text-sm font-black text-slate-950 shadow-lg hover:bg-amber-400 disabled:opacity-60"
                >
                  <Eye className="h-4 w-4" />
                  <span>
                    {isClosingVoting
                      ? 'جاري فتح ملف الحقيقة...'
                      : 'اكشف الحقيقة على مراحل!'}
                  </span>
                </button>
              </div>
            ) : !isBallotOpenForSinglePhone && nextSinglePhoneVoter ? (
              <div className="rounded-3xl border border-amber-500/35 bg-slate-900/85 p-6 text-center shadow-xl">
                <div className="mx-auto mb-3 inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-300">
                  <Smartphone className="h-3.5 w-3.5" />
                  <span>تصويت سري — مرّر الموبايل</span>
                </div>
                <div className="my-3 flex justify-center">
                  <PlayerAvatar
                    config={nextSinglePhoneVoter.avatar}
                    expression="nervous"
                    size={96}
                  />
                </div>
                <h2 className="text-xl font-black text-white">
                  دور {nextSinglePhoneVoter.name} في التصويت
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  خلي الباقي ما يبصوش في الشاشة واضغط لما تمسك الموبايل.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSuspectId('');
                    setBallotOpenedAt(Date.now());
                    setUnlockedVoterId(nextSinglePhoneVoter.id);
                  }}
                  className="mt-5 inline-flex items-center gap-2 rounded-2xl bg-amber-500 px-6 py-3 text-sm font-black text-slate-950 hover:bg-amber-400"
                >
                  <Lock className="h-4 w-4" />
                  <span>أنا {nextSinglePhoneVoter.name} — افتح ورقة التصويت</span>
                </button>
              </div>
            ) : (
              <BallotSuspectGrid
                voterName={nextSinglePhoneVoter?.name ?? ''}
                caseData={caseData}
                selectedSuspectId={selectedSuspectId}
                isSubmitting={isSubmittingVote}
                voteError={voteError}
                canRetry={Boolean(lastPendingVote)}
                onSelect={setSelectedSuspectId}
                onConfirm={() => void handleConfirmVote()}
                onRetry={() => void handleRetryVote()}
              />
            )
          ) : isLocalBlocked ? (
            <div className="rounded-3xl border border-red-500/40 bg-red-950/25 p-6 text-center">
              <Ban className="mx-auto mb-3 h-10 w-10 text-red-400" />
              <h2 className="text-lg font-black text-red-200">
                أنت محروم من التصويت الجولة دي!
              </h2>
              <p className="mt-1 text-xs text-slate-300">
                ده كان تمن التلميح الغالي اللي الغرفة وافقت عليه. استنى كشف
                الحقيقة مع زمايلك!
              </p>
            </div>
          ) : localExistingVote ? (
            <div className="rounded-3xl border border-emerald-500/35 bg-emerald-950/20 p-6 text-center">
              <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-400" />
              <h2 className="text-lg font-black text-white">
                تم تسجيل صوتك في السيرفر ضد: {localExistingVote.suspectName}
              </h2>
              <p className="mt-1 text-xs text-slate-300">
                {allEligibleVoted
                  ? 'كل اللاعبين خلصوا تصويت — جاهزين للكشف!'
                  : 'في انتظار باقي المحققين يسجلوا أصواتهم...'}
              </p>
            </div>
          ) : (
            <BallotSuspectGrid
              voterName={activeVoter?.name ?? ''}
              caseData={caseData}
              selectedSuspectId={selectedSuspectId}
              isSubmitting={isSubmittingVote}
              voteError={voteError}
              canRetry={Boolean(lastPendingVote)}
              onSelect={setSelectedSuspectId}
              onConfirm={() => void handleConfirmVote()}
              onRetry={() => void handleRetryVote()}
            />
          )}
        </section>

        {/* Voters Status Column */}
        <aside className="space-y-4 lg:col-span-4">
          <div className="rounded-3xl border border-slate-800 bg-slate-900/75 p-4">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-white">
              <Users className="h-4 w-4 text-amber-400" />
              <span>حالة المحققين</span>
            </h3>
            <div className="space-y-2">
              {room.players.map((p) => {
                const blocked = blockedIds.includes(p.id);
                const voted = votes.some((v) => v.playerId === p.id);
                const isPendingLocal =
                  !voted && isSubmittingVote && p.id === localPlayerId;
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/75 p-2.5"
                  >
                    <div className="flex items-center gap-2.5">
                      <PlayerAvatar
                        config={p.avatar}
                        expression={
                          blocked
                            ? 'shocked'
                            : voted
                              ? 'confident'
                              : 'nervous'
                        }
                        size={40}
                      />
                      <span className="text-xs font-bold text-white">
                        {p.name}
                      </span>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        blocked
                          ? 'bg-red-500/15 text-red-300'
                          : voted
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {blocked
                        ? 'محروم'
                        : voted
                          ? 'صوّت ✓'
                          : isPendingLocal
                            ? 'قيد التأكيد'
                            : 'بيفكر...'}
                    </span>
                  </div>
                );
              })}
            </div>

            {isHost && !allEligibleVoted && (
              <div className="mt-4 space-y-2">
                {canCloseVoting && (
                  <p className="text-center text-[11px] text-amber-300/90">
                    في انتظار باقي المحققين ({confirmedVotesCount}/{eligiblePlayers.length})
                  </p>
                )}
                <button
                  type="button"
                  disabled={isClosingVoting || !canCloseVoting}
                  onClick={onCloseVotingAndReveal}
                  className="w-full rounded-xl border border-amber-500/40 bg-amber-500/15 py-2.5 text-xs font-black text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {!canCloseVoting
                    ? votesAreServerConfirmed && !isSinglePhone
                      ? 'لسه مفيش صوت مسجل على السيرفر'
                      : 'لازم يتسجل صوت واحد على الأقل قبل الكشف'
                    : isClosingVoting
                      ? 'جاري فتح ملف الحقيقة...'
                      : 'قفل التصويت دلوقتي وكشف الحقيقة'}
                </button>
              </div>
            )}

            {isHost && allEligibleVoted && !isSinglePhone && (
              <button
                type="button"
                disabled={isClosingVoting}
                onClick={onCloseVotingAndReveal}
                className="ebi-btn-amber mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 py-3 text-sm font-black text-slate-950 disabled:opacity-60"
              >
                <Eye className="h-4 w-4" />
                <span>
                  {isClosingVoting
                    ? 'جاري فتح ملف الحقيقة...'
                    : 'اكشف الحقيقة على مراحل!'}
                </span>
              </button>
            )}

            {revealError && (
              <div className="mt-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200">
                {revealError}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};

interface BallotSuspectGridProps {
  voterName: string;
  caseData: ClientCaseData;
  selectedSuspectId: string;
  isSubmitting?: boolean;
  voteError?: string;
  canRetry?: boolean;
  onSelect: (id: string) => void;
  onConfirm: () => void;
  onRetry?: () => void;
}

const BallotSuspectGrid: React.FC<BallotSuspectGridProps> = ({
  voterName,
  caseData,
  selectedSuspectId,
  isSubmitting = false,
  voteError = '',
  canRetry = false,
  onSelect,
  onConfirm,
  onRetry,
}) => {
  return (
    <div className="ebi-card space-y-4 rounded-3xl border border-slate-700/80 p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-black text-amber-300">
          اختار مين الجاني يا {voterName}:
        </span>
        <span className="text-[11px] font-bold text-slate-400">
          اضغط على البطاقة لتوجيه الاتهام
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {caseData.suspects.map((s) => {
          const selected = selectedSuspectId === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => onSelect(s.id)}
              className={`relative flex items-center justify-between gap-3 rounded-2xl border-2 p-3 text-right transition ${
                selected
                  ? 'border-red-500 bg-red-500/15 shadow-[0_0_24px_rgba(239,68,68,0.22)]'
                  : 'border-slate-800 bg-slate-950/80 hover:border-amber-500/45'
              }`}
            >
              <div className="flex items-center gap-3">
                <PlayerAvatar
                  config={s.avatar}
                  expression={selected ? 'nervous' : 'neutral'}
                  size={54}
                />
                <div>
                  <div className="text-sm font-black text-white">{s.name}</div>
                  <div className="text-[11px] font-semibold text-amber-300">
                    {s.role}
                  </div>
                </div>
              </div>
              {selected && (
                <span className="ebi-stamp -rotate-6 rounded px-2 py-0.5 text-[10px] font-black text-red-400">
                  مُتّهَم!
                </span>
              )}
            </button>
          );
        })}
      </div>

      {voteError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/45 bg-red-950/55 px-4 py-3 text-xs font-bold text-red-100">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
            <span>{voteError}</span>
          </div>
          {canRetry && onRetry && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3 py-1.5 text-[11px] font-black text-white hover:bg-red-500 disabled:opacity-55"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isSubmitting ? 'animate-spin' : ''}`} />
              <span>إعادة المحاولة</span>
            </button>
          )}
        </div>
      )}

      <button
        type="button"
        disabled={!selectedSuspectId || isSubmitting}
        onClick={onConfirm}
        className="ebi-btn-red flex w-full items-center justify-center gap-2 rounded-2xl bg-red-600 py-3.5 text-sm font-black text-white disabled:opacity-45"
      >
        <Gavel className="h-4 w-4" />
        <span>
          {isSubmitting ? 'جاري تسجيل صوتك في السيرفر...' : 'تثبيت الاتهام النهائي'}
        </span>
      </button>
    </div>
  );
};
