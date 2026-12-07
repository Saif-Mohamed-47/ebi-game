'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Gavel, Send, ShieldAlert, Swords, Trophy } from 'lucide-react';
import { PlayerAvatar } from '@/components/avatar/PlayerAvatar';
import { fetchRoomFromLocalServer } from '@/lib/realtime/room-transport';
import type { ClientCaseData } from '@/types/cases';
import type {
  DuelPublicState,
  InterrogationMessage,
  RoomState,
} from '@/types/game';

interface DuelRoomProps {
  room: RoomState;
  caseData: ClientCaseData;
  roomToken: string | null;
  localPlayerId: string;
  onDuelFinished: (revealToken: string | null) => void;
}

interface DuelViewPayload {
  ok?: boolean;
  serverNow?: number;
  duel?: DuelPublicState;
  unlockedClueRound?: 1 | 2 | 3;
  unlockedClues?: ClientCaseData['clues'];
  transcript?: InterrogationMessage[];
  questionsRemaining?: number;
  questionsUsed?: number;
  questionBudget?: number;
  wrongAccusations?: number;
  maxWrongAccusations?: number;
  accusationCooldownUntil?: number;
  eliminated?: boolean;
  revealToken?: string | null;
}

export const DuelRoom: React.FC<DuelRoomProps> = ({
  room,
  caseData,
  roomToken,
  localPlayerId,
  onDuelFinished,
}) => {
  const [view, setView] = useState<DuelViewPayload | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [selectedSuspectId, setSelectedSuspectId] = useState(
    caseData.suspects[0]?.id ?? '',
  );
  const [question, setQuestion] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmAccuseId, setConfirmAccuseId] = useState<string | null>(null);
  const [isAccusing, setIsAccusing] = useState(false);
  const [resyncBanner, setResyncBanner] = useState('');
  const consecutivePollFailuresRef = useRef(0);

  const pollDuelView = useCallback(async () => {
    if (!roomToken) return;
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({
          action: 'duel_view',
          code: room.code,
          roomToken,
        }),
      });
      if (!res.ok) {
        consecutivePollFailuresRef.current += 1;
        if (consecutivePollFailuresRef.current >= 3) {
          setResyncBanner('بنعيد مزامنة التحدي...');
          await fetchRoomFromLocalServer(room.code, roomToken);
        }
        return;
      }
      const data = (await res.json()) as DuelViewPayload;
      if (!data.ok) {
        consecutivePollFailuresRef.current += 1;
        return;
      }
      consecutivePollFailuresRef.current = 0;
      setResyncBanner('');
      if (typeof data.serverNow === 'number') {
        setClockOffsetMs(data.serverNow - Date.now());
      }
      setView(data);
      if (data.duel?.status === 'finished') {
        onDuelFinished(data.revealToken ?? null);
      }
    } catch {
      consecutivePollFailuresRef.current += 1;
      if (consecutivePollFailuresRef.current >= 3) {
        setResyncBanner('بنعيد مزامنة التحدي...');
        await fetchRoomFromLocalServer(room.code, roomToken).catch(() => null);
      }
    }
  }, [onDuelFinished, room.code, roomToken]);

  useEffect(() => {
    void pollDuelView();
    const pollId = window.setInterval(() => {
      void pollDuelView();
    }, 1_500);
    const tickId = window.setInterval(() => {
      setTickNow(Date.now());
    }, 500);
    return () => {
      window.clearInterval(pollId);
      window.clearInterval(tickId);
    };
  }, [pollDuelView]);

  const duel = view?.duel ?? room.duel;
  const estNow = tickNow + clockOffsetMs;
  const isCountdown = duel?.status === 'countdown' || (duel ? estNow < duel.startsAt : false);
  const countdownSec = duel ? Math.max(0, Math.ceil((duel.startsAt - estNow) / 1000)) : 0;
  const remainingMs = duel ? Math.max(0, duel.endsAt - estNow) : 0;
  const mins = Math.floor(remainingMs / 60_000);
  const secs = Math.floor((remainingMs % 60_000) / 1000);

  const selectedSuspect = useMemo(
    () =>
      caseData.suspects.find((s) => s.id === selectedSuspectId) ??
      caseData.suspects[0],
    [caseData.suspects, selectedSuspectId],
  );

  const transcript = view?.transcript ?? [];
  const questionsRemaining = view?.questionsRemaining ?? 12;
  const wrongAccusations = view?.wrongAccusations ?? 0;
  const maxWrong = view?.maxWrongAccusations ?? 2;
  const eliminated = Boolean(view?.eliminated);
  const cooldownRemainingSec = view?.accusationCooldownUntil
    ? Math.max(0, Math.ceil((view.accusationCooldownUntil - estNow) / 1000))
    : 0;

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = question.trim();
    if (!clean || !selectedSuspect || isAsking || isCountdown) return;
    setIsAsking(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/interrogate', {
        method: 'POST',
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
          question: clean,
          forceOffline: caseData.generationMeta.mode === 'fallback',
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'تعذر إرسال السؤال.');
      }
      setQuestion('');
      await pollDuelView();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'حصل خطأ في الاستجواب.');
    } finally {
      setIsAsking(false);
    }
  };

  const handleAccuse = async (suspectId: string) => {
    if (!roomToken || isAccusing) return;
    setIsAccusing(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ebi-room-token': roomToken,
        },
        body: JSON.stringify({
          action: 'duel_accuse',
          code: room.code,
          roomToken,
          suspectId,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        correct?: boolean;
        error?: string;
        revealToken?: string | null;
      } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'تعذر تسجيل الاتهام.');
      }
      setConfirmAccuseId(null);
      if (!data.correct) {
        setErrorMsg('اتهام غلط! عندك محاولة أخيرة بعد انتهاء التهدئة.');
      }
      await pollDuelView();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تسجيل الاتهام.');
    } finally {
      setIsAccusing(false);
    }
  };

  if (duel?.status === 'finished' && duel.result) {
    const isWinner = duel.result.winnerId === localPlayerId;
    return (
      <section
        data-testid="duel-result"
        data-winner-id={duel.result.winnerId ?? ''}
        data-duel-reason={duel.result.reason ?? ''}
        className="ebi-card space-y-4 rounded-3xl border-2 border-amber-500/40 p-6 text-center"
      >
        <span
          data-testid="duel-status"
          data-duel-status="finished"
          className="sr-only"
        >
          finished
        </span>
        <Trophy className="mx-auto h-10 w-10 text-amber-400" />
        <h2 className="text-2xl font-black text-white">
          {duel.result.winnerId === null
            ? 'تعادل بدون فايز!'
            : isWinner
              ? 'مبروك! إنت كسبت تحدي 1vs1!'
              : 'الخصم كسب التحدي المرة دي!'}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {duel.result.outcomes.map((o) => (
            <div
              key={o.playerId}
              className={`rounded-2xl border p-3.5 text-xs ${
                o.playerId === duel.result?.winnerId
                  ? 'border-emerald-500/50 bg-emerald-950/25'
                  : 'border-slate-800 bg-slate-950/75'
              }`}
            >
              <div className="font-black text-white">{o.playerName}</div>
              <div className="mt-1 text-slate-300">
                الأسئلة: {o.questionsUsed} • غلطات: {o.wrongAccusations}
              </div>
              {o.solvedAtMs !== null && (
                <div className="mt-1 font-bold text-emerald-300">
                  وقت الحل: {(o.solvedAtMs / 1000).toFixed(1)} ثانية
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    );
  }

  const effectiveDuelStatus = isCountdown
    ? 'countdown'
    : (duel?.status ?? 'none');
  const duelRole =
    duel?.playerIds?.[0] === localPlayerId
      ? 'p1'
      : duel?.playerIds?.[1] === localPlayerId
        ? 'p2'
        : 'spectator';

  return (
    <div className="space-y-4">
      <section
        data-testid="duel-status"
        data-duel-status={effectiveDuelStatus}
        className="ebi-card flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-amber-500/35 p-4"
      >
        <div className="flex items-center gap-2.5">
          <Swords className="h-5 w-5 text-amber-400" />
          <div>
            <div className="text-sm font-black text-white">تحدي 1vs1 المباشر</div>
            <div
              data-testid="duel-private-role"
              data-duel-role={duelRole}
              data-duel-accusations={wrongAccusations}
              className="text-[11px] text-slate-400"
            >
              الأسئلة المتبقية: {questionsRemaining}/{view?.questionBudget ?? 12} • اتهامات غلط: {wrongAccusations}/{maxWrong}
            </div>
          </div>
        </div>
        <div
          data-testid="duel-countdown"
          data-countdown-sec={countdownSec}
          className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-slate-950 px-3 py-1.5 font-mono text-sm font-black text-amber-300"
        >
          <Clock className="h-4 w-4" />
          <span>
            {isCountdown
              ? `يبدأ خلال ${countdownSec}ث`
              : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`}
          </span>
        </div>
      </section>

      {resyncBanner && (
        <div role="status" className="rounded-2xl border border-amber-500/40 bg-amber-950/40 px-4 py-2 text-xs font-bold text-amber-200">
          {resyncBanner}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-2xl border border-red-500/40 bg-red-950/50 px-4 py-2.5 text-xs font-bold text-red-200">
          {errorMsg}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        <aside className="space-y-2 lg:col-span-4">
          {caseData.suspects.map((s) => {
            const active = s.id === selectedSuspect?.id;
            return (
              <div
                key={s.id}
                className={`rounded-2xl border p-3 ${
                  active
                    ? 'border-amber-400 bg-amber-500/10'
                    : 'border-slate-800 bg-slate-950/75'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedSuspectId(s.id)}
                  className="flex w-full items-center gap-2.5 text-right"
                >
                  <PlayerAvatar config={s.avatar} expression="neutral" size={42} />
                  <div className="flex-1">
                    <div className="text-xs font-black text-white">{s.name}</div>
                    <div className="text-[11px] text-slate-400">{s.role}</div>
                  </div>
                </button>
                {!isCountdown && !eliminated && (
                  confirmAccuseId === s.id ? (
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isAccusing || cooldownRemainingSec > 0}
                        onClick={() => void handleAccuse(s.id)}
                        className="rounded-xl bg-red-600 px-3 py-1 text-[11px] font-black text-white disabled:opacity-50"
                      >
                        تأكيد الاتهام
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAccuseId(null)}
                        className="rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300"
                      >
                        إلغاء
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={cooldownRemainingSec > 0}
                      onClick={() => setConfirmAccuseId(s.id)}
                      className="mt-2 inline-flex items-center gap-1 rounded-xl border border-red-500/40 bg-red-950/30 px-2.5 py-1 text-[11px] font-bold text-red-200 disabled:opacity-50"
                    >
                      <Gavel className="h-3 w-3" />
                      <span>
                        {cooldownRemainingSec > 0
                          ? `انتظر ${cooldownRemainingSec}ث`
                          : 'اتهم بالجريمة'}
                      </span>
                    </button>
                  )
                )}
              </div>
            );
          })}
          {eliminated && (
            <div className="rounded-2xl border border-red-500/40 bg-red-950/35 p-3 text-xs font-bold text-red-200">
              <ShieldAlert className="mb-1 inline h-4 w-4" /> استنفدت محاولات الاتهام، يمكنك متابعة القراءة فقط.
            </div>
          )}
        </aside>

        <section className="space-y-4 lg:col-span-8">
          <div className="ebi-card rounded-3xl border border-slate-800 p-4">
            <div className="mb-2 text-xs font-black text-amber-300">
              محضرك الخاص ({transcript.length} سؤال)
            </div>
            <div className="max-h-64 space-y-2 overflow-y-auto text-xs">
              {transcript.length === 0 ? (
                <p className="text-slate-400">ابدأ بسؤال المشتبه فيهم لاكتشاف التناقض...</p>
              ) : (
                transcript.map((m) => (
                  <div key={m.id} className="rounded-xl border border-slate-800 bg-slate-950/75 p-2.5">
                    <div className="font-bold text-amber-300">سؤالك لـ {m.suspectName}: {m.question}</div>
                    <div className="mt-1 text-slate-200">{m.answer}</div>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={(e) => void handleAsk(e)} className="mt-3 flex gap-2">
              <input
                type="text"
                maxLength={280}
                disabled={isCountdown || isAsking || questionsRemaining <= 0}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={
                  isCountdown
                    ? `استعد... التحدي يبدأ خلال ${countdownSec}ث`
                    : `اسأل ${selectedSuspect?.name ?? ''}...`
                }
                className="flex-1 rounded-2xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs text-white focus:border-amber-400 focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={isCountdown || isAsking || questionsRemaining <= 0}
                className="ebi-btn-amber inline-flex items-center gap-1.5 rounded-2xl bg-amber-500 px-4 py-2.5 text-xs font-black text-slate-950 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>اسأل</span>
              </button>
            </form>
          </div>

          <div className="ebi-card rounded-3xl border border-slate-800 p-4">
            <div className="mb-2 text-xs font-black text-emerald-300">
              الأدلة المفتوحة (جولة {view?.unlockedClueRound ?? 1}/3)
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {(view?.unlockedClues ?? caseData.clues.filter((c) => c.round === 1)).map((c) => (
                <div key={c.id} className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 text-xs">
                  <div className="font-black text-white">{c.title}</div>
                  <p className="mt-1 text-slate-300">{c.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
