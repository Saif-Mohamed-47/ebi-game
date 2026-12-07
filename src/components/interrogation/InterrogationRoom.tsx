'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Compass,
  FileSearch,
  Gavel,
  Lightbulb,
  MessageSquare,
  RefreshCw,
  Send,
  SkipForward,
  Smartphone,
  Users,
  Video,
} from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { CapacityNotice } from '@/components/case/CapacityNotice';
import { DEFAULT_AVATAR_CONFIG, sanitizeAvatarConfig } from '@/lib/avatar';
import type {
  CaseGenSummary,
  CaseServerMeta,
  FallbackReasonCode,
} from '@/types/cases';
import { ClueBoardPanel } from '@/components/investigation/ClueBoardPanel';
import { ForensicPanel } from '@/components/investigation/ForensicPanel';
import { HintRiskModal } from '@/components/investigation/HintRiskModal';
import { describeExtendAction } from '@/lib/interrogation/extend-copy';
import { getHolderPresence } from '@/lib/room-presence';
import { QUICK_INTERROGATION_QUESTIONS } from '@/lib/interrogation/interrogation-prompts';
import {
  createInitialInvestigationProgress,
  getCurrentTurnPlayer,
  getInterrogationBudgetStatus,
  getPlayerFacingProgress,
  getRawTurnSlotPlayer,
  isPlayerAbsent,
  type AutoSkipAnnouncement,
} from '@/lib/room-state';
import type { ClientCaseData } from '@/types/cases';
import type {
  AvatarExpression,
  HintRecord,
  InterrogationMessage,
  InterrogationReplyMode,
  RoomState,
} from '@/types/game';

const INTERROGATION_FETCH_TIMEOUT_MS = 25_000;

interface InterrogationRoomProps {
  room: RoomState;
  caseData: ClientCaseData;
  roomToken?: string | null;
  localPlayerId: string;
  isHost: boolean;
  caseGenMeta?: CaseServerMeta | null;
  simCapacity?: FallbackReasonCode | null;
  simCapacitySimulated?: boolean;
  offlinePlayerIds?: string[];
  estimatedServerNow?: number;
  isHydrating?: boolean;
  autoSkipNotice?: AutoSkipAnnouncement | null;
  onSyncServerRoom?: (serverRoom: RoomState) => void;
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
    expectedTurnIndex?: number;
    contradictionId?: string;
  }) => void | Promise<void>;
  onSkipTurn: () => void | Promise<void>;
  onExtendInterrogation?: () => void | Promise<void>;
  onRequestForensic?: (testId: string) => Promise<void>;
  onViewBriefing: () => void;
  onUnlockNextClueRound: () => void;
  onHintConfirmed: (hint: HintRecord, serverRoom?: RoomState) => void;
  onEnterDiscussion: () => void;
  onStartVoting: () => void;
}

function getReplySourceBadge(mode?: InterrogationReplyMode): {
  label: string;
  className: string;
} {
  if (mode === 'ai') {
    return {
      label: 'رد ذكي',
      className: 'border border-emerald-500/35 bg-emerald-950/90 text-emerald-300',
    };
  }
  return {
    label: 'رد احتياطي (الوضع المبسط)',
    className: 'border border-amber-500/35 bg-amber-950/90 text-amber-300',
  };
}

const SERVED_FROM_LABELS: Record<CaseServerMeta['servedFrom'], string> = {
  generated: 'مولدة بالذكاء',
  unverified_ai: 'ذكية (غير محققة)',
  cache: 'من الذاكرة',
  warm_pool: 'جاهزة مسبقاً',
  fallback: 'احتياطية',
};

