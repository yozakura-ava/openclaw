import { WorkerTaskError } from "../../infra/worker-task-pool.js";

/** Retry only transient worker-admission pressure within the caller's deadline. */
export async function retrySessionHistoryAdmission<T>(
  admit: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  let attempt = 0;
  while (true) {
    try {
      return await admit();
    } catch (error) {
      if ((error as { code?: unknown })?.code !== "overloaded") {
        throw error;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        throw new WorkerTaskError("worker task timed out", "timeout");
      }
      signal?.throwIfAborted();
      const delay = Math.min(
        remaining,
        Math.max(1, Math.min(1_000, 25 * 2 ** attempt) * (0.5 + Math.random())),
      );
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, delay);
        const onAbort = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          reject(signal?.reason);
        };
        timer.unref?.();
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      attempt++;
    }
  }
}
