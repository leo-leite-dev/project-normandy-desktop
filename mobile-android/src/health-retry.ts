const BASE_HEALTH_RETRY_MS = 5_000;
const MAX_HEALTH_RETRY_MS = 5 * 60_000;

function errorField(value: unknown, field: string): string {
  if (typeof value !== 'object' || value === null || !(field in value)) return '';
  return String((value as Record<string, unknown>)[field]);
}

export function healthRetryAfterMs(reason: unknown): number | null {
  const code = errorField(reason, 'code');
  if (code !== 'HEALTH_HTTP_429' && code !== 'BRIDGE_HTTP_429') return null;
  const message = reason instanceof Error ? reason.message : errorField(reason, 'message');
  const seconds = /Retry-After\s*=\s*(\d+)/i.exec(message)?.[1];
  const parsed = seconds ? Number(seconds) : 5;
  if (!Number.isFinite(parsed)) return 5_000;
  return Math.max(1_000, Math.min(MAX_HEALTH_RETRY_MS, parsed * 1_000));
}

export function healthRetryDelayMs(attempt: number, retryAfterMs: number | null = null): number {
  const boundedAttempt = Math.max(1, Math.min(9, Math.floor(attempt)));
  const exponential = Math.min(MAX_HEALTH_RETRY_MS, BASE_HEALTH_RETRY_MS * (2 ** (boundedAttempt - 1)));
  return Math.max(exponential, retryAfterMs ?? 0);
}

export const MIN_HEALTH_REQUEST_INTERVAL_MS = BASE_HEALTH_RETRY_MS;
