import { describe, expect, it } from 'vitest';
import {
  buildSimulatedDataAttr,
  parseRoomSimParams,
  resolveRoomSimAccess,
} from '@/lib/realtime/room-sim';

describe('F9 Batch 3: host-scoped live simulation helpers', () => {
  it('parseRoomSimParams accepts valid bootstrap, capacity, and store_write params and rejects invalid values', () => {
    expect(
      parseRoomSimParams(
        '?sim=bootstrap&simReason=network&simAttempt=3&simTok=tok123',
      ),
    ).toEqual({
      sim: 'bootstrap',
      simReason: 'network',
      simAttempt: 3,
      simTok: 'tok123',
    });

    expect(
      parseRoomSimParams(
        '?sim=capacity&simCapacity=room_budget_exhausted&simTok=tok123',
      ),
    ).toEqual({
      sim: 'capacity',
      simCapacity: 'room_budget_exhausted',
      simTok: 'tok123',
    });

    expect(parseRoomSimParams('?sim=store_write&simTok=tok123')).toEqual({
      sim: 'store_write',
      simTok: 'tok123',
    });

    expect(parseRoomSimParams('')).toBeNull();
    expect(parseRoomSimParams('?sim=foo')).toBeNull();
    expect(parseRoomSimParams('?sim=bootstrap&simReason=whatever')).toBeNull();
    expect(parseRoomSimParams('?sim=bootstrap&simAttempt=9')).toBeNull();
    expect(parseRoomSimParams('?sim=capacity&simCapacity=quota_fallback')).toBeNull();
    expect(parseRoomSimParams('?sim=capacity')).toBeNull();
  });

  it('resolveRoomSimAccess returns true only for 200 + role=host + hostTokenValid=true', () => {
    expect(
      resolveRoomSimAccess({
        sessionStatus: 200,
        role: 'host',
        hostTokenValid: true,
      }),
    ).toBe(true);
    expect(
      resolveRoomSimAccess({
        sessionStatus: 200,
        role: 'guest',
        hostTokenValid: false,
      }),
    ).toBe(false);
    expect(
      resolveRoomSimAccess({
        sessionStatus: 200,
        hostTokenValid: true,
      }),
    ).toBe(false);
    expect(
      resolveRoomSimAccess({
        sessionStatus: 401,
        role: 'host',
        hostTokenValid: true,
      }),
    ).toBe(false);
  });

  it('buildSimulatedDataAttr emits data-simulated="1" only when simulated=true', () => {
    expect(buildSimulatedDataAttr(true)).toEqual({ 'data-simulated': '1' });
    expect(buildSimulatedDataAttr(false)).toEqual({});
    expect(buildSimulatedDataAttr(undefined)).toEqual({});
  });
});
