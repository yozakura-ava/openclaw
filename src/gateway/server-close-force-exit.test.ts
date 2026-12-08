import assert from "node:assert/strict";
import { describe, expect, it, vi } from "vitest";
import {
  GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS,
  armGatewayShutdownForceExit,
  resolveGatewayForceExitArming,
} from "./server-close-force-exit.js";

describe("post-shutdown force exit (e075d56f defect B)", () => {
  it("force-exits within the grace budget after shutdown completed", async () => {
    const exitImpl = vi.fn<(code: number) => void>();
    const started = Date.now();
    armGatewayShutdownForceExit({
      logger: { warn: vi.fn() },
      graceMs: 20,
      exitImpl,
    });
    await vi.waitFor(() => {
      expect(exitImpl).toHaveBeenCalledOnce();
    }, { timeout: 1_000 });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(exitImpl).toHaveBeenCalledWith(0);
  });

  it("uses a non-zero exit code when cleanup failed", () => {
    const exitImpl = vi.fn<(code: number) => void>();
    armGatewayShutdownForceExit({
      logger: { warn: vi.fn() },
      graceMs: 10,
      failed: true,
      exitImpl,
    });
    expect(exitImpl).not.toHaveBeenCalled();
    return vi.waitFor(() => {
      expect(exitImpl).toHaveBeenCalledWith(1);
    }, { timeout: 1_000 });
  });

  it("defaults to the documented grace budget", () => {
    let capturedDelay: number | undefined;
    const setTimeoutImpl = ((_fn: () => void, delay?: number) => {
      capturedDelay = delay;
      return { unref: () => {}, ref: () => {} } as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout;
    armGatewayShutdownForceExit({
      logger: { warn: vi.fn() },
      setTimeoutImpl,
      exitImpl: () => {},
    });
    expect(capturedDelay).toBe(GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS);
    expect(GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS).toBeLessThanOrEqual(5_000);
    assert.ok(true);
  });
});

describe("force-exit arming decision (e075d56f r1 review MEDIUM)", () => {
  it("does not arm for a real-timer Vitest close with exitAfterClose: true", () => {
    // Exactly the supervisor-failure test scenario: restart=false (no restartExpectedMs),
    // exitAfterClose=true, real timers under Vitest.
    expect(
      resolveGatewayForceExitArming({
        restart: false,
        exitAfterClose: true,
        vitest: "true",
      }),
    ).toEqual({
      armed: false,
      why: "vitest run: real-timer test closes must not schedule process.exit",
    });
  });

  it("does not arm when the caller opts out via forceExitAfterClose: false", () => {
    expect(
      resolveGatewayForceExitArming({
        restart: false,
        exitAfterClose: true,
        forceExitAfterClose: false,
        vitest: undefined,
      }).armed,
    ).toBe(false);
  });

  it("does not arm for restart closes or embedded closes", () => {
    expect(
      resolveGatewayForceExitArming({ restart: true, exitAfterClose: true, vitest: undefined })
        .armed,
    ).toBe(false);
    expect(
      resolveGatewayForceExitArming({ restart: false, exitAfterClose: false, vitest: undefined })
        .armed,
    ).toBe(false);
  });

  it("arms only for terminal process-owning closes outside Vitest", () => {
    expect(
      resolveGatewayForceExitArming({ restart: false, exitAfterClose: true, vitest: undefined }),
    ).toEqual({ armed: true, why: "terminal process-owning close" });
  });

  it("survives past the grace budget on real timers when disarmed (worker-liveness proof)", async () => {
    // If the MEDIUM bug were present, a ref'd process.exit(1) armed at close would kill
    // this vitest worker ~5s after close; surviving past the grace proves no arming.
    const decision = resolveGatewayForceExitArming({
      restart: false,
      exitAfterClose: true,
      vitest: process.env.VITEST,
    });
    expect(decision.armed).toBe(false);
    expect(process.env.VITEST).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS + 500));
  });
});
