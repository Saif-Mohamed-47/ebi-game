'use client';

import React, { useState } from 'react';
import { FlaskConical, Lock, Microscope, ShieldAlert, Clock } from 'lucide-react';
import { getMaxForensicRequests } from '@/lib/room-state';
import type { PublicForensicData, CaseForensic } from '@/types/cases';
import type { ForensicRequestRecord } from '@/types/game';

interface ForensicPanelProps {
  forensic: PublicForensicData | CaseForensic;
  suspectCount: number;
  requests: ForensicRequestRecord[];
  remainingBudget: number;
  canRequest: boolean;
  isHydrating?: boolean;
  turnHolderName?: string | null;
  localTurnIndex?: number;
  readOnly?: boolean;
  onRequestTest?: (testId: string) => Promise<void>;
}

export function resolveForensicDisabledReason(params: {
  isHydrating?: boolean;
  canRequest: boolean;
  turnHolderName?: string | null;
  remainingBudget: number;
  cost: number;
  remainingCap: number;
}): string | null {
  if (params.isHydrating) return 'بنزامن الحالة...';
  if (!params.canRequest) {
    return params.turnHolderName
      ? `مش دورك — الدور على ${params.turnHolderName}`
      : 'مش دورك دلوقتي';
  }
  if (params.remainingCap <= 0) {
    return 'وصلتم للحد الأقصى من الفحوصات';
  }
  if (params.remainingBudget < params.cost) {
    return `الميزانية مش كفاية (مطلوب ${params.cost}، المتاح ${params.remainingBudget})`;
  }
  return null;
}

export const FORENSIC_TIMEOUT_MS = 15_000;

