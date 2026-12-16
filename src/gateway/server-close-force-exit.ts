// Post-shutdown force exit: after the gateway logs "shutdown completed", natural process
// exit relies on every handle being released. A single stray handle (worker, native socket)
// hangs the process forever, and systemd Restart=never fires because the unit stays active.
// This watchdog is the bounded exit guarantee for that final window. It is rebuilt on the
// stock shutdown-hard-exit primitive: SIGKILL instead of forced termination (which the lint
// rule no-forced-process-exit bans for V8 worker-join deadlock safety) and an independent worker
// thread holding an absolute monotonic deadline, so the guarantee survives even a
// main-thread event loop blocked solid (the 7-hour hung-shutdown incident class). A clean
// exit discards the unref'd timer and worker with the loop itself.
// See data/bug-diagnoses/e075d56f-a21c-4eed-b45e-c2d162d37cdb.md (defect B).
import {
  armShutdownHardExitWatchdog,
  type ShutdownHardExitWatchdog,
} from "../cli/gateway-cli/shutdown-hard-exit.js";
import { formatErrorMessage } from "../infra/errors.js";
import type { SubsystemLogger } from "../logging/subsystem.js";

export const GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS = 5_000;

export function armGatewayShutdownForceExit(params: {
  logger: Pick<SubsystemLogger, "warn">;
  failed?: boolean;
  graceMs?: number;
}): ShutdownHardExitWatchdog {
  const graceMs = Math.max(0, Math.floor(params.graceMs ?? GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS));
  return armShutdownHardExitWatchdog({
    delayMs: graceMs,
    describePending: () =>
      params.failed
        ? "shutdown completed with cleanup errors"
        : "shutdown completed cleanly",
    onError: (error) => {
      // Shutdown must retain the guarantee even if warning delivery fails.
      try {
        params.logger.warn(
          `gateway force-exit watchdog failed to arm: ${formatErrorMessage(error)}`,
        );
      } catch {
        // Warning path is best-effort; the watchdog deadline still stands.
      }
    },
  });
}

/** Why the post-shutdown force-exit watchdog was armed or left disarmed. */
export type GatewayForceExitArmingDecision = {
  armed: boolean;
  why: string;
};

/**
 * Single decision point for arming the post-shutdown force-exit watchdog.
 *
 * The restart gate is `restartExpectedMs`, never the close reason: a restart-flavored
 * reason without `restartExpectedMs` is still a terminal close. Embedded/test hosts are
 * protected two ways: they can pass `forceExitAfterClose: false`, and any Vitest run
 * (real timers included) never arms the watchdog, so a real-timer `exitAfterClose: true`
 * test close cannot SIGKILL the test worker.
 */
export function resolveGatewayForceExitArming(params: {
  restart: boolean;
  exitAfterClose: boolean;
  forceExitAfterClose?: boolean;
  vitest?: string | undefined;
}): GatewayForceExitArmingDecision {
  if (params.restart) {
    return { armed: false, why: "restart close; run loop owns the next boot" };
  }
  if (!params.exitAfterClose) {
    return { armed: false, why: "embedded close keeps process ownership external" };
  }
  if (params.forceExitAfterClose === false) {
    return { armed: false, why: "caller opted out via forceExitAfterClose: false" };
  }
  if (params.vitest !== undefined) {
    return {
      armed: false,
      why: "vitest run: real-timer test closes must not arm the force-exit watchdog",
    };
  }
  return { armed: true, why: "terminal process-owning close" };
}
