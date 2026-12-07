import { after } from 'next/server';
import { decideCaseAcceptance } from '@/lib/cases/case-acceptance';
import { planCaseGenBudget } from '@/lib/cases/case-budget';
import {
  classifyVerifierFailure,
  verifyCaseWithAi,
  type LlmCaller,
} from '@/lib/cases/case-engine';
import { clampSuspectCount } from '@/lib/difficulty';
import { callLlmJson, getAvailableProviders } from '@/lib/llm/provider';
import { withRoomLock } from '@/lib/security/room-lock';
import { getStoredRoom, setStoredRoom } from '@/lib/security/room-store';
import { unsealCaseForServer } from '@/lib/security/server-vault';
import type { VerificationSource } from '@/types/cases';

export type AsyncVerificationOutcome =
  | 'accepted'
  | 'rejected'
  | 'no_verifier'
  | 'deadline'
  | 'provider_error';

export function resolveAsyncVerificationUpdate(params: {
  roomCaseId?: string | null;
  caseId: string;
  currentSource?: VerificationSource | null;
  outcome: AsyncVerificationOutcome;
}): {
  apply: boolean;
  nextSource?: VerificationSource;
  verifiedByAi?: boolean;
} {
  if (
    !params.roomCaseId ||
    params.roomCaseId !== params.caseId ||
    params.currentSource !== 'pending'
  ) {
    return { apply: false };
  }
  switch (params.outcome) {
    case 'accepted':
      return { apply: true, nextSource: 'generated', verifiedByAi: true };
    case 'rejected':
      return {
        apply: true,
        nextSource: 'verifier_rejected',
        verifiedByAi: false,
      };
    case 'no_verifier':
    case 'provider_error':
      return {
        apply: true,
        nextSource: 'verifier_unavailable',
        verifiedByAi: false,
      };
    case 'deadline':
      return {
        apply: true,
        nextSource: 'verifier_skipped_deadline',
        verifiedByAi: false,
      };
  }
}

export async function runServedCaseVerification(params: {
  roomCode: string;
  caseId: string;
  llmCaller?: LlmCaller;
  deadlineAt?: number;
}): Promise<{
  applied: boolean;
  reason?: string;
  verificationSource?: VerificationSource;
  verifiedByAi?: boolean;
}> {
  const startNow = Date.now();
  const initial = await getStoredRoom(params.roomCode, startNow);
  if (!initial || initial.room.activeCase?.id !== params.caseId) {
    return { applied: false, reason: 'case_changed' };
  }
  if (
    initial.room.activeCase.generationMeta.caseGen?.verificationSource !==
    'pending'
  ) {
    return { applied: false, reason: 'not_pending' };
  }

  const unsealed = unsealCaseForServer({
    caseSeal: initial.room.caseSeal,
    roomCode: params.roomCode,
    caseId: params.caseId,
    now: startNow,
  });
  if (!unsealed) {
    return { applied: false, reason: 'unseal_failed' };
  }

  const suspectCount = clampSuspectCount(unsealed.suspects.length);
  const budget = planCaseGenBudget(suspectCount);
  const deadlineAt = params.deadlineAt ?? Date.now() + budget.deadlineMs;
  const providersAvailable =
    Boolean(params.llmCaller) || getAvailableProviders().length > 0;

  let outcome: AsyncVerificationOutcome = 'no_verifier';
  let verifierRan = false;
  let verifyMs = 0;
  let verifierConclusion = '';

  if (!providersAvailable) {
    outcome = 'no_verifier';
  } else if (deadlineAt - Date.now() < budget.minVerifierMs) {
    outcome = 'deadline';
  } else {
    const llmCaller = params.llmCaller ?? callLlmJson;
    const verTimeoutMs = Math.max(
      1_000,
      Math.min(budget.verifierCapMs, deadlineAt - Date.now() - 500),
    );
    const verStart = Date.now();
    try {
      const verdict = await verifyCaseWithAi(unsealed, llmCaller, verTimeoutMs, {
        deadlineAt,
      });
      verifyMs = Math.max(1, Date.now() - verStart);
      verifierRan = true;
      const acceptance = decideCaseAcceptance({
        verdict,
        candidate: unsealed,
        attempt: 1,
      });
      if (acceptance.accepted) {
        outcome = 'accepted';
        verifierConclusion =
          verdict.reasoning?.trim() ||
          'تم فحص التناسق المنطقي للأدلة وحجج الغياب بنجاح.';
      } else {
        outcome = 'rejected';
        verifierConclusion = verdict.reasoning?.trim() || '';
      }
    } catch (err) {
      verifyMs = Math.max(1, Date.now() - verStart);
      verifierRan = false;
      const msg = err instanceof Error ? err.message : String(err);
      if (/timed out|timeout|deadline/i.test(msg)) {
        outcome = 'deadline';
      } else {
        const kind = classifyVerifierFailure(err);
        outcome = 'provider_error';
        console.warn('[EBI AsyncVerify] provider failure kind=%s', kind);
      }
    }
  }

  let result: {
    applied: boolean;
    reason?: string;
    verificationSource?: VerificationSource;
    verifiedByAi?: boolean;
  } = { applied: false, reason: 'not_pending' };

  await withRoomLock(params.roomCode, async () => {
    const now = Date.now();
    const latest = await getStoredRoom(params.roomCode, now);
    const active = latest?.room.activeCase;
    const decision = resolveAsyncVerificationUpdate({
      roomCaseId: active?.id,
      caseId: params.caseId,
      currentSource: active?.generationMeta.caseGen?.verificationSource,
      outcome,
    });
    if (!latest || !active || !decision.apply || !decision.nextSource) {
      result = {
        applied: false,
        reason: active?.id !== params.caseId ? 'case_changed' : 'not_pending',
      };
      return;
    }

    const prevCaseGen = active.generationMeta.caseGen!;
    const nextRoom = {
      ...latest.room,
      ...(verifierRan ? { consecutiveStructuralCount: 0 } : {}),
      activeCase: {
        ...active,
        generationMeta: {
          ...active.generationMeta,
          verifiedByAi: Boolean(decision.verifiedByAi),
          verifierConclusion,
          caseGen: {
            ...prevCaseGen,
            verificationSource: decision.nextSource,
            verifiedByAi: Boolean(decision.verifiedByAi),
            verifierRan,
            verifyMs,
          },
        },
      },
      updatedAt: Math.max(latest.room.updatedAt, now),
    };
    await setStoredRoom(
      params.roomCode,
      {
        ...latest,
        room: nextRoom,
        lastTouched: now,
      },
      now,
    );
    result = {
      applied: true,
      verificationSource: decision.nextSource,
      verifiedByAi: Boolean(decision.verifiedByAi),
    };
  });

  return result;
}

export function scheduleServedCaseVerification(params: {
  roomCode: string;
  caseId: string;
  requestId?: string;
}): void {
  try {
    after(() =>
      runServedCaseVerification({
        roomCode: params.roomCode,
        caseId: params.caseId,
      }),
    );
  } catch (err) {
    console.warn(
      '[EBI CaseGen][async-verify] after() unavailable:',
      err instanceof Error ? err.message : String(err),
    );
  }
}
