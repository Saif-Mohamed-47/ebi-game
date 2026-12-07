import { USER_MESSAGES } from '@/lib/errors/user-messages';
import { buildRoomStateRev, type RoomStateRev } from '@/lib/room-state';
import type { RoomState } from '@/types/game';

export const BOOTSTRAP_TIMEOUT_MS = 8_000;
export const START_VOTING_TIMEOUT_MS = 8_000;
export const MUTATE_ROOM_TIMEOUT_MS = 15_000;

export async function bootstrapWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number = BOOTSTRAP_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('تعذر تحميل الغرفة خلال 8 ثواني.'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface MutateRoomResult {
  ok: boolean;
  status: number;
  code: string;
  room?: RoomState;
  serverNow?: number;
  stateRev?: RoomStateRev;
  errorMessage?: string;
  attempts: number;
}

export async function mutateRoomRequest(params: {
  action: string;
  code: string;
  token: string;
  room: RoomState | null;
  payload?: Record<string, unknown>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  onApplyServerRoom?: (serverRoom: RoomState) => void;
  onSyncFromServer?: () => Promise<RoomState | null>;
}): Promise<MutateRoomResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const timeoutMs = params.timeoutMs ?? MUTATE_ROOM_TIMEOUT_MS;
  const clientMutationId =
    typeof params.payload?.clientMutationId === 'string' &&
    params.payload.clientMutationId.trim().length > 0
      ? params.payload.clientMutationId.trim()
      : crypto.randomUUID();
  let currentRoom = params.room;
  let attempts = 0;
  let storeWriteRetried = false;
  let staleConflictRetried = false;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    attempts = attempt + 1;
    const rev = currentRoom ? buildRoomStateRev(currentRoom) : undefined;
    const bodyObj: Record<string, unknown> = {
      action: params.action,
      code: params.code,
      roomToken: params.token,
      clientMutationId,
      ...(rev
        ? {
            expectedTurnIndex: rev.turnIndex,
            expectedQuestionsUsed: rev.usedQuestions,
            stateRev: rev,
          }
        : {}),
      ...(params.payload ?? {}),
    };

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl('/api/rooms', {
        method: 'POST',
        signal: ac.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(params.token ? { 'x-ebi-room-token': params.token } : {}),
        },
        body: JSON.stringify(bodyObj),
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        status: isAbort ? 408 : 0,
        code: isAbort ? 'timeout' : 'network',
        errorMessage: isAbort
          ? 'انتهت مهلة الطلب، جرّب تاني.'
          : 'تعذر الاتصال بالسيرفر.',
        attempts,
      };
    } finally {
      clearTimeout(timer);
    }

    const contentType = res.headers?.get?.('content-type') ?? 'application/json';
    const isJson = contentType.toLowerCase().includes('application/json');
    const json = isJson
      ? ((await res.json().catch(() => null)) as {
          ok?: boolean;
          code?: string;
          error?: string;
          messageAr?: string;
          serverNow?: number;
          stateRev?: RoomStateRev;
          room?: RoomState;
        } | null)
      : null;

    const errCode = json?.code || json?.error || `http_${res.status}`;
    if (res.status === 503 && json?.code === 'store_write_failed') {
      if (!storeWriteRetried) {
        storeWriteRetried = true;
        await new Promise((r) => setTimeout(r, 1_200));
        continue;
      }
      return {
        ok: false,
        status: 503,
        code: 'store_write_failed',
        serverNow: json?.serverNow,
        stateRev: json?.stateRev,
        errorMessage: USER_MESSAGES.store_write_retry_failed,
        attempts,
      };
    }
    const isStaleConflict =
      res.status === 409 &&
      (errCode === 'stale_room' || errCode === 'turn_changed');

    if (isStaleConflict) {
      if (json?.room) {
        currentRoom = json.room;
        params.onApplyServerRoom?.(json.room);
      } else if (params.onSyncFromServer) {
        const synced = await params.onSyncFromServer();
        if (synced) {
          currentRoom = synced;
          params.onApplyServerRoom?.(synced);
        }
      }

      if (!staleConflictRetried) {
        staleConflictRetried = true;
        continue;
      }

      return {
        ok: false,
        status: 409,
        code: errCode,
        room: json?.room ?? currentRoom ?? undefined,
        serverNow: json?.serverNow,
        stateRev: json?.stateRev,
        errorMessage: 'الحالة اتزامنت، جرّب تاني',
        attempts,
      };
    }

    if (!res.ok || !json?.ok || !json.room) {
      if (json?.room) {
        params.onApplyServerRoom?.(json.room);
      }
      return {
        ok: false,
        status: res.status,
        code: errCode,
        room: json?.room,
        serverNow: json?.serverNow,
        stateRev: json?.stateRev,
        errorMessage:
          json?.messageAr || json?.error || 'تعذر تنفيذ الإجراء على السيرفر.',
        attempts,
      };
    }

    params.onApplyServerRoom?.(json.room);
    return {
      ok: true,
      status: res.status,
      code: 'ok',
      room: json.room,
      serverNow: json.serverNow,
      stateRev: json.stateRev,
      attempts,
    };
  }

  return {
    ok: false,
    status: 409,
    code: 'stale_room',
    errorMessage: 'الحالة اتزامنت، جرّب تاني',
    attempts,
  };
}

export interface StartVotingResult {
  ok: boolean;
  room?: RoomState;
  serverNow?: number;
  errorMessage?: string;
}

export async function submitStartVotingToServer(params: {
  code: string;
  votingRoom: RoomState;
  token: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<StartVotingResult> {
  const res = await mutateRoomRequest({
    action: 'start_voting',
    code: params.code,
    token: params.token,
    room: params.votingRoom,
    payload: { room: params.votingRoom },
    fetchFn: params.fetchFn,
    timeoutMs: params.timeoutMs ?? START_VOTING_TIMEOUT_MS,
  });
  return {
    ok: res.ok,
    room: res.room,
    serverNow: res.serverNow,
    errorMessage: res.errorMessage,
  };
}

export async function advancePhaseOnServer(params: {
  code: string;
  phase: RoomState['phase'];
  room: RoomState;
  token: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<StartVotingResult> {
  const res = await mutateRoomRequest({
    action: 'advance_phase',
    code: params.code,
    token: params.token,
    room: params.room,
    payload: {
      phase: params.phase,
      caseId: params.room.activeCase?.id,
      caseSeal: params.room.caseSeal,
      room: params.room,
    },
    fetchFn: params.fetchFn,
    timeoutMs: params.timeoutMs ?? START_VOTING_TIMEOUT_MS,
  });
  return {
    ok: res.ok,
    room: res.room,
    serverNow: res.serverNow,
    errorMessage: res.errorMessage,
  };
}
