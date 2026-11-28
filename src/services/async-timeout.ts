export function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  // This bounds the caller's wait; the underlying IPC/fetch is not cancellable and may still complete.
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = globalThis.setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timer !== undefined) globalThis.clearTimeout(timer);
  });
}
