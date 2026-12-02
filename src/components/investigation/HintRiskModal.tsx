'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  HelpCircle,
  Lightbulb,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { HINT_TIER_META } from '@/lib/hints/hint-engine';
import type { GeneratedCase } from '@/types/cases';
import type {
  HintPreviewOffer,
  HintRecord,
  HintTier,
  InvestigationProgress,
  Player,
} from '@/types/game';

interface HintRiskModalProps {
  caseData: GeneratedCase;
  players: Player[];
  investigation: InvestigationProgress;
  refusingSuspectIds: string[];
  requestingPlayer: Player;
  canRequestHint: boolean;
  onHintConfirmed: (hint: HintRecord) => void;
}

export const HintRiskModal: React.FC<HintRiskModalProps> = ({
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

  const handleRequestPreview = async (tier: HintTier) => {
    if (!canRequestHint || isLoadingPreview || isConfirming) return;
    setIsLoadingPreview(tier);
    setHintError('');

    try {
      const res = await fetch('/api/hints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          tier,
          caseData,
          players,
          investigation,
          refusingSuspectIds,
          requestingPlayerId: requestingPlayer.id,
          requestingPlayerName: requestingPlayer.name,
        }),
      });
      const payload = (await res.json()) as {
        ok?: boolean;
        offer?: HintPreviewOffer;
        error?: string;
      };
      if (!res.ok || !payload.ok || !payload.offer) {
        throw new Error(payload.error || 'تعذر حساب تمن التلميح.');
      }
      setPendingOffer(payload.offer);
    } catch (err) {
      setHintError(
        err instanceof Error ? err.message : 'حصل خطأ في تحضير التلميح.',
      );
    } finally {
      setIsLoadingPreview(null);
    }
  };

  const handleConfirmOffer = async () => {
    if (!pendingOffer || isConfirming) return;
    setIsConfirming(true);
    setHintError('');

    try {
      const res = await fetch('/api/hints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm',
          caseData,
          offer: pendingOffer,
          requestingPlayerId: requestingPlayer.id,
          requestingPlayerName: requestingPlayer.name,
        }),
      });
      const payload = (await res.json()) as {
        ok?: boolean;
        hint?: HintRecord;
        error?: string;
      };
      if (!res.ok || !payload.ok || !payload.hint) {
        throw new Error(payload.error || 'تعذر تأكيد التلميح.');
      }
      onHintConfirmed(payload.hint);
      setPendingOffer(null);
    } catch (err) {
      setHintError(
        err instanceof Error ? err.message : 'حصل خطأ أثناء تفعيل التلميح.',
      );
    } finally {
      setIsConfirming(false);
    }
  };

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
              disabled={!canRequestHint || Boolean(isLoadingPreview)}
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

      {hintError && (
        <div className="mt-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200">
          {hintError}
        </div>
      )}

      {/* Pre-Confirmation Cost Preview Box */}
      {pendingOffer && (
        <div
          role="dialog"
          aria-label="تأكيد تمن التلميح"
          className="mt-4 space-y-3 rounded-2xl border-2 border-red-500/50 bg-slate-950/95 p-4 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-black text-red-300">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <span>تحذير المخاطرة — {pendingOffer.tierLabelAr}</span>
            </div>
            <button
              type="button"
              onClick={() => setPendingOffer(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
            <div className="mb-1 flex items-center gap-1.5 font-black text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              <span>التمن المطلوب: {pendingOffer.consequence.titleAr}</span>
            </div>
            <p className="leading-relaxed text-amber-100">
              {pendingOffer.consequence.descriptionAr}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isConfirming}
              onClick={() => void handleConfirmOffer()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-black text-white transition hover:bg-red-500 disabled:opacity-50"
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
              disabled={isConfirming}
              onClick={() => setPendingOffer(null)}
              className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-bold text-slate-300 hover:border-slate-500"
            >
              تراجع (بلاش)
            </button>
          </div>
        </div>
      )}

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
