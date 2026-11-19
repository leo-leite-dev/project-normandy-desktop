import { describe, expect, it, vi } from 'vitest';
import { createSingleFlightRequest, startHealthPolling } from './connection-health';

describe('single-flight health checks', () => {
  it('shares a health request between StrictMode/effect retries and releases after settlement', async () => {
    const gate = createSingleFlightRequest<string>();
    let resolveRequest!: (value: string) => void;
    const request = vi.fn(() => new Promise<string>((resolve) => { resolveRequest = resolve; }));

    const first = gate.run(request);
    const duplicate = gate.run(request);
    expect(gate.pending()).toBe(true);
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);

    resolveRequest('healthy');
    await expect(Promise.all([first, duplicate])).resolves.toEqual(['healthy', 'healthy']);
    expect(gate.pending()).toBe(false);

    await expect(gate.run(async () => 'healthy-again')).resolves.toBe('healthy-again');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('releases the flight after a real health failure so the next check can retry', async () => {
    const gate = createSingleFlightRequest<void>();
    await expect(gate.run(async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(gate.pending()).toBe(false);
    await expect(gate.run(async () => undefined)).resolves.toBeUndefined();
  });

  it('uses one app-wide timer and prevents overlapping checks regardless of open-project count', async () => {
    vi.useFakeTimers();
    try {
      let openProjects = 1;
      let resolveCheck!: () => void;
      const check = vi.fn(() => new Promise<void>((resolve) => { resolveCheck = resolve; }));
      const stop = startHealthPolling(check, globalThis, 100);
      await Promise.resolve();
      expect(check).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenLastCalledWith(true, true);

      openProjects = 3;
      await vi.advanceTimersByTimeAsync(200);
      expect(openProjects).toBe(3);
      expect(check).toHaveBeenCalledTimes(1);

      resolveCheck();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(check).toHaveBeenCalledTimes(2);
      expect(check).toHaveBeenLastCalledWith(false, false);
      stop();
      await vi.advanceTimersByTimeAsync(500);
      expect(check).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
