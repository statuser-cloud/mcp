import { describe, expect, it } from 'vitest';
import { AuthFailureLimiter } from '../src/http/auth-failure-limiter.js';

describe('AuthFailureLimiter', () => {
  it('blocks only after reaching maxFailures and computes retryAfter in seconds', () => {
    const limiter = new AuthFailureLimiter(3, 60_000);
    const t0 = 1_000_000;

    limiter.recordFailure('1.2.3.4', t0);
    expect(limiter.retryAfter('1.2.3.4', t0)).toBeNull();

    limiter.recordFailure('1.2.3.4', t0 + 100);
    expect(limiter.retryAfter('1.2.3.4', t0 + 100)).toBeNull();

    limiter.recordFailure('1.2.3.4', t0 + 200);
    expect(limiter.retryAfter('1.2.3.4', t0 + 500)).toBe(60);
    expect(limiter.retryAfter('1.2.3.4', t0 + 59_500)).toBe(1);
  });

  it('expires the window and resets count on the next failure', () => {
    const limiter = new AuthFailureLimiter(2, 10_000);
    const t0 = 5_000;

    limiter.recordFailure('1.2.3.4', t0);
    limiter.recordFailure('1.2.3.4', t0 + 1000);
    expect(limiter.retryAfter('1.2.3.4', t0 + 9999)).toBe(1);

    expect(limiter.retryAfter('1.2.3.4', t0 + 10_000)).toBeNull();
    limiter.recordFailure('1.2.3.4', t0 + 10_000);
    expect(limiter.retryAfter('1.2.3.4', t0 + 10_001)).toBeNull();
  });

  it('is disabled when maxFailures <= 0', () => {
    const limiter = new AuthFailureLimiter(0, 60_000);
    limiter.recordFailure('1.2.3.4', 100);
    expect(limiter.retryAfter('1.2.3.4', 100)).toBeNull();
  });

  it('prunes expired entries at maxEntries and fails open if still full', () => {
    const limiter = new AuthFailureLimiter(2, 1000, 2);
    limiter.recordFailure('ip-1', 0);
    limiter.recordFailure('ip-2', 500);
    // At t=1100, ip-1 expired while ip-2 is still active; pruning frees space.
    limiter.recordFailure('ip-3', 1100);
    limiter.recordFailure('ip-2', 1100);
    expect(limiter.retryAfter('ip-2', 1100)).toBe(1);

    // Now both ip-2 and ip-3 are active (size == 2); recording ip-4 clears map (fail-open).
    limiter.recordFailure('ip-4', 1200);
    expect(limiter.retryAfter('ip-2', 1200)).toBeNull();
  });
});
