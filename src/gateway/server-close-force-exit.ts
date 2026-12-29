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
      params.failed ? "shutdown completed with cleanup errors" : "shutdown completed cleanly",
    onError: (error) => {
      params.logger.warn(`gateway force-exit watchdog failed to arm: ${formatErrorMessage(error)}`);
    },
  });
}

export type GatewayForceExitArmingDecision = {
  armed: boolean;
  why: string;
};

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
