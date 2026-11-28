import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from './async-timeout';

describe('withTimeout', () => {
  afterEach(() => vi.useRealTimers());

  it('rejects a stalled operation at the deadline and clears its timer', async () => {
    vi.useFakeTimers();
    const operation = withTimeout(new Promise<never>(() => undefined), 120, 'IPC suspenso.');
    const rejection = expect(operation).rejects.toThrow('IPC suspenso.');
    await vi.advanceTimersByTimeAsync(120);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns successful results without waiting for the deadline', async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve('ok'), 120, 'timeout')).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
  });
});
