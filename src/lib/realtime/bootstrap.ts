import type { RoomState } from '@/types/game';

export type BootstrapSource = 'server' | 'snapshot' | 'rejoin' | 'blocked';

export const BOOTSTRAP_RETRY_BACKOFFS_MS = [
  1_000,
  2_000,
  4_000,
  8_000,
  8_000,
] as const;

export const HOST_TOKEN_LOST_MESSAGE_AR =
  'التوكن بتاعك ضاع. افتح غرفة جديدة، أو خلي لاعب تاني يفتح الغرفة ويكمّل.';

export type BootstrapFailureReason =
  | 'network'
  | 'server_5xx'
  | 'not_found'
  | 'host_token_lost'
  | 'rejected';

export function resolveBootstrapFailureReason(params: {
  status?: number | null;
  code?: string | null;
  error?: string | null;
  phase?: string | null;
}): BootstrapFailureReason {
  if (params.code === 'host_token_required') {
    return 'host_token_lost';
  }
  if (params.status === 404 || params.code === 'not_found') {
    return 'not_found';
  }
  if (params.status == null || params.code === 'network') {
    return 'network';
  }
  if (params.status >= 500) {
    return 'server_5xx';
  }
  return 'rejected';
}

export function describeBootstrapFailure(params: {
  reason: BootstrapFailureReason;
  code?: string | null;
  errorMessage?: string | null;
}): {
  titleAr: string;
  subtitleAr: string;
  autoRetry: boolean;
  showEnterCode: boolean;
} {
  switch (params.reason) {
    case 'network':
    case 'server_5xx':
      return {
        titleAr: 'تعذر تحميل الغرفة',
        subtitleAr: 'الاتصال بالسيرفر اتقطع',
        autoRetry: true,
        showEnterCode: true,
      };
    case 'not_found':
      return {
        titleAr: 'تعذر تحميل الغرفة',
        subtitleAr:
          'الكود غلط أو الغرفة اتقفلت. راجع الكود أو اطلب من المضيف كود جديد.',
        autoRetry: false,
        showEnterCode: true,
      };
    case 'host_token_lost':
      return {
        titleAr: 'تعذر تحميل الغرفة',
        subtitleAr: HOST_TOKEN_LOST_MESSAGE_AR,
        autoRetry: false,
        showEnterCode: true,
      };
    case 'rejected':
      return {
        titleAr: 'تعذر تحميل الغرفة',
        subtitleAr: params.errorMessage?.trim() || 'تعذر الانضمام للغرفة.',
        autoRetry: false,
        showEnterCode: true,
      };
  }
}

/**
 * Pure resolver deciding how `RoomLobby` bootstraps an existing room code.
 * Never fabricates a new lobby room when both server and snapshot are missing.
 */
export function resolveBootstrapSource(params: {
  serverRoom: RoomState | null;
  localEnvelope: { room: RoomState; savedAt: number } | null;
  hasToken: boolean;
  now: number;
  canRejoin?: boolean;
}): { source: BootstrapSource; room: RoomState | null } {
  void params.now;
  if (params.serverRoom) {
    return { source: 'server', room: params.serverRoom };
  }
  if (!params.hasToken && params.canRejoin) {
    return { source: 'rejoin', room: params.localEnvelope?.room ?? null };
  }
  if (params.localEnvelope?.room?.code) {
    return { source: 'snapshot', room: params.localEnvelope.room };
  }
  return { source: 'blocked', room: null };
}

export interface RejoinOutcome {
  kind:
    | 'joined'
    | 'host_token_lost'
    | 'not_found'
    | 'rejected'
    | 'retry_snapshot'
    | 'retry_blocked';
  messageAr: string;
}

/**
 * Classifies the outcome of a tokenless `POST /api/rooms { action: 'join' }` attempt.
 */
export function resolveRejoinOutcome(params: {
  status: number | null;
  code?: string | null;
  error?: string | null;
  hasLocalSnapshot: boolean;
}): RejoinOutcome {
  if (params.status === 200) {
    return { kind: 'joined', messageAr: '' };
  }
  if (params.code === 'host_token_required') {
    return {
      kind: 'host_token_lost',
      messageAr: HOST_TOKEN_LOST_MESSAGE_AR,
    };
  }
  if (params.status === 404 || params.code === 'not_found') {
    return {
      kind: 'not_found',
      messageAr: 'الغرفة غير موجودة أو انتهت صلاحيتها.',
    };
  }
  if (
    params.status !== null &&
    params.status >= 400 &&
    params.status < 500 &&
    params.status !== 429
  ) {
    return {
      kind: 'rejected',
      messageAr: params.error || 'تعذر الانضمام للغرفة.',
    };
  }
  if (params.hasLocalSnapshot) {
    return {
      kind: 'retry_snapshot',
      messageAr: 'جاري استرجاع الجلسة...',
    };
  }
  return {
    kind: 'retry_blocked',
    messageAr: 'تعذر الاتصال بالغرفة حالياً — جاري إعادة المحاولة تلقائياً...',
  };
}

/**
 * Determines whether the room UI should present the code entry / blocked recovery actions.
 */
export function shouldShowCodeEntry(params: {
  hasRoom: boolean;
  source: BootstrapSource;
  joinFailed: boolean;
}): boolean {
  return !params.hasRoom && (params.source === 'blocked' || params.joinFailed);
}

export type BootstrapTerminal = 'loading' | 'retrying' | 'blocked';

/**
 * Resolves the terminal UI state for room bootstrap so loading never spins forever.
 */
export function resolveBootstrapTerminalState(p: {
  hasRoom: boolean;
  retriesLeft: number;
  joinFailed: boolean;
  hostLost: boolean;
  attemptCount?: number;
}): BootstrapTerminal {
  if (p.hasRoom || p.hostLost) return 'loading';
  if (p.joinFailed || p.retriesLeft <= 0) return 'blocked';
  if (typeof p.attemptCount === 'number' && p.attemptCount > 0) {
    return 'retrying';
  }
  return 'loading';
}

export interface BootstrapAttemptDescription {
  attemptLabelAr: string;
  showAutoRetry: boolean;
  nextDelayMs: number | null;
}

/**
 * Pure formatter for bootstrap attempt count & next auto-retry delay.
 */
export function describeBootstrapAttempt(p: {
  attempt: number;
  max?: number;
  terminal: BootstrapTerminal;
  autoRetry?: boolean;
}): BootstrapAttemptDescription {
  const max = p.max ?? BOOTSTRAP_RETRY_BACKOFFS_MS.length;
  const clamped = Math.max(0, Math.min(p.attempt, max));
  if (clamped <= 0) {
    return {
      attemptLabelAr: '',
      showAutoRetry: false,
      nextDelayMs: null,
    };
  }
  const attemptLabelAr = `محاولة ${clamped} من ${max}`;
  if (clamped >= max || p.terminal === 'blocked' || p.autoRetry === false) {
    return {
      attemptLabelAr,
      showAutoRetry: false,
      nextDelayMs: null,
    };
  }
  const nextDelayMs = BOOTSTRAP_RETRY_BACKOFFS_MS[clamped - 1] ?? null;
  return {
    attemptLabelAr,
    showAutoRetry: nextDelayMs !== null,
    nextDelayMs,
  };
}
