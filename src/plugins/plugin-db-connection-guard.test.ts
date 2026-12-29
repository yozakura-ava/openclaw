import { describe, expect, it, vi } from "vitest";
import { postgresPoolState } from "../infra/postgres-sync/pool-state.js";
import { isUncaughtExceptionHandled } from "../infra/unhandled-rejections.js";
import {
  installPluginDbConnectionGuard,
  isPluginDbFatalConnectionError,
  schedulePluginDbReconnect,
} from "./plugin-db-connection-guard.js";

function pgAdminShutdownError(): Error {
  return Object.assign(new Error("terminating connection due to administrator command"), {
    code: "57P01",
    severity: "FATAL",
  });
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
    expect(isPluginDbFatalConnectionError(new Error('syntax error at or near "from"'))).toBe(false);
    expect(
      isPluginDbFatalConnectionError(new TypeError("cannot read properties of undefined")),
    ).toBe(false);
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
      expect(schedulePluginDbReconnect()).toBe(false); // no pool in this test process
    } finally {
      uninstall();
    }
    expect(isUncaughtExceptionHandled(pgAdminShutdownError())).toBe(false);
  });

  it("refreshes an owned pool at most five times a minute, never during updates", () => {
    const previous = { ...postgresPoolState };
    const refresh = vi.fn();
    const now = Date.now();
    try {
      postgresPoolState.endpoints = { services: [], allocation: new SharedArrayBuffer(4) };
      postgresPoolState.refresh = refresh;
      for (let attempt = 0; attempt < 6; attempt++) {
        expect(schedulePluginDbReconnect(now + attempt)).toBe(attempt < 5);
      }
      expect(refresh).toHaveBeenCalledTimes(5);
      postgresPoolState.nextStep = "update";
      expect(schedulePluginDbReconnect(now + 60_000)).toBe(false);
      postgresPoolState.nextStep = undefined;
      expect(schedulePluginDbReconnect(now + 60_000)).toBe(true);
      expect(refresh).toHaveBeenCalledTimes(6);
    } finally {
      Object.assign(postgresPoolState, previous);
    }
  });

  it("never starts an absent pool", () => {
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
