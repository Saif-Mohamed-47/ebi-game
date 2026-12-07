import { USER_MESSAGES } from '@/lib/errors/user-messages';
import type { BootstrapFailureReason } from '@/lib/realtime/bootstrap';
import type { FallbackReasonCode } from '@/types/cases';

export type RoomSimKind = 'bootstrap' | 'capacity' | 'store_write';

export interface RoomSimRequest {
  sim: RoomSimKind;
  simReason?: BootstrapFailureReason;
  simAttempt?: number;
  simCapacity?: FallbackReasonCode;
  simTok?: string;
}

const VALID_SIM_KINDS = new Set<RoomSimKind>([
  'bootstrap',
  'capacity',
  'store_write',
]);

const VALID_BOOTSTRAP_REASONS = new Set<BootstrapFailureReason>([
  'network',
  'server_5xx',
  'not_found',
  'host_token_lost',
  'rejected',
]);

export function parseRoomSimParams(search: string): RoomSimRequest | null {
  if (!search) return null;
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(raw);
  const sim = params.get('sim') as RoomSimKind | null;
  if (!sim || !VALID_SIM_KINDS.has(sim)) {
    return null;
  }

  const simTok = params.get('simTok')?.trim() || undefined;

  if (sim === 'bootstrap') {
    const rawReason = params.get('simReason');
    const simReason: BootstrapFailureReason = rawReason
      ? (rawReason as BootstrapFailureReason)
      : 'network';
    if (!VALID_BOOTSTRAP_REASONS.has(simReason)) {
      return null;
    }
    const rawAttempt = params.get('simAttempt');
    let simAttempt: number | undefined;
    if (rawAttempt !== null && rawAttempt !== '') {
      const parsed = Number(rawAttempt);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
        return null;
      }
      simAttempt = parsed;
    }
    return {
      sim,
      simReason,
      ...(simAttempt !== undefined ? { simAttempt } : {}),
      ...(simTok ? { simTok } : {}),
    };
  }

  if (sim === 'capacity') {
    const rawCapacity = params.get('simCapacity');
    if (!rawCapacity || !(rawCapacity in USER_MESSAGES)) {
      return null;
    }
    return {
      sim,
      simCapacity: rawCapacity as FallbackReasonCode,
      ...(simTok ? { simTok } : {}),
    };
  }

  return {
    sim: 'store_write',
    ...(simTok ? { simTok } : {}),
  };
}

export function resolveRoomSimAccess(params: {
  sessionStatus: number | null;
  role?: string | null;
  hostTokenValid?: boolean | null;
}): boolean {
  return (
    params.sessionStatus === 200 &&
    params.role === 'host' &&
    params.hostTokenValid === true
  );
}

export function buildSimulatedDataAttr(
  simulated?: boolean,
): { 'data-simulated': '1' } | Record<string, never> {
  return simulated ? { 'data-simulated': '1' } : {};
}
