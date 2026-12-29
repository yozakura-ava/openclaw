import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import {
  collectNestedErrorCandidates,
  extractErrorCodeOrErrno,
} from "../infra/error-graph-internal.js";
import { formatErrorMessage } from "../infra/errors.js";
import { postgresPoolState } from "../infra/postgres-sync/pool-state.js";
import {
  registerUncaughtExceptionHandler,
  registerUnhandledRejectionHandler,
} from "../infra/unhandled-rejections.js";
import { createSubsystemLogger } from "../logging/subsystem.js";

const log = createSubsystemLogger("plugins").child("db-connection-guard");

/** Server-side fatal connection states that a reconnect can recover from. */
const PG_RECOVERABLE_CONNECTION_SQLSTATES = new Set([
  "57P01", // admin_shutdown: terminating connection due to administrator command
  "57P03", // cannot_connect_now: the database system is starting up / shutting down
  "57P05", // idle_session_timeout
  "08003", // connection_does_not_exist: connection already closed
  "08006", // connection_failure
]);

const PG_RECOVERABLE_CONNECTION_MESSAGE_RE =
  /terminating connection due to administrator command|the database system is shutting down|the database system is starting up|server closed the connection unexpectedly|connection terminated unexpectedly/i;

const RECONNECT_WINDOW_MS = 60_000;
const MAX_RECONNECTS_PER_WINDOW = 5;

export function isPluginDbFatalConnectionError(error: unknown): boolean {
  if (!error) {
    return false;
  }
  for (const candidate of collectNestedErrorCandidates(error)) {
    const code = extractErrorCodeOrErrno(candidate);
    if (code && PG_RECOVERABLE_CONNECTION_SQLSTATES.has(code)) {
      return true;
    }
    const message = asOptionalObjectRecord(candidate)?.message;
    if (typeof message === "string" && PG_RECOVERABLE_CONNECTION_MESSAGE_RE.test(message)) {
      return true;
    }
  }
  return false;
}

/**
 * Bounded reconnect: refresh failed Postgres I/O services (replacing only retired clients,
 * never moved or replayed connections). Never starts a pool when none exists. Returns
 * whether a refresh was issued within the per-window budget.
 */
export function schedulePluginDbReconnect(now = Date.now()): boolean {
  if (
    !postgresPoolState.endpoints ||
    !postgresPoolState.refresh ||
    postgresPoolState.nextStep ||
    postgresPoolState.endpoints.nextStep
  ) {
    return false;
  }
  if (now - reconnectWindowStart >= RECONNECT_WINDOW_MS) {
    reconnectWindowStart = now;
    reconnectsThisWindow = 0;
  }
  if (reconnectsThisWindow >= MAX_RECONNECTS_PER_WINDOW) {
    return false;
  }
  reconnectsThisWindow += 1;
  try {
    postgresPoolState.refresh();
    return true;
  } catch (error) {
    log.warn(`plugin DB reconnect refresh failed: ${formatErrorMessage(error)}`);
    return false;
  }
}

let reconnectWindowStart = 0;
let reconnectsThisWindow = 0;

let uninstall: (() => void) | undefined;

/** Idempotent install; returns a disposer (second call returns the existing disposer). */
export function installPluginDbConnectionGuard(): () => void {
  if (uninstall) {
    return uninstall;
  }
  const handle = (kind: "uncaughtException" | "unhandledRejection", error: unknown): boolean => {
    if (!isPluginDbFatalConnectionError(error)) {
      return false;
    }
    const reconnected = schedulePluginDbReconnect();
    log.warn(
      `plugin DB connection error (${kind}) treated as recoverable; ${
        reconnected
          ? "scheduled bounded pool reconnect"
          : "reconnect not scheduled (budget or pool unavailable)"
      }`,
    );
    return true;
  };
  const removeException = registerUncaughtExceptionHandler((error) =>
    handle("uncaughtException", error),
  );
  const removeRejection = registerUnhandledRejectionHandler((error) =>
    handle("unhandledRejection", error),
  );
  uninstall = () => {
    removeException();
    removeRejection();
    uninstall = undefined;
  };
  return uninstall;
}