function CaseGenTelemetryBadge({
  roomCode,
  caseId,
  isHost,
  caseGenMeta,
  caseSummary,
}: {
  roomCode: string;
  caseId: string;
  isHost: boolean;
  caseGenMeta?: CaseServerMeta | null;
  caseSummary?: CaseGenSummary | null;
}) {
  const [storedMeta, setStoredMeta] = useState<CaseServerMeta | null>(null);
  const [isDebug, setIsDebug] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      setIsDebug(params.get('debug') === '1');
      if (!caseGenMeta && !caseSummary) {
        const raw = window.sessionStorage.getItem(
          `ebi_casegen_meta_${roomCode}_${caseId}`,
        );
        if (raw) {
          setStoredMeta(JSON.parse(raw) as CaseServerMeta);
        }
      }
    } catch {
      // Ignore storage or URL parse errors
    }
  }, [roomCode, caseId, caseGenMeta, caseSummary]);

  const effectiveMeta = caseGenMeta ?? storedMeta;
  const effectiveServedFrom = effectiveMeta?.servedFrom ?? caseSummary?.servedFrom;
  if (!effectiveServedFrom) {
    return null;
  }

  const label = SERVED_FROM_LABELS[effectiveServedFrom] ?? effectiveServedFrom;
  const vSource =
    caseSummary?.verificationSource ??
    effectiveMeta?.verificationSource ??
    'not_due';
  const recheckTrigger =
    caseSummary?.recheckTrigger ?? effectiveMeta?.recheckTrigger;
  const verifyMs =
    caseSummary?.verifyMs ?? effectiveMeta?.serverTimings.verificationMs ?? 0;
  const guard =
    effectiveMeta?.crossRoomGuard ?? caseSummary?.crossRoomGuard ?? 'ok';
  const excluded =
    effectiveMeta?.crossRoomExcluded ?? caseSummary?.crossRoomExcluded ?? 0;
  const samplingDue =
    effectiveMeta?.samplingDue ?? caseSummary?.samplingDue ?? false;
  const caseSeq = effectiveMeta?.caseSeq ?? caseSummary?.caseSeq ?? 1;
  const capacityReason =
    effectiveMeta?.capacityReason ?? caseSummary?.capacityReason;

  const debugExtra =
    (isHost || isDebug) && effectiveMeta
      ? ` | gen=${effectiveMeta.serverTimings.generationMs}ms • queue=${effectiveMeta.serverTimings.queueMs}ms`
      : '';
  const tooltip = `${effectiveServedFrom} | ${vSource} | verify=${verifyMs}ms | crossRoomGuard=${guard}(${excluded}) | samplingDue=${samplingDue} | caseSeq=${caseSeq} | cap=${capacityReason ?? '-'} | pending=${vSource === 'pending' ? 1 : 0}${debugExtra}`;

  return (
    <span
      data-testid="casegen-served-from"
      data-recheck-trigger={recheckTrigger}
      title={tooltip}
      className="rounded-full border border-slate-700 bg-slate-900/90 px-2.5 py-1 text-[10px] font-bold text-slate-300"
    >
      {label}
    </span>
  );
}

const EXPRESSION_LABELS: Record<
  AvatarExpression,
  { text: string; color: string }
> = {
  neutral: {
    text: 'هادي ومسيطر',
    color: 'border-slate-600 bg-slate-900/90 text-slate-200',
  },
  confident: {
    text: 'واثق من كلامه',
    color: 'border-emerald-500/40 bg-emerald-950/60 text-emerald-200',
  },
  nervous: {
    text: 'بدأ يتوتر!',
    color: 'border-amber-400/60 bg-amber-950/70 text-amber-200',
  },
  shocked: {
    text: 'مصدوم ومتلخبط!',
    color: 'border-red-500/60 bg-red-950/70 text-red-200',
  },
};

export function resolveExtendButtonState(params: {
  isHost: boolean;
  canAskMore: boolean;
  hasHandler: boolean;
  budget?: number;
  used?: number;
  remaining?: number;
  playerCount?: number;
}): { visible: boolean; disabled: boolean; reason: string | null } {
  if (!params.isHost || !params.hasHandler) {
    return { visible: false, disabled: true, reason: null };
  }
  if (params.canAskMore) {
    const copy = describeExtendAction({
      budget: params.budget ?? 9,
      used: params.used ?? 0,
      remaining: params.remaining ?? 1,
      playerCount: params.playerCount ?? 1,
    });
    return {
      visible: true,
      disabled: true,
      reason: copy.reason,
    };
  }
  return { visible: true, disabled: false, reason: null };
}

