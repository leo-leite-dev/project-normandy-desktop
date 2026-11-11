import { afterEach, describe, expect, it, vi } from 'vitest';
import { startLocalMirrorAutonomyScheduler } from './local-mirror-autonomy-scheduler';

describe('agenda da iniciativa local do Espelho', () => {
  afterEach(() => vi.useRealTimers());

  it('aguarda o intervalo, limita tentativas por sessão e encerra a agenda ao atingir o limite', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const runAttempt = vi.fn().mockResolvedValue(undefined);
    const onLimitReached = vi.fn();
    const stop = startLocalMirrorAutonomyScheduler({
      intervalMs: 100,
      maxAttempts: 2,
      getAttemptCount: () => attempts,
      recordAttempt: () => ++attempts,
      canRun: () => true,
      runAttempt,
      onError: vi.fn(),
      onLimitReached,
    });

    expect(runAttempt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(99);
    expect(runAttempt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(runAttempt).toHaveBeenNthCalledWith(1, 1, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(runAttempt).toHaveBeenNthCalledWith(2, 2, 2);
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runAttempt).toHaveBeenCalledTimes(2);
    stop();
  });

  it('adia uma tentativa enquanto o aplicativo está ocupado e cancela o próximo timer ao parar', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let available = false;
    const runAttempt = vi.fn().mockResolvedValue(undefined);
    const stop = startLocalMirrorAutonomyScheduler({
      intervalMs: 100,
      maxAttempts: 3,
      getAttemptCount: () => attempts,
      recordAttempt: () => ++attempts,
      canRun: () => available,
      runAttempt,
      onError: vi.fn(),
      onLimitReached: vi.fn(),
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(attempts).toBe(0);
    available = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(runAttempt).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runAttempt).toHaveBeenCalledTimes(1);
  });

  it('relata falha real do ciclo e conta a tentativa sem iniciar ciclos sobrepostos', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let release: (() => void) | undefined;
    const onError = vi.fn();
    const runAttempt = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { release = () => reject(new Error('Qwen indisponível')); }))
      .mockResolvedValue(undefined);
    const stop = startLocalMirrorAutonomyScheduler({
      intervalMs: 50,
      maxAttempts: 3,
      getAttemptCount: () => attempts,
      recordAttempt: () => ++attempts,
      canRun: () => true,
      runAttempt,
      onError,
      onLimitReached: vi.fn(),
    });

    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(500);
    expect(runAttempt).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(50);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 1);
    expect(runAttempt).toHaveBeenCalledTimes(2);
    stop();
  });
});
