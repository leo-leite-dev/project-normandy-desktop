export interface SingleFlightRequest<T> {
  run: (request: () => Promise<T>) => Promise<T>;
  pending: () => boolean;
}

export function startHealthPolling(
  check: (showChecking: boolean, startIfMissing: boolean) => Promise<void>,
  timers: Pick<typeof globalThis, 'setInterval' | 'clearInterval'> = globalThis,
  intervalMs = 15_000,
): () => void {
  let active = true;
  let checking = false;
  const refresh = async (showChecking: boolean) => {
    if (!active || checking) return;
    checking = true;
    try { await check(showChecking, showChecking); }
    finally { checking = false; }
  };
  void refresh(true);
  const timer = timers.setInterval(() => { void refresh(false); }, intervalMs);
  return () => {
    active = false;
    timers.clearInterval(timer);
  };
}

export function createSingleFlightRequest<T>(): SingleFlightRequest<T> {
  let inFlight: Promise<T> | null = null;
  return {
    run: (request) => {
      if (inFlight) return inFlight;
      const current = Promise.resolve().then(request);
      inFlight = current;
      void current.then(
        () => { if (inFlight === current) inFlight = null; },
        () => { if (inFlight === current) inFlight = null; },
      );
      return current;
    },
    pending: () => inFlight !== null,
  };
}