export const InterrogationRoom: React.FC<InterrogationRoomProps> = ({
  room,
  caseData,
  roomToken,
  localPlayerId,
  isHost,
  caseGenMeta,
  simCapacity,
  simCapacitySimulated = false,
  offlinePlayerIds = [],
  estimatedServerNow,
  isHydrating = false,
  autoSkipNotice = null,
  onSyncServerRoom,
  onRecordExchange,
  onSkipTurn,
  onExtendInterrogation,
  onRequestForensic,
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
  const [dockTab, setDockTab] = useState<'clues' | 'hints' | 'forensic' | 'summary'>('clues');
  const [dismissedSkipKey, setDismissedSkipKey] = useState<string | null>(null);
  const [isExtending, setIsExtending] = useState(false);
  const [extendNotice, setExtendNotice] = useState<string | null>(null);
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  const logBottomRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef<boolean>(false);

  const nowForTurns = estimatedServerNow ?? Date.now();
  const currentTurnPlayer = getCurrentTurnPlayer(room, nowForTurns);
  const rawTurnSlotPlayer = getRawTurnSlotPlayer(room);
  const displayedTurnPlayer =
    room.settings.mode === 'single_phone'
      ? currentTurnPlayer
      : (rawTurnSlotPlayer ?? currentTurnPlayer);
  const showPersistentAutoSkipToast = Boolean(
    autoSkipNotice?.persistent &&
      autoSkipNotice.key !== dismissedSkipKey &&
      displayedTurnPlayer?.id !== localPlayerId,
  );

  const budgetStatus = getInterrogationBudgetStatus(room);
  const extendCopy = describeExtendAction({
    budget: budgetStatus.budget,
    used: budgetStatus.used,
    remaining: budgetStatus.remaining,
    playerCount: room.players.length,
  });
  const prevBudgetRef = useRef<number>(budgetStatus.budget);
  useEffect(() => {
    if (budgetStatus.budget > prevBudgetRef.current) {
      const prevCopy = describeExtendAction({
        budget: prevBudgetRef.current,
        used: budgetStatus.used,
        remaining: budgetStatus.remaining,
        playerCount: room.players.length,
      });
      setExtendNotice(prevCopy.notice);
    }
    prevBudgetRef.current = budgetStatus.budget;
  }, [budgetStatus.budget, budgetStatus.remaining, budgetStatus.used, room.players.length]);

  const extendButtonState = resolveExtendButtonState({
    isHost,
    canAskMore: budgetStatus.canAskMore,
    hasHandler: Boolean(onExtendInterrogation),
    budget: budgetStatus.budget,
    used: budgetStatus.used,
    remaining: budgetStatus.remaining,
    playerCount: room.players.length,
  });

  const handleTriggerExtend = async () => {
    if (!onExtendInterrogation || extendButtonState.disabled || isExtending) return;
    const noticeText = extendCopy.notice;
    setIsExtending(true);
    try {
      await onExtendInterrogation();
      setExtendNotice(noticeText);
    } finally {
      setIsExtending(false);
    }
  };

  const handleManualResync = async () => {
    if (!onSyncServerRoom || isSyncingNow) return;
    setIsSyncingNow(true);
    try {
      const qs = new URLSearchParams({ code: room.code });
      const res = await fetch(`/api/rooms?${qs.toString()}`, {
        cache: 'no-store',
        headers: roomToken ? { 'x-ebi-room-token': roomToken } : undefined,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        room?: RoomState;
      } | null;
      if (res.ok && json?.ok && json.room) {
        onSyncServerRoom(json.room);
      }
    } catch {
      // Ignore transient network errors on manual resync
    } finally {
      setIsSyncingNow(false);
    }
  };
  const foundContradictionMessages = useMemo(
    () => messages.filter((m) => Boolean(m.contradictionId)),
    [messages],
  );
  const isSinglePhone = room.settings.mode === 'single_phone';
  const isMyTurn =
    isSinglePhone ||
    (Boolean(displayedTurnPlayer) && displayedTurnPlayer?.id === localPlayerId);
  const holderPresence = useMemo(
    () =>
      rawTurnSlotPlayer
        ? getHolderPresence(room, rawTurnSlotPlayer.id, nowForTurns)
        : { state: 'unknown' as const, ageMs: null, absentAfterMs: 15_000 },
    [room, rawTurnSlotPlayer, nowForTurns],
  );
  const isTurnHolderPresentBlock = Boolean(
    !isHydrating &&
      !isSinglePhone &&
      rawTurnSlotPlayer &&
      rawTurnSlotPlayer.id !== localPlayerId &&
      holderPresence.state === 'present',
  );
  const isTurnHolderAbsent = Boolean(
    !isHydrating &&
      !isSinglePhone &&
      rawTurnSlotPlayer &&
      isPlayerAbsent(room, rawTurnSlotPlayer.id, nowForTurns),
  );
  const isCurrentTurnPlayerOfflineUi = Boolean(
    !isHydrating &&
      !isSinglePhone &&
      displayedTurnPlayer &&
      (offlinePlayerIds.includes(displayedTurnPlayer.id) ||
        isPlayerAbsent(room, displayedTurnPlayer.id, nowForTurns)),
  );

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

  const handleSubmitQuestion = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (
      submittingRef.current ||
      !selectedSuspect ||
      !displayedTurnPlayer ||
      !isMyTurn ||
      isAsking
    ) {
      return;
    }

    const clean = questionText.trim();
    if (clean.length < 3) {
      setAskError('اكتب سؤال واضح للمشتبه فيه (3 حروف على الأقل).');
      return;
    }

    const expectedTurnIndex = interrogation?.turnIndex ?? 0;
    submittingRef.current = true;
    setIsAsking(true);
    setAskError('');

    const ac = new AbortController();
    const timeoutId = setTimeout(
      () => ac.abort(),
      INTERROGATION_FETCH_TIMEOUT_MS,
    );

    try {
      let res: Response;
      try {
        res = await fetch('/api/interrogate', {
          method: 'POST',
          signal: ac.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(roomToken ? { 'x-ebi-room-token': roomToken } : {}),
          },
          body: JSON.stringify({
            roomCode: room.code,
            roomToken,
            caseId: caseData.id,
            caseSeal: room.caseSeal,
            suspectId: selectedSuspect.id,
            playerName: displayedTurnPlayer.name,
            question: clean,
            expectedTurnIndex,
            unlockedClueRound: investigation.unlockedClueRound,
            ...(isSinglePhone
              ? {
                  statementLedger: messages.slice(-12).map((m) => ({
                    suspectId: m.suspectId,
                    turnNumber: m.turnNumber,
                    question: m.question,
                    answer: m.answer,
                  })),
                  foundContradictionIds:
                    interrogation?.foundContradictionIds ?? [],
                }
              : {}),
            historyForSuspect: historyForSelectedSuspect,
            refusingSuspectIds,
            forceOffline: caseData.generationMeta.mode === 'fallback',
          }),
        });
      } finally {
        clearTimeout(timeoutId);
      }

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        messageAr?: string;
        room?: RoomState;
        authorizedTurnIndex?: number;
        result?: {
          answer: string;
          expression: AvatarExpression;
          mode: InterrogationReplyMode;
          refused: boolean;
          slipped?: boolean;
          contradictionId?: string;
        };
      } | null;

      if (res.status === 409 || payload?.error === 'turn_changed') {
        if (payload?.room) {
          onSyncServerRoom?.(payload.room);
        }
        setAskError('الدور اتغير، سؤالك لسه محفوظ');
        return;
      }

      if (!res.ok || !payload?.ok || !payload.result) {
        if (res.status === 403) {
          throw new Error(
            payload?.error ||
              'مش دورك تبعت السؤال دلوقتي — سؤالك لسه محفوظ لحد ما دورك ييجي.',
          );
        }
        if (res.status === 404) {
          throw new Error(
            payload?.error ||
              'الغرفة مش موجودة أو انتهت صلاحيتها — حدّث الصفحة وجرّب تاني.',
          );
        }
        if (res.status === 429) {
          throw new Error(
            payload?.error ||
              'بعتّوا أسئلة كتير بسرعة — استنّى ثواني وسؤالك لسه محفوظ.',
          );
        }
        throw new Error(
          payload?.error ||
            'تعذر وصول رد المشتبه فيه دلوقتي — سؤالك لسه محفوظ، جرّب تاني.',
        );
      }

      await onRecordExchange({
        playerId: displayedTurnPlayer.id,
        playerName: displayedTurnPlayer.name,
        playerAvatar: sanitizeAvatarConfig(displayedTurnPlayer.avatar),
        suspectId: selectedSuspect.id,
        suspectName: selectedSuspect.name,
        question: clean,
        answer: payload.result.answer,
        suspectExpression: payload.result.expression,
        mode: payload.result.mode,
        expectedTurnIndex: payload.authorizedTurnIndex ?? expectedTurnIndex,
        ...(payload.result.contradictionId
          ? { contradictionId: payload.result.contradictionId }
          : {}),
      });

      setQuestionText('');
      setTimeout(() => {
        logBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setAskError(
          'السيرفر اتأخر أكتر من 25 ثانية — سؤالك لسه محفوظ، جرّب تبعته تاني.',
        );
      } else {
        setAskError(
          err instanceof Error && err.message
            ? err.message
            : 'الاتصال بالسيرفر اتقطع لحظة — سؤالك لسه محفوظ، جرّب تاني.',
        );
      }
    } finally {
      clearTimeout(timeoutId);
      submittingRef.current = false;
      setIsAsking(false);
    }
  };

  const disabledReasonAr = !budgetStatus.canAskMore
    ? 'ميزانية الأسئلة خلصت — انزلوا للنقاش أو اطلبوا تمديد من المضيف.'
    : !selectedSuspect
      ? 'اختار مشتبه فيه من القائمة عشان تسأله.'
      : !displayedTurnPlayer
        ? 'مفيش محقق متاح في الغرفة حالياً.'
        : !isMyTurn
          ? `الدور دلوقتي على ${displayedTurnPlayer.name} — استنّى دورك.`
          : '';

  const activeExpression: AvatarExpression =
    (selectedSuspect && suspectExpressions[selectedSuspect.id]) || 'neutral';
  const moodInfo = EXPRESSION_LABELS[activeExpression];

  return (
    <div className="space-y-5">
      {showPersistentAutoSkipToast && autoSkipNotice && (
        <div
          role="status"
          className="rounded-2xl border border-amber-400/45 bg-amber-950/50 px-4 py-2.5 text-xs font-bold text-amber-100 flex items-center justify-between gap-3"
        >
          <span>{autoSkipNotice.text}</span>
          <button
            type="button"
            onClick={() => setDismissedSkipKey(autoSkipNotice.key)}
            className="text-amber-300 hover:text-amber-100 underline shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}
      {caseData.generationMeta.mode === 'fallback' && (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-950/30 px-4 py-2.5 text-xs font-bold text-amber-200">
          الوضع المبسط (بدون ذكاء اصطناعي): الردود هنا مبرمجة حسب نوع سؤالك (المكان، الدافع، الشك، أو الأدلة).
        </div>
      )}
      <CapacityNotice
        reason={
          simCapacitySimulated
            ? simCapacity
            : caseData.generationMeta.caseGen?.capacityReason
        }
        simulated={simCapacitySimulated}
        fallbackText={caseData.generationMeta.fallbackReason}
      />

      {/* Turn Spotlight & Room Navigation Bar */}
      <section className="ebi-card rounded-3xl border border-amber-500/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <PlayerAvatar
              config={displayedTurnPlayer?.avatar ?? DEFAULT_AVATAR_CONFIG}
              expression={displayedTurnPlayer?.expression ?? 'neutral'}
              size={48}
            />
            <div>
              <div
                data-testid="turn-order"
                data-turn-order={(room.interrogation?.turnOrder ?? []).join(',')}
                data-question-budget={budgetStatus.budget}
                data-questions-used={budgetStatus.used}
                className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-amber-300"
              >
                <span>
                  {(() => {
                    const progress = getPlayerFacingProgress(room);
                    return `سؤال ${progress.questionNumber} من ${progress.budget}`;
                  })()}
                </span>
                <span className="rounded-full border border-amber-500/35 bg-slate-950 px-2 py-0.5 text-[10px] text-amber-200">
                  الأسئلة المتبقية {budgetStatus.remaining}/{budgetStatus.budget}
                </span>
                {isSinglePhone && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] text-amber-200">
                    <Smartphone className="h-3 w-3" />
                    مرّر الموبايل
                  </span>
                )}
              </div>
              <div
                data-testid="current-turn-player"
                data-player-id={displayedTurnPlayer?.id ?? ''}
                className="flex flex-wrap items-center gap-2 text-sm font-black text-white sm:text-base"
              >
                <span>
                  {!displayedTurnPlayer
                    ? 'بنجهّز الدور...'
                    : isHydrating
                      ? 'بنتأكد من الدور الحالي...'
                      : isSinglePhone
                        ? `دور ${displayedTurnPlayer.name} — اسأل سؤال واحد`
                        : isMyTurn
                          ? `دورك تسأل دلوقتي يا ${displayedTurnPlayer.name}!`
                          : `في انتظار سؤال المحقق: ${displayedTurnPlayer.name}`}
                </span>
                {isHydrating ? (
                  <span className="rounded-full border border-amber-500/40 bg-amber-950/70 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                    جاري المزامنة
                  </span>
                ) : (
                  displayedTurnPlayer &&
                  isCurrentTurnPlayerOfflineUi && (
                    <span className="rounded-full border border-red-500/40 bg-red-950/70 px-2 py-0.5 text-[10px] font-bold text-red-300">
                      مفصول
                    </span>
                  )
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <CaseGenTelemetryBadge
              roomCode={room.code}
              caseId={caseData.id}
              isHost={isHost}
              caseGenMeta={caseGenMeta}
              caseSummary={caseData.generationMeta.caseGen}
            />
            {onSyncServerRoom && !isSinglePhone && (
              <button
                type="button"
                data-testid="interrogation-resync-btn"
                disabled={isSyncingNow}
                onClick={() => void handleManualResync()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-bold text-slate-300 hover:border-amber-400/40 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncingNow ? 'animate-spin' : ''}`} />
                <span>{isSyncingNow ? 'جاري المزامنة...' : 'إعادة مزامنة'}</span>
              </button>
            )}
            {room.players.length > 1 && (isHost || isTurnHolderAbsent || rawTurnSlotPlayer?.id === localPlayerId) && (
              <button
                type="button"
                disabled={isTurnHolderPresentBlock}
                title={
                  isTurnHolderPresentBlock && holderPresence.ageMs !== null
                    ? `صاحب الدور موجود (آخر ظهور قبل ${Math.round(holderPresence.ageMs / 1000)} ثانية)`
                    : undefined
                }
                onClick={() => void onSkipTurn()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-bold text-slate-300 hover:border-amber-400/40 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>
                  {isTurnHolderAbsent ? 'تخطي الدور (غايب)' : 'تخطي الدور'}
                </span>
              </button>
            )}

            {isHost && (
              <>
                <button
                  type="button"
                  onClick={onEnterDiscussion}
                  className="ebi-btn-amber inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-1.5 text-xs font-black text-slate-950"
                >
                  <Compass className="h-3.5 w-3.5" />
                  <span>غرفة النقاش</span>
                </button>
                <button
                  type="button"
                  onClick={onStartVoting}
                  className="ebi-btn-red inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-1.5 text-xs font-black text-white"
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
                  <span>الملف</span>
                </button>
                {extendButtonState.visible && (
                  <div className="flex flex-col items-start gap-0.5">
                    <button
                      type="button"
                      data-testid="extend-interrogation-btn"
                      title={extendCopy.tooltip}
                      disabled={extendButtonState.disabled || isExtending}
                      onClick={() => void handleTriggerExtend()}
                      className="inline-flex items-center gap-1 rounded-xl border border-amber-400/50 bg-slate-900 px-3 py-1.5 text-xs font-black text-amber-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span>
                        {isExtending ? 'جاري التمديد...' : extendCopy.label}
                      </span>
                    </button>
                    {extendButtonState.reason && (
                      <span className="text-[10px] font-semibold text-slate-400">
                        {extendButtonState.reason}
                      </span>
                    )}
                    <span className="text-[10px] text-slate-500">
                      خصم 2 نقطة من نتيجة كل لاعب — مش من الميزانية
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {extendNotice && (
          <div
            role="status"
            data-testid="extend-interrogation-notice"
            className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/40 px-3 py-1.5 text-xs font-bold text-emerald-200"
          >
            <span>{extendNotice}</span>
            <button
              type="button"
              onClick={() => setExtendNotice(null)}
              className="text-emerald-300 hover:text-emerald-100 underline shrink-0"
            >
              إغلاق
            </button>
          </div>
        )}
      </section>

      {/* Main Interrogation Table Layout */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Suspects Call-In Roster */}
        <aside className="space-y-3 lg:col-span-4">
          <div className="flex items-center justify-between px-1">
            <h2 className="flex items-center gap-2 text-sm font-black text-white">
              <Users className="h-4 w-4 text-amber-400" />
              <span>نادي على مشتبه فيه</span>
            </h2>
            <span className="rounded-full border border-slate-800 bg-slate-950 px-2.5 py-0.5 text-[11px] font-bold text-slate-400">
              {messages.length} سؤال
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
                  className={`flex items-center justify-between gap-3 rounded-2xl border-2 p-2.5 text-right transition ${
                    selected
                      ? 'border-amber-400 bg-gradient-to-l from-amber-500/20 to-slate-900 shadow-[0_0_24px_rgba(245,158,11,0.18)]'
                      : 'border-slate-800 bg-slate-950/75 hover:border-slate-700'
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
                      <div className="text-[11px] font-semibold text-amber-300/90">
                        {suspect.role}
                      </div>
                      {isRefusing && (
                        <div className="mt-0.5 text-[10px] font-black text-red-300">
                          محامي: رافض يتكلم الدور ده
                        </div>
                      )}
                    </div>
                  </div>

                  <span className="shrink-0 rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs font-black text-amber-300">
                    {askedCount}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Interrogation Room Spotlight + Dialogue */}
        <section className="ebi-card flex flex-col overflow-hidden rounded-3xl border border-slate-700/80 lg:col-span-8">
          {selectedSuspect && (
            <>
              {/* Overhead Lamp Spotlight Stage */}
              <div className="relative overflow-hidden border-b border-slate-800 bg-[#070a11] p-5">
                <div className="ebi-lamp-cone pointer-events-none absolute inset-0" />

                {/* Top Camera Overlay */}
                <div className="relative z-10 mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-black/60 px-2.5 py-1 font-bold text-slate-300">
                    <span className="ebi-rec-dot h-2 w-2 rounded-full bg-red-500" />
                    <Video className="h-3.5 w-3.5 text-slate-400" />
                    <span>كاميرا 01 • غرفة التحقيق</span>
                  </div>

                  <span
                    className={`rounded-full border px-3 py-0.5 text-[11px] font-black ${moodInfo.color}`}
                  >
                    الحالة: {moodInfo.text}
                  </span>
                </div>

                {/* Suspect Under Spotlight */}
                <div className="relative z-10 flex flex-col items-center gap-4 sm:flex-row sm:items-center">
                  <div className="relative shrink-0">
                    <div className="absolute -inset-2 rounded-full bg-amber-400/15 blur-xl" />
                    <PlayerAvatar
                      config={selectedSuspect.avatar}
                      expression={activeExpression}
                      size={98}
                      className="relative drop-shadow-[0_14px_26px_rgba(0,0,0,0.8)]"
                    />
                  </div>

                  <div className="flex-1 text-center sm:text-right">
                    <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                      <h3 className="text-xl font-black text-white">
                        {selectedSuspect.name}
                      </h3>
                      <span className="rounded-lg border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                        {selectedSuspect.role}
                      </span>
                    </div>
                    <div className="mt-2 rounded-2xl border border-slate-800 bg-black/50 p-2.5 text-xs leading-relaxed text-slate-300">
                      <span className="font-bold text-amber-300">
                        روايته الأساسية:{' '}
                      </span>
                      <span>{selectedSuspect.alibi}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Transcript Header Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-4 py-2.5">
                <span className="text-xs font-black text-slate-300">
                  محضر المواجهة المباشر
                </span>
                <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setShowAllLogs(false)}
                    className={`rounded-lg px-2.5 py-1 font-bold transition ${
                      !showAllLogs
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    كلام {selectedSuspect.name}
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
                    كل المحضر ({messages.length})
                  </button>
                </div>
              </div>

              {/* Dialogue Bubbles */}
              <div className="max-h-[340px] min-h-[210px] flex-1 space-y-3 overflow-y-auto p-4">
                {displayedMessages.length === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center">
                    <MessageSquare className="mb-2 h-7 w-7 text-amber-400/80" />
                    <p className="text-sm font-black text-slate-200">
                      {selectedSuspect.name} قاعد قدامك مستني أول سؤال...
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      اضغط على سؤال سريع أو اكتب سؤالك بنفسك وحاول تضغط على
                      التناقضات!
                    </p>
                  </div>
                ) : (
                  displayedMessages.map((msg) => {
                    const suspectObj = caseData.suspects.find(
                      (s) => s.id === msg.suspectId,
                    );
                    const badge = getReplySourceBadge(msg.mode);
                    return (
                      <div key={msg.id} className="space-y-2">
                        {/* Detective Question Bubble */}
                        <div className="flex items-start gap-2.5">
                          <PlayerAvatar
                            config={msg.playerAvatar}
                            expression="confident"
                            size={34}
                          />
                          <div className="max-w-[88%] rounded-2xl rounded-tr-sm border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5">
                            <div className="mb-0.5 flex flex-wrap items-center gap-2 text-[10px] text-amber-300">
                              <span className="font-black">
                                المحقق {msg.playerName}
                              </span>
                              <span>• دور #{msg.turnNumber}</span>
                              {showAllLogs && (
                                <span className="text-slate-400">
                                  ← {msg.suspectName}
                                </span>
                              )}
                            </div>
                            <p className="text-sm font-bold text-white">
                              {msg.question}
                            </p>
                          </div>
                        </div>

                        {/* Suspect Reply Bubble */}
                        <div className="flex items-start justify-end gap-2.5">
                          <div className="max-w-[90%] rounded-2xl rounded-tl-sm border border-slate-700 bg-slate-900/95 px-4 py-3 shadow-lg">
                            <div className="mb-1 flex items-center justify-between gap-3 text-[10px]">
                              <span className="font-black text-amber-200">
                                {msg.suspectName}
                              </span>
                              <span className={`rounded px-1.5 py-0.5 ${badge.className}`}>
                                {badge.label}
                              </span>
                            </div>
                            <p className="text-sm leading-relaxed text-slate-100">
                              {msg.answer}
                            </p>
                          </div>
                          {suspectObj && (
                            <PlayerAvatar
                              config={suspectObj.avatar}
                              expression={msg.suspectExpression}
                              size={36}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={logBottomRef} />
              </div>

              {/* Question Input Dock */}
              <div className="border-t border-slate-800 bg-slate-950/75 p-4">
                <div className="mb-2.5 flex flex-wrap gap-1.5">
                  {QUICK_INTERROGATION_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={!isMyTurn || isAsking}
                      onClick={() => setQuestionText(q)}
                      className="rounded-xl border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-45"
                    >
                      {q}
                    </button>
                  ))}
                </div>

                {askError && (
                  <div
                    role="alert"
                    className="mb-2.5 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200"
                  >
                    {askError}
                  </div>
                )}

                {!budgetStatus.canAskMore && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-950/35 px-3.5 py-2.5 text-xs">
                    <span className="font-bold text-amber-200">
                      انتهت ميزانية أسئلة الاستجواب ({budgetStatus.used}/{budgetStatus.budget}).
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {isHost && onExtendInterrogation && (
                        <button
                          type="button"
                          title={extendCopy.tooltip}
                          onClick={() => void onExtendInterrogation()}
                          className="rounded-xl border border-amber-400/50 bg-slate-900 px-3 py-1.5 text-[11px] font-black text-amber-200 hover:bg-slate-800"
                        >
                          {extendCopy.label}
                        </button>
                      )}
                      {isHost && (
                        <button
                          type="button"
                          onClick={onEnterDiscussion}
                          className="ebi-btn-amber rounded-xl bg-amber-500 px-3.5 py-1.5 text-[11px] font-black text-slate-950"
                        >
                          انزلوا للنقاش
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleSubmitQuestion(e)}
                  className="flex flex-col gap-2.5 sm:flex-row"
                >
                  <input
                    type="text"
                    maxLength={280}
                    disabled={Boolean(disabledReasonAr) || isAsking}
                    value={questionText}
                    onChange={(e) => setQuestionText(e.target.value)}
                    placeholder={
                      isMyTurn
                        ? `واجه ${selectedSuspect.name} بسؤال مباشر...`
                        : `استنى دور ${displayedTurnPlayer?.name ?? 'المحقق'}...`
                    }
                    className="flex-1 rounded-2xl border-2 border-slate-700 bg-slate-900 px-4 py-3 text-sm font-semibold text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    data-testid="submit-question-btn"
                    aria-busy={isAsking}
                    disabled={Boolean(disabledReasonAr) || isAsking}
                    onMouseDown={(e) => {
                      // Prevent input blur / virtual keyboard collapse from swallowing the very first click
                      if (!isAsking && !disabledReasonAr) {
                        e.preventDefault();
                      }
                    }}
                    className="ebi-btn-amber inline-flex shrink-0 items-center justify-center gap-2 rounded-2xl bg-amber-500 px-5 py-3 text-sm font-black text-slate-950 disabled:opacity-50"
                  >
                    {isAsking ? (
                      <>
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        <span>جاري الرد...</span>
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4" />
                        <span>وجّه السؤال</span>
                      </>
                    )}
                  </button>
                </form>
                {!isAsking && disabledReasonAr && (
                  <p className="mt-2 text-[11px] font-bold text-slate-400">
                    {disabledReasonAr}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Tabbed Evidence & Story Hints Dock */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDockTab('clues')}
            className={`inline-flex items-center gap-1.5 rounded-2xl border px-4 py-2 text-xs font-black transition ${
              dockTab === 'clues'
                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                : 'border-slate-800 bg-slate-950/75 text-slate-400 hover:text-white'
            }`}
          >
            <FileSearch className="h-4 w-4" />
            <span>كروت الأدلة (جولة {investigation.unlockedClueRound}/3)</span>
          </button>

          <button
            type="button"
            onClick={() => setDockTab('hints')}
            className={`inline-flex items-center gap-1.5 rounded-2xl border px-4 py-2 text-xs font-black transition ${
              dockTab === 'hints'
                ? 'border-red-400 bg-red-500/20 text-red-200'
                : 'border-slate-800 bg-slate-950/75 text-slate-400 hover:text-white'
            }`}
          >
            <Lightbulb className="h-4 w-4" />
            <span>
              تلميحات بتمن ({investigation.revealedHints.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setDockTab('forensic')}
            className={`inline-flex items-center gap-1.5 rounded-2xl border px-4 py-2 text-xs font-black transition ${
              dockTab === 'forensic'
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-800 bg-slate-950/75 text-slate-400 hover:text-white'
            }`}
          >
            <span>الطب الشرعي ({interrogation?.forensicRequests?.length ?? 0})</span>
          </button>

          <button
            type="button"
            onClick={() => setDockTab('summary')}
            className={`inline-flex items-center gap-1.5 rounded-2xl border px-4 py-2 text-xs font-black transition ${
              dockTab === 'summary'
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-slate-800 bg-slate-950/75 text-slate-400 hover:text-white'
            }`}
          >
            <span>ملخص الحادثة</span>
          </button>
        </div>

        {dockTab === 'clues' && (
          <div className="space-y-3">
            {foundContradictionMessages.length > 0 && (
              <div className="rounded-2xl border border-red-500/40 bg-red-950/30 p-3.5 text-xs">
                <div className="mb-1.5 font-black text-red-300">
                  تناقض مقفوش ({foundContradictionMessages.length})
                </div>
                <div className="space-y-1.5 text-slate-200">
                  {foundContradictionMessages.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-xl border border-red-500/25 bg-slate-950/70 px-3 py-2"
                    >
                      <span className="font-bold text-amber-300">
                        {m.suspectName}:{' '}
                      </span>
                      <span>{m.answer}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <ClueBoardPanel
              clues={caseData.clues}
              unlockedClueRound={investigation.unlockedClueRound}
              lostClueIds={investigation.lostClueIds}
              isHost={isHost}
              onUnlockNextRound={onUnlockNextClueRound}
            />
          </div>
        )}

        {dockTab === 'hints' && (
          <HintRiskModal
            roomCode={room.code}
            roomToken={roomToken}
            caseSeal={room.caseSeal}
            caseData={caseData}
            players={room.players}
            investigation={investigation}
            refusingSuspectIds={refusingSuspectIds}
            requestingPlayer={
              isSinglePhone
                ? (currentTurnPlayer ??
                  room.players.find((p) => p.id === localPlayerId) ??
                  room.players[0])
                : (room.players.find((p) => p.id === localPlayerId) ??
                  room.players[0])
            }
            canRequestHint={isHost || isSinglePhone}
            onHintConfirmed={onHintConfirmed}
          />
        )}

        {dockTab === 'forensic' &&
          (caseData.forensic ? (
            <ForensicPanel
              forensic={caseData.forensic}
              suspectCount={caseData.suspectCount}
              requests={interrogation?.forensicRequests ?? []}
              remainingBudget={budgetStatus.remaining}
              canRequest={isMyTurn && !isHydrating}
              isHydrating={isHydrating}
              turnHolderName={displayedTurnPlayer?.name ?? null}
              localTurnIndex={interrogation?.turnIndex ?? 0}
              onRequestTest={onRequestForensic}
            />
          ) : (
            <div className="ebi-card rounded-3xl border border-slate-800 p-5 text-center text-xs font-bold text-slate-400">
              التقرير مش متاح للقضية دي
            </div>
          ))}

        {dockTab === 'summary' && (
          <div className="ebi-card rounded-3xl border border-slate-800 p-5 text-sm leading-relaxed text-slate-200">
            <div className="mb-1.5 text-xs font-black text-amber-300">
              {caseData.title} — {caseData.settingLabel}
            </div>
            <p>{caseData.incidentSummary}</p>
          </div>
        )}
      </section>
    </div>
  );
};
