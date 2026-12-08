import { strict as assert } from "node:assert";
import { describe, expect, it } from "vitest";
import { WorkerTaskError } from "../../infra/worker-task-pool.js";
import { retrySessionHistoryAdmission } from "./session-transcript-admission-retry.js";

describe("retrySessionHistoryAdmission", () => {
  it("retries overloaded admissions and preserves successful results", async () => {
    let calls = 0;
    await expect(
      retrySessionHistoryAdmission(async () => {
        calls++;
        if (calls < 3) {
          throw Object.assign(new Error("busy"), { code: "overloaded" });
        }
        return "ok";
      }, 5_000),
    ).resolves.toBe("ok");
    expect(calls).toBe(3);
  });

  it("does not retry non-admission failures", async () => {
    let calls = 0;
    await assert.rejects(
      retrySessionHistoryAdmission(async () => {
        calls++;
        throw new Error("fatal");
      }, 5_000),
      /fatal/,
    );
    expect(calls).toBe(1);
  });

  it("bounds repeated overloads by the request timeout", async () => {
    await assert.rejects(
      retrySessionHistoryAdmission(async () => {
        throw Object.assign(new Error("busy"), { code: "overloaded" });
      }, 80),
      (error: unknown) => error instanceof WorkerTaskError && error.code === "timeout",
    );
  });
});
