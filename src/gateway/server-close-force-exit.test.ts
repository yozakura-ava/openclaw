// Process-boundary proof: the rebuilt post-shutdown force-exit watchdog (stock
// shutdown-hard-exit primitive) SIGKILLs a process that refuses to exit naturally,
// whether the event loop is merely retained by a stray handle or blocked solid.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS,
  resolveGatewayForceExitArming,
} from "./server-close-force-exit.js";

const forceExitModuleUrl = pathToFileURL(
  path.resolve("src/gateway/server-close-force-exit.ts"),
).href;

function runForceExitChild(scriptBody: string) {
  const script = `
    import { writeSync } from "node:fs";
    import { armGatewayShutdownForceExit } from ${JSON.stringify(forceExitModuleUrl)};

    ${scriptBody}
  `;
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    {
      cwd: path.resolve("."),
      encoding: "utf8",
      env: { ...process.env, VITEST: undefined },
      killSignal: "SIGKILL",
      timeout: 5_000,
    },
  );
  const diagnostics = JSON.stringify(result);
  return { result, diagnostics };
}

describe("post-shutdown force exit (e075d56f defect B)", () => {
  it("SIGKILLs a process retained by a stray handle after the grace budget", () => {
    const { result, diagnostics } = runForceExitChild(`
      armGatewayShutdownForceExit({
        logger: { warn: (m) => writeSync(2, m + "\\n") },
        graceMs: 300,
      });
      writeSync(1, "force-exit-armed\\n");
      // Stray handle: keeps the loop alive so the process never exits naturally.
      setInterval(() => {}, 1_000);
    `);
    expect(result.stdout, diagnostics).toContain("force-exit-armed\n");
    expect(result.stderr, diagnostics).toContain("forcing SIGKILL");
    expect(result.error, diagnostics).toBeUndefined();
    expect(result.status, diagnostics).toBeNull();
    expect(result.signal, diagnostics).toBe("SIGKILL");
  });

  it("survives a solidly blocked main thread via the worker deadline", () => {
    const { result, diagnostics } = runForceExitChild(`
      armGatewayShutdownForceExit({
        logger: { warn: (m) => writeSync(2, m + "\\n") },
        graceMs: 300,
      });
      writeSync(1, "force-exit-armed\\n");
      // Synchronous hang: no timer callback can ever run; only the watchdog
      // worker's independent monotonic deadline can still fire.
      while (true) {}
    `);
    expect(result.stdout, diagnostics).toContain("force-exit-armed\n");
    expect(result.error, diagnostics).toBeUndefined();
    expect(result.status, diagnostics).toBeNull();
    expect(result.signal, diagnostics).toBe("SIGKILL");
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
      why: "vitest run: real-timer test closes must not arm the force-exit watchdog",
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
    // If the MEDIUM bug were present, an armed watchdog would kill this vitest
    // worker ~5s after close; surviving past the grace proves no arming.
    const decision = resolveGatewayForceExitArming({
      restart: false,
      exitAfterClose: true,
      vitest: process.env.VITEST,
    });
    expect(decision.armed).toBe(false);
    expect(process.env.VITEST).toBeDefined();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS + 500);
    });
  });
});
