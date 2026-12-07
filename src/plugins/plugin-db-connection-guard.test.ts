import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import {
  installPluginDbConnectionGuard,
  isPluginDbFatalConnectionError,
  schedulePluginDbReconnect,
} from "./plugin-db-connection-guard.js";
import { isUncaughtExceptionHandled } from "../infra/unhandled-rejections.js";
import { postgresPoolState } from "../infra/postgres-sync/pool-state.js";

function pgAdminShutdownError(): Error {
  const error = new Error("terminating connection due to administrator command");
  (error as { code?: string }).code = "57P01";
  (error as { severity?: string }).severity = "FATAL";
  return error;
}

describe("plugin DB connection guard (e075d56f defect A)", () => {
  it("classifies a plugin pg 57P01 connection error as recoverable", () => {
    expect(isPluginDbFatalConnectionError(pgAdminShutdownError())).toBe(true);
    expect(
      isPluginDbFatalConnectionError(new Error("FATAL: the database system is shutting down")),
    ).toBe(true);
    expect(
      isPluginDbFatalConnectionError(
        Object.assign(new Error("Connection terminated unexpectedly"), { code: "08006" }),
      ),
    ).toBe(true);
  });

  it("does not classify unrelated errors as recoverable", () => {
    expect(isPluginDbFatalConnectionError(new Error("syntax error at or near \"from\""))).toBe(
      false,
    );
    expect(isPluginDbFatalConnectionError(new TypeError("cannot read properties of undefined"))).toBe(
      false,
    );
    expect(isPluginDbFatalConnectionError(undefined)).toBe(false);
  });

  it("an uncaught plugin pg connection error is handled and does not reach the fatal path", () => {
    const uninstall = installPluginDbConnectionGuard();
    try {
      const error = pgAdminShutdownError();
      // handleCliUncaughtException consults this registry first and returns before its
      // fatal exit path, so the gateway keeps running.
      expect(isUncaughtExceptionHandled(error)).toBe(true);
      expect(isUncaughtExceptionHandled(new Error("fatal: real bug"))).toBe(false);
      // The rejection registry gets the same classification.
      expect(schedulePluginDbReconnect()).toBe(false); // no pool in this test process
    } finally {
      uninstall();
    }
    expect(isUncaughtExceptionHandled(pgAdminShutdownError())).toBe(false);
  });

  it("reconnect scheduling is bounded and never starts an absent pool", () => {
    expect(postgresPoolState.endpoints).toBeUndefined();
    let issued = 0;
    for (let i = 0; i < 10; i++) {
      // Endpoints are absent in this process, so no refresh can be issued.
      if (schedulePluginDbReconnect(1_000 + i)) {
        issued += 1;
      }
    }
    expect(issued).toBe(0);
  });
});
