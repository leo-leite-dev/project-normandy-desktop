export const LOCAL_MIRROR_AUTONOMY_INTERVAL_OPTIONS_MINUTES = [30, 60, 120, 360] as const;
export const LOCAL_MIRROR_AUTONOMY_ATTEMPT_OPTIONS = [1, 3, 5] as const;
export const DEFAULT_LOCAL_MIRROR_AUTONOMY_INTERVAL_MINUTES = 60;
export const DEFAULT_LOCAL_MIRROR_AUTONOMY_MAX_ATTEMPTS = 3;

interface SchedulerOptions {
  intervalMs: number;
  maxAttempts: number;
  getAttemptCount: () => number;
  recordAttempt: () => number;
  canRun: () => boolean;
  runAttempt: (attempt: number, maxAttempts: number) => Promise<void>;
  onError: (error: unknown, attempt: number) => void;
  onLimitReached: () => void;
}

export function startLocalMirrorAutonomyScheduler(options: SchedulerOptions): () => void {
  if (!Number.isFinite(options.intervalMs) || options.intervalMs < 1
    || !Number.isInteger(options.maxAttempts) || options.maxAttempts < 1) {
    throw new Error('A agenda local do Espelho requer intervalo e limite de tentativas válidos.');
  }

  let stopped = false;
  let running = false;
  let limitReported = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const reportLimit = () => {
    if (limitReported) return;
    limitReported = true;
    options.onLimitReached();
  };

  const scheduleNext = () => {
    if (stopped) return;
    if (options.getAttemptCount() >= options.maxAttempts) {
      reportLimit();
      return;
    }
    timer = setTimeout(() => { void runScheduledAttempt(); }, options.intervalMs);
  };

  const runScheduledAttempt = async () => {
    timer = null;
    if (stopped) return;
    if (options.getAttemptCount() >= options.maxAttempts) {
      reportLimit();
      return;
    }
    if (running || !options.canRun()) {
      scheduleNext();
      return;
    }

    running = true;
    const attempt = options.recordAttempt();
    try {
      await options.runAttempt(attempt, options.maxAttempts);
    } catch (error) {
      options.onError(error, attempt);
    } finally {
      running = false;
    }

    if (options.getAttemptCount() >= options.maxAttempts) reportLimit();
    else scheduleNext();
  };

  scheduleNext();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}
