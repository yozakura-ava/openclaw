import { describe, expect, it } from "vitest";
import {
  wakeMediaGenerationTaskCompletionWithRetry,
  type MediaGenerationTaskHandle,
} from "./media-generate-background-shared.js";

// Regression tests for d12bf24b: a cron-run image_generate completion wake whose
// handoff is deterministically rejected (INVALID_REQUEST, "reserved for
// server-owned callers") surfaced as status "queued" to the retry loop. The
// queue-owned branch was exempt from the handoff deadline, so the wake retried
// forever (~2s cadence, 8.7k retries over 10.7h in production).

const handle = { runId: "d12bf24b-test-run" } as unknown as MediaGenerationTaskHandle;

const tinyBounds = {
  handoffTimeoutMs: 60_000,
  queuedTimeoutMs: 60_000,
  retryDelaysMs: [1, 1] as const,
};

describe("wakeMediaGenerationTaskCompletionWithRetry hard bounds", () => {
  it("terminates a permanently rejected (queued) completion wake instead of looping forever", async () => {
    // Cron-owned session media completion: every wake is rejected the same way,
    // which maps to status "queued" (queue-owned observation branch).
    let attempts = 0;
    const maxAttempts = 5;
    const startedAt = Date.now();
    await expect(
      wakeMediaGenerationTaskCompletionWithRetry({
        handle,
        wake: async () => {
          attempts += 1;
          return { status: "queued" as const };
        },
        boundsOverride: { ...tinyBounds, maxAttempts },
      }),
    ).rejects.toThrow(/retry cap exhausted/);
    // Bounded attempt count: no unbounded loop, and it finishes promptly.
    expect(attempts).toBe(maxAttempts);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it("is terminal and backoff-capped for a never-pending handoff under the handoff deadline", async () => {
    let attempts = 0;
    const startedAt = Date.now();
    await expect(
      wakeMediaGenerationTaskCompletionWithRetry({
        handle,
        wake: async () => {
          attempts += 1;
          return { status: "pending" as const };
        },
        boundsOverride: {
          handoffTimeoutMs: 120,
          maxAttempts: 100_000,
          retryDelaysMs: [10, 10] as const,
        },
      }),
    ).rejects.toThrow(/handoff deadline/);
    // Deadline bounds attempts even with a generous cap.
    expect(attempts).toBeLessThan(100_000);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it("bounds queue-owned observation by the queued window even with a huge attempt cap", async () => {
    const startedAt = Date.now();
    await expect(
      wakeMediaGenerationTaskCompletionWithRetry({
        handle,
        wake: async () => ({ status: "queued" as const }),
        boundsOverride: {
          handoffTimeoutMs: 60_000,
          queuedTimeoutMs: 150,
          maxAttempts: 100_000,
          retryDelaysMs: [10, 10] as const,
        },
      }),
    ).rejects.toThrow(/queued-observation window/);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it("still returns a successful outcome unchanged when delivery settles", async () => {
    let attempts = 0;
    const outcome = await wakeMediaGenerationTaskCompletionWithRetry({
      handle,
      wake: async () => {
        attempts += 1;
        return attempts < 2 ? { status: "pending" as const } : { status: "delivered" as const };
      },
      boundsOverride: { ...tinyBounds, maxAttempts: 5 },
    });
    expect(outcome).toEqual({ status: "delivered" });
  });

  it("never wakes again after the queue observation window expires", async () => {
    let attempts = 0;
    await expect(
      wakeMediaGenerationTaskCompletionWithRetry({
        handle,
        wake: async () => {
          attempts++;
          return { status: "queued" as const };
        },
        boundsOverride: { queuedTimeoutMs: 10, retryDelaysMs: [250] },
      }),
    ).rejects.toThrow(/queued-observation window/);
    expect(attempts).toBe(1);
  });

  it("runs the default bounds path when delivery settles immediately", async () => {
    // Production bounds are module-internal by design (unused-export ratchet is
    // hard-zero); their cap/deadline behavior is proven via the boundsOverride
    // seams above. This pins only that the no-override default path executes.
    const outcome = await wakeMediaGenerationTaskCompletionWithRetry({
      handle,
      wake: async () => ({ status: "delivered" as const }),
    });
    expect(outcome).toEqual({ status: "delivered" });
  });
});
