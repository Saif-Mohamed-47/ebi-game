'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  HelpCircle,
  Lightbulb,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { HINT_TIER_META } from '@/lib/hints/hint-engine';
import type { ClientCaseData } from '@/types/cases';
import type {
  HintPreviewOffer,
  HintRecord,
  HintTier,
  InvestigationProgress,
  Player,
  RoomState,
} from '@/types/game';

interface HintRiskModalProps {
  roomCode: string;
  roomToken?: string | null;
  caseSeal?: string | null;
  caseData: ClientCaseData;
  players: Player[];
  investigation: InvestigationProgress;
  refusingSuspectIds: string[];
  requestingPlayer: Player;
  canRequestHint: boolean;
  onHintConfirmed: (hint: HintRecord, serverRoom?: RoomState) => void;
}

export const HintRiskModal: React.FC<HintRiskModalProps> = ({
  roomCode,
  roomToken,
  caseSeal,
  caseData,
  players,
  investigation,
  refusingSuspectIds,
  requestingPlayer,
  canRequestHint,
  onHintConfirmed,
}) => {
  const [pendingOffer, setPendingOffer] = useState<HintPreviewOffer | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState<HintTier | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [hintError, setHintError] = useState('');

  const confirmAbortRef = useRef<AbortController | null>(null);

  const handleCloseModal = useCallback(() => {
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    setIsConfirming(false);
    setPendingOffer(null);
  }, []);

  // Close modal with Escape key whenever it is open
  useEffect(() => {
    if (!pendingOffer) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCloseModal();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [pendingOffer, handleCloseModal]);

  // Abort any in-flight request on unmount
  useEffect(() => {
    return () => {
      confirmAbortRef.current?.abort();
    };
  }, []);

  const handleRequestPreview = async (tier: HintTier) => {
    if (!canRequestHint || isLoadingPreview || isConfirming) return;
    setIsLoadingPreview(tier);
    setHintError('');

    try {
      const res = await fetch('/api/hints', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(roomToken ? { 'x-ebi-room-token': roomToken } : {}),
        },
        body: JSON.stringify({
          action: 'preview',
          roomCode,
          roomToken,
          caseId: caseData.id,
          caseSeal,
          tier,
          players,
          investigation,
          refusingSuspectIds,
          requestingPlayerId: requestingPlayer.id,
          requestingPlayerName: requestingPlayer.name,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        offer?: HintPreviewOffer;
        error?: string;
      } | null;

      if (!res.ok || !payload?.ok || !payload.offer) {
        throw new Error(payload?.error || 'تعذر حساب تمن التلميح دلوقتي.');
      }
      setPendingOffer(payload.offer);
    } catch (err) {
      setHintError(
        err instanceof Error ? err.message : 'حصل خطأ أثناء تحضير التلميح.',
      );
    } finally {
      setIsLoadingPreview(null);
    }
  };

  const handleConfirmOffer = async () => {
    if (!pendingOffer || isConfirming) return;

    confirmAbortRef.current?.abort();
    const controller = new AbortController();
    confirmAbortRef.current = controller;

    setIsConfirming(true);
    setHintError('');

    try {
      const res = await fetch('/api/hints', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(roomToken ? { 'x-ebi-room-token': roomToken } : {}),
        },
        signal: controller.signal,
        body: JSON.stringify({
          action: 'confirm',
          roomCode,
          roomToken,
          caseId: caseData.id,
          caseSeal,
          offer: pendingOffer,
          requestingPlayerId: requestingPlayer.id,
          requestingPlayerName: requestingPlayer.name,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        hint?: HintRecord;
        room?: RoomState;
        error?: string;
      } | null;

      if (!res.ok || !payload?.ok || !payload.hint) {
        throw new Error(payload?.error || 'تعذر تفعيل التلميح دلوقتي، جرب تاني.');
      }

      onHintConfirmed(payload.hint, payload.room);
      setPendingOffer(null);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      setHintError(
        err instanceof Error ? err.message : 'حصل خطأ أثناء تفعيل التلميح.',
      );
    } finally {
      if (confirmAbortRef.current === controller) {
        confirmAbortRef.current = null;
      }
      setIsConfirming(false);
    }
  };

  const modalContent = pendingOffer ? (
    <div
      data-testid="hint-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleCloseModal();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="تأكيد تمن التلميح"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg space-y-4 rounded-3xl border-2 border-red-500/55 bg-slate-950 p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-black text-red-300">
            <ShieldAlert className="h-5 w-5 shrink-0" />
            <span>تحذير المخاطرة — {pendingOffer.tierLabelAr}</span>
          </div>
          <button
            type="button"
            aria-label="إغلاق النافذة"
            onClick={handleCloseModal}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs">
          <div className="mb-1 flex items-center gap-1.5 font-black text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>التمن المطلوب: {pendingOffer.consequence.titleAr}</span>
          </div>
          <p className="leading-relaxed text-amber-100">
            {pendingOffer.consequence.descriptionAr}
          </p>
        </div>

        {hintError && (
          <div className="rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200">
            {hintError}
          </div>
        )}

        <div className="flex flex-wrap gap-2.5 pt-1">
          <button
            type="button"
            data-testid="confirm-hint-btn"
            disabled={isConfirming}
            onClick={() => void handleConfirmOffer()}
            className="ebi-btn-red inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-red-600 px-4 py-3 text-xs font-black text-white transition hover:bg-red-500 disabled:opacity-60"
          >
            {isConfirming ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>جاري التفعيل...</span>
              </>
            ) : (
              <span>موافق على التمن — هات التلميح</span>
            )}
          </button>
          <button
            type="button"
            data-testid="cancel-hint-btn"
            onClick={handleCloseModal}
            className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-xs font-bold text-slate-200 transition hover:border-slate-500 hover:text-white"
          >
            تراجع (بلاش)
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="rounded-3xl border border-amber-500/25 bg-slate-900/80 p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lightbulb className="h-5 w-5 text-amber-400" />
          <h3 className="text-base font-black text-white">
            تلميحات بتمن جوه القصة
          </h3>
        </div>
        <span className="text-[11px] font-semibold text-slate-400">
          التمن بيتعرض قدّامك قبل ما توافق
        </span>
      </div>

      {/* 3 Hint Tier Buttons */}
      <div className="grid gap-2 sm:grid-cols-3">
        {([1, 2, 3] as HintTier[]).map((tier) => {
          const meta = HINT_TIER_META[tier];
          const tone =
            tier === 1
              ? 'border-emerald-500/35 bg-emerald-950/20 hover:border-emerald-400'
              : tier === 2
                ? 'border-amber-500/35 bg-amber-950/20 hover:border-amber-400'
                : 'border-red-500/40 bg-red-950/25 hover:border-red-400';

          return (
            <button
              key={tier}
              type="button"
              data-testid={`hint-tier-${tier}`}
              disabled={!canRequestHint || Boolean(isLoadingPreview) || isConfirming}
              onClick={() => void handleRequestPreview(tier)}
              className={`rounded-2xl border p-3 text-right transition disabled:opacity-50 ${tone}`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-black text-white">
                  {meta.labelAr}
                </span>
                <span className="rounded-full bg-slate-950/80 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                  {isLoadingPreview === tier ? 'جاري الحساب...' : meta.riskLabelAr}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-snug text-slate-300">
                {meta.subtitleAr}
              </p>
            </button>
          );
        })}
      </div>

      {!canRequestHint && (
        <p className="mt-2 text-[11px] text-slate-400">
          المضيف هو اللي يقدر يفعل طلب التلميح باسم الغرفة.
        </p>
      )}

      {hintError && !pendingOffer && (
        <div className="mt-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200">
          {hintError}
        </div>
      )}

      {/* Pre-Confirmation Overlay Modal */}
      {modalContent &&
        (typeof document !== 'undefined'
          ? createPortal(modalContent, document.body)
          : modalContent)}

      {/* Revealed Hints Feed */}
      {investigation.revealedHints.length > 0 && (
        <div className="mt-4 space-y-2.5 border-t border-slate-800 pt-3.5">
          <div className="text-xs font-bold text-slate-300">
            التلميحات المفتوحة ({investigation.revealedHints.length}):
          </div>
          {investigation.revealedHints.map((h) => (
            <div
              key={h.id}
              className="rounded-2xl border border-amber-500/30 bg-slate-950/85 p-3 text-xs"
            >
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 font-black text-amber-300">
                  <HelpCircle className="h-3.5 w-3.5" />
                  <span>{h.tierLabelAr}</span>
                </span>
                <span className="text-[10px] text-red-300">
                  التمن: {h.consequence.titleAr}
                </span>
              </div>
              <p className="leading-relaxed text-slate-100">{h.hintText}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
