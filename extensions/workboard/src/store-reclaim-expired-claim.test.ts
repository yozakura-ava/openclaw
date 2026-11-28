import { afterEach, describe, expect, vi } from "vitest";
import { createWorkboardSqliteTestStore } from "./test/sqlite-store.js";
import { createKernelStores } from "./test/sqlite-kernel.js";
import { codexExecution } from "./test/execution.js";
import { sqliteOnly as test } from "./test/sqlite-only.js";

// Card f97257ba regression: workboard_reclaim must accept expired-claim
// handback (expiredAt + heartbeat age as staleness evidence) while live
// claims keep the strict fence.
describe("reclaim expired-claim handback", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("accepts reclaim of an expired claim with staleness evidence", async () => {
    // Store normalizers silently drop a past expiresAt, so the claim must be
    // created live with a tiny TTL and the system clock advanced past the
    // reclaim grace. reclaim() reads the real Date.now(), which vitest's
    // fake timers mock — the mocked clock drives the handback path.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = createWorkboardSqliteTestStore({ createStores: createKernelStores });
    const card = await store.create({
      title: "Expired claim handback",
      status: "ready",
    });
    const claimed = await store.claim(card.id, {
      ownerId: "dead-worker",
      token: "dead-token",
      ttlSeconds: 1,
    });
    const expiresAt = claimed.card.metadata?.claim?.expiresAt;
    expect(expiresAt).toBeGreaterThan(0);

    // Advance past expiresAt + CLAIM_RECLAIM_MS so the claim is dead.
    vi.setSystemTime(new Date("2026-01-01T00:10:00Z"));

    // Foreign scope — the old code refused with "card is claimed by dead-worker".
    const reclaimed = await store.reclaim(
      card.id,
      { reason: "handback of dead claim" },
      { ownerId: "operator" },
    );
    expect(reclaimed.metadata?.claim).toBeUndefined();
    expect((reclaimed.metadata?.attempts ?? []).every((a) => a.status !== "running")).toBe(true);
    expect(
      reclaimed.metadata?.comments?.some(
        (c) =>
          c.body.includes("expired-claim handback") &&
          c.body.includes(`expiresAt=${new Date(expiresAt).toISOString()}`) &&
          c.body.includes("heartbeatAgeMs="),
      ),
    ).toBe(true);
  });

  test("still refuses reclaim of a live foreign claim", async () => {
    const store = createWorkboardSqliteTestStore({ createStores: createKernelStores });
    const card = await store.create({ title: "Live claim", status: "ready" });
    const claimed = await store.claim(card.id, { ownerId: "live-worker", token: "live-token" });

    await expect(
      store.reclaim(claimed.card.id, { reason: "too soon" }, { ownerId: "operator" }),
    ).rejects.toThrow(/card is claimed by live-worker/);
    await expect(store.get(claimed.card.id)).resolves.toMatchObject({
      status: "running",
      metadata: { claim: { ownerId: "live-worker" } },
    });
  });

  test("live owner-scope reclaim semantics unchanged", async () => {
    const store = createWorkboardSqliteTestStore({ createStores: createKernelStores });
    const running = await store.create({
      title: "Owner reclaim",
      status: "running",
      execution: codexExecution("exec-owner-reclaim", 100),
    });
    const stopped = await store.reclaim(
      running.id,
      { reason: "replace worker" },
      { ownerId: "operator" },
    );
    expect(stopped).toMatchObject({ status: "ready" });
    expect(stopped.execution).toBeUndefined();
    expect(stopped.metadata?.attempts).toEqual([
      expect.objectContaining({ status: "stopped" }),
    ]);
    // No handback marker on a claim-less reclaim.
    expect(stopped.metadata?.comments?.some((c) => c.body.includes("expired-claim handback"))).toBe(
      false,
    );
  });
});
