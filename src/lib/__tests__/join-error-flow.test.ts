import { describe, expect, it } from 'vitest';
import {
  shouldRetryJoin,
  toJoinFailureFromResponse,
} from '@/lib/security/join-retry';

describe('Batch 1: join error flow & retry policy', () => {
  it('never retries on 404, 400, 403, or 429', () => {
    expect(shouldRetryJoin({ status: 404, retryable: false, attempt: 0 })).toBe(false);
    expect(shouldRetryJoin({ status: 404, retryable: true, attempt: 0 })).toBe(false);
    expect(shouldRetryJoin({ status: 400, attempt: 0 })).toBe(false);
    expect(shouldRetryJoin({ status: 403, attempt: 0 })).toBe(false);
    expect(shouldRetryJoin({ status: 429, retryable: true, attempt: 0 })).toBe(false);
  });

  it('retries once on 503 or network null when attempt=0 and stops at maxAttempts=2', () => {
    expect(shouldRetryJoin({ status: 503, retryable: true, attempt: 0 })).toBe(true);
    expect(shouldRetryJoin({ status: 503, retryable: true, attempt: 1, maxAttempts: 2 })).toBe(false);
    expect(shouldRetryJoin({ status: null, attempt: 0 })).toBe(true);
    expect(shouldRetryJoin({ status: null, attempt: 1, maxAttempts: 2 })).toBe(false);
  });

  it('toJoinFailureFromResponse handles incomplete 404 without inventing requestId or leaking raw stack', () => {
    const f404 = toJoinFailureFromResponse({ status: 404, payload: null });
    expect(f404.code).toBe('not_found');
    expect(f404.retryable).toBe(false);
    expect(f404.requestId).toBeUndefined();
    expect(f404.messageAr).toContain('الغرفة');

    const fServer = toJoinFailureFromResponse({
      status: 503,
      payload: {
        code: 'internal',
        messageAr: 'الخادم مشغول حالياً.',
        requestId: 'req-abc-123',
        retryable: true,
      },
    });
    expect(fServer).toEqual({
      code: 'internal',
      messageAr: 'الخادم مشغول حالياً.',
      requestId: 'req-abc-123',
      retryable: true,
    });

    const fTechError = toJoinFailureFromResponse({
      status: 500,
      payload: { error: 'TypeError: cannot read x at foo (bar.ts:1)' },
    });
    expect(fTechError.messageAr).not.toContain('TypeError');
  });
});
