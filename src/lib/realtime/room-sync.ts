import type { RoomState } from '@/types/game';

export const BOOTSTRAP_TIMEOUT_MS = 8_000;
export const START_VOTING_TIMEOUT_MS = 8_000;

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
  const fetchImpl = params.fetchFn ?? fetch;
  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(),
    params.timeoutMs ?? START_VOTING_TIMEOUT_MS,
  );
  try {
    const res = await fetchImpl('/api/rooms', {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-ebi-room-token': params.token,
      },
      body: JSON.stringify({
        action: 'start_voting',
        code: params.code,
        roomToken: params.token,
        room: params.votingRoom,
      }),
    });
    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean;
      messageAr?: string;
      error?: string;
      serverNow?: number;
      room?: RoomState;
    } | null;
    if (!res.ok || !payload?.ok || !payload.room) {
      return {
        ok: false,
        serverNow: payload?.serverNow,
        errorMessage:
          payload?.messageAr || payload?.error || 'تعذر بدء التصويت على السيرفر.',
      };
    }
    return {
      ok: true,
      room: payload.room,
      serverNow: payload.serverNow,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      errorMessage: isAbort
        ? 'انتهت مهلة بدء التصويت، حاول تاني.'
        : 'تعذر الاتصال بالسيرفر لبدء التصويت.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function advancePhaseOnServer(params: {
  code: string;
  phase: RoomState['phase'];
  room: RoomState;
  token: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<StartVotingResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(),
    params.timeoutMs ?? START_VOTING_TIMEOUT_MS,
  );
  try {
    const res = await fetchImpl('/api/rooms', {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-ebi-room-token': params.token,
      },
      body: JSON.stringify({
        action: 'advance_phase',
        code: params.code,
        phase: params.phase,
        caseId: params.room.activeCase?.id,
        caseSeal: params.room.caseSeal,
        room: params.room,
        roomToken: params.token,
      }),
    });
    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean;
      messageAr?: string;
      error?: string;
      serverNow?: number;
      room?: RoomState;
    } | null;
    if (!res.ok || !payload?.ok || !payload.room) {
      return {
        ok: false,
        serverNow: payload?.serverNow,
        errorMessage:
          payload?.messageAr || payload?.error || 'تعذر مزامنة المرحلة على السيرفر.',
      };
    }
    return {
      ok: true,
      room: payload.room,
      serverNow: payload.serverNow,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      errorMessage: isAbort
        ? 'انتهت مهلة مزامنة المرحلة، حاول تاني.'
        : 'تعذر الاتصال بالسيرفر لمزامنة المرحلة.',
    };
  } finally {
    clearTimeout(timer);
  }
}