export async function runForensicRequestWithTimeout(
  onRequestTest: (testId: string) => Promise<void>,
  testId: string,
  timeoutMs: number = FORENSIC_TIMEOUT_MS,
): Promise<void> {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      onRequestTest(testId),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(
            Object.assign(new Error('الفحص اتأخر، جرّب تاني.'), {
              code: 'timeout',
            }),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

export interface ForensicErrorState {
  message: string;
  code: string;
  testId?: string;
}

export async function executeForensicConfirm(params: {
  testId: string;
  canRequest: boolean;
  loadingId: string | null;
  localTurnIndex?: number;
  onRequestTest?: (testId: string) => Promise<void>;
  setLoadingId: (id: string | null) => void;
  setErrorState: (err: ForensicErrorState | null) => void;
  setConfirmTestId: (id: string | null) => void;
}): Promise<boolean> {
  const {
    testId,
    canRequest,
    loadingId,
    localTurnIndex,
    onRequestTest,
    setLoadingId,
    setErrorState,
    setConfirmTestId,
  } = params;
  console.info('[EBI forensic_confirm]', {
    testId,
    canRequest,
    loadingId,
    hasHandler: Boolean(onRequestTest),
    localTurnIndex,
    isMyTurn: canRequest,
  });
  if (!onRequestTest) {
    setErrorState({
      message: 'خدمة الفحص الشرعي غير متاحة حالياً.',
      code: 'forensic_unavailable',
      testId,
    });
    return false;
  }
  if (loadingId) return false;

  setLoadingId(testId);
  setErrorState(null);
  try {
    await runForensicRequestWithTimeout(onRequestTest, testId);
    setConfirmTestId(null);
    return true;
  } catch (err) {
    const errWithCode = err as { code?: string } | null;
    const code =
      typeof errWithCode?.code === 'string' && errWithCode.code.trim()
        ? errWithCode.code.trim()
        : 'forensic_failed';
    setErrorState({
      message: err instanceof Error ? err.message : 'تعذر طلب الفحص الشرعي.',
      code,
      testId,
    });
    return false;
  } finally {
    setLoadingId(null);
  }
}

export const ForensicPanel: React.FC<ForensicPanelProps> = ({
  forensic,
  suspectCount,
  requests,
  remainingBudget,
  canRequest,
  isHydrating = false,
  turnHolderName = null,
  localTurnIndex = 0,
  readOnly = false,
  onRequestTest,
}) => {
  const [confirmTestId, setConfirmTestId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<ForensicErrorState | null>(null);

  const maxCap = getMaxForensicRequests(suspectCount);
  const remainingCap = Math.max(0, maxCap - requests.length);
  const requestedMap = new Map(requests.map((r) => [r.testId, r]));

  const handleConfirm = async (testId: string) => {
    await executeForensicConfirm({
      testId,
      canRequest,
      loadingId,
      localTurnIndex,
      onRequestTest,
      setLoadingId,
      setErrorState,
      setConfirmTestId,
    });
  };

  return (
    <div className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/80 p-4 sm:p-5">
      {/* Baseline Report */}
      <div className="rounded-2xl border border-amber-500/30 bg-slate-950/85 p-4 text-xs">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-black text-amber-300">
            <Microscope className="h-4 w-4" />
            <span>تقرير الطب الشرعي المبدئي — {forensic.baseline.examinerName}</span>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[10px] font-bold text-slate-300">
            <Clock className="h-3 w-3 text-amber-400" />
            نافذة الوفاة: {forensic.baseline.timeOfDeath.from} – {forensic.baseline.timeOfDeath.to}
          </span>
        </div>

        <p className="mb-2 font-bold text-white">
          السبب المبدئي: <span className="font-normal text-slate-200">{forensic.baseline.causeOfDeath}</span>
        </p>

        {forensic.baseline.injuries.length > 0 && (
          <div className="mb-2 space-y-1">
            <div className="font-bold text-slate-300">الإصابات والمعاينة:</div>
            {forensic.baseline.injuries.map((inj) => (
              <div key={inj.id} className="text-slate-300">
                • <span className="font-semibold text-white">{inj.location}:</span> {inj.description}
              </div>
            ))}
          </div>
        )}

        {forensic.baseline.labNotes.length > 0 && (
          <div className="mb-2 space-y-1">
            <div className="font-bold text-slate-300">ملاحظات المعمل الأولية:</div>
            {forensic.baseline.labNotes.map((lab) => (
              <div key={lab.id} className="text-slate-300">
                • <span className="font-semibold text-white">{lab.sample}:</span> {lab.finding}{' '}
                <span className="text-slate-400">({lab.limitation})</span>
              </div>
            ))}
          </div>
        )}

        <div className="mt-2 rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-400">
          <span className="font-bold text-slate-300">حدود التقرير: </span>
          {forensic.baseline.limitations}
        </div>
      </div>

      {/* Requested Results */}
      {requests.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-black text-emerald-300">
            نتايج المعمل المطلوبة ({requests.length}/{maxCap})
          </div>
          {requests.map((req) => {
            const testMeta = forensic.tests.find((t) => t.id === req.testId);
            return (
              <div
                key={req.testId}
                className="rounded-2xl border border-emerald-500/35 bg-emerald-950/20 p-3.5 text-xs"
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-black text-white">{testMeta?.titleAr ?? req.testId}</span>
                  <span className="text-[10px] text-emerald-300">طلبها: {req.requestedByName}</span>
                </div>
                <p className="leading-relaxed text-slate-200">{req.resultAr}</p>
              </div>
            );
          })}
        </div>
      )}

      {/* Available Lab Tests */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5 font-black text-white">
            <FlaskConical className="h-4 w-4 text-amber-400" />
            <span>فحوصات المعمل المتاحة</span>
          </span>
          <span className="text-[11px] font-bold text-amber-300">
            متبقي {remainingCap} من {maxCap} فحوصات
          </span>
        </div>

        {errorState && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs font-bold text-red-200"
          >
            <div>
              <p>{errorState.message}</p>
              <p className="mt-0.5 font-mono text-[10px] text-red-300/80">
                code: {errorState.code}
              </p>
            </div>
            {errorState.testId && !readOnly && (
              <button
                type="button"
                disabled={Boolean(loadingId)}
                onClick={() => void handleConfirm(errorState.testId!)}
                className="rounded-lg border border-red-400/50 bg-red-500/25 px-2.5 py-1 text-[11px] font-black text-red-100 hover:bg-red-500/35 disabled:opacity-50"
              >
                إعادة المحاولة
              </button>
            )}
          </div>
        )}

        <div className="grid gap-2.5 sm:grid-cols-2">
          {forensic.tests.map((test) => {
            const already = requestedMap.has(test.id);
            const cost = Math.max(1, test.questionCost || 2);
            const disabledReason = resolveForensicDisabledReason({
              isHydrating,
              canRequest,
              turnHolderName,
              remainingBudget,
              cost,
              remainingCap,
            });
            const affordable = disabledReason === null;
            return (
              <div
                key={test.id}
                className={`rounded-2xl border p-3 text-xs ${
                  already
                    ? 'border-emerald-500/30 bg-emerald-950/10 opacity-75'
                    : 'border-slate-800 bg-slate-950/75'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-black text-white">{test.titleAr}</span>
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                    التكلفة: {cost} أسئلة
                  </span>
                </div>
                <p className="mb-2.5 text-[11px] text-slate-400">{test.descriptionAr}</p>

                {!readOnly && !already && (
                  <>
                    {confirmTestId === test.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!affordable || loadingId === test.id}
                          onClick={() => void handleConfirm(test.id)}
                          className="ebi-btn-amber rounded-xl bg-amber-500 px-3 py-1.5 text-[11px] font-black text-slate-950 disabled:opacity-50"
                        >
                          {loadingId === test.id ? 'جاري الفحص...' : `تأكيد (-${cost} أسئلة)`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmTestId(null)}
                          className="rounded-xl border border-slate-700 px-2.5 py-1.5 text-[11px] font-bold text-slate-300"
                        >
                          تراجع
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!affordable}
                        onClick={() => setConfirmTestId(test.id)}
                        className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {!affordable && <Lock className="h-3 w-3" />}
                        <span>اطلب الفحص</span>
                      </button>
                    )}
                    {disabledReason && (
                      <p
                        data-testid={`forensic-disabled-reason-${test.id}`}
                        className="mt-1.5 text-[11px] font-semibold text-amber-300/85"
                      >
                        {disabledReason}
                      </p>
                    )}
                  </>
                )}
                {already && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-300">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    تم استلام النتيجة
                  </span>
                )}
                {errorState && errorState.testId === test.id && (
                  <div
                    role="alert"
                    data-testid={`forensic-card-error-${test.id}`}
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-950/60 px-2.5 py-1.5 text-[11px] font-bold text-red-200"
                  >
                    <span>
                      {errorState.message} ({errorState.code})
                    </span>
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={Boolean(loadingId)}
                        onClick={() => void handleConfirm(test.id)}
                        className="rounded border border-red-400/50 bg-red-500/25 px-2 py-0.5 text-[10px] font-black text-red-100 hover:bg-red-500/35"
                      >
                        إعادة المحاولة
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
