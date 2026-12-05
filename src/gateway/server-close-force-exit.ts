// Post-shutdown force exit: after the gateway logs "shutdown completed", natural process
// exit relies on every handle being released. A single stray handle (worker, native socket)
// hangs the process forever, and systemd Restart=never fires because the unit stays active.
// This watchdog is the bounded exit guarantee for that final window. The timer is kept
// ref'd on purpose: it must fire exactly when a stray handle keeps the loop alive.
// See data/bug-diagnoses/e075d56f-a21c-4eed-b45e-c2d162d37cdb.md (defect B).
import type { SubsystemLogger } from "../logging/subsystem.js";

export const GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS = 5_000;

export function armGatewayShutdownForceExit(params: {
  logger: Pick<SubsystemLogger, "warn">;
  failed?: boolean;
  graceMs?: number;
  exitImpl?: (code: number) => void;
  setTimeoutImpl?: typeof setTimeout;
}): void {
  const graceMs = Math.max(0, Math.floor(params.graceMs ?? GATEWAY_SHUTDOWN_FORCE_EXIT_GRACE_MS));
  const setTimeoutImpl = params.setTimeoutImpl ?? setTimeout;
  const exitImpl = params.exitImpl ?? ((code: number) => process.exit(code));
  const timer = setTimeoutImpl(() => {
    params.logger.warn(
      `gateway still running ${graceMs}ms after shutdown completed; forcing process exit ` +
        "(a stray handle kept the event loop alive)",
    );
    exitImpl(params.failed ? 1 : 0);
  }, graceMs);
  // Deliberately NOT unref'd: an unref'd timer would never fire in the exact hang we guard
  // against. A clean exit discards the pending timer with the loop itself.
  void timer;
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
 * (real timers included) never arms the ref'd `process.exit`, so a real-timer
 * `exitAfterClose: true` test close cannot kill the test worker.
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
      why: "vitest run: real-timer test closes must not schedule process.exit",
    };
  }
  return { armed: true, why: "terminal process-owning close" };
}
