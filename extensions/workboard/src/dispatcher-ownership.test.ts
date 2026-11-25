import { describe, expect, it, vi } from "vitest";
import * as dispatcherWorkspace from "./dispatcher-workspace.js";
import { dispatchAndStartWorkboardCards } from "./dispatcher.js";
import { createWorkboardSqliteTestStore } from "./test/sqlite-store.js";
import * as workspaceAccess from "./workspace-access.js";

const CLAIM_RECLAIM_MS = 5 * 60 * 1000;

describe("Workboard dispatcher ownership", () => {
  it("bounds failed worker attempts without draining the ready queue", async () => {
    const store = createWorkboardSqliteTestStore();
    const cards = [];
    for (let index = 0; index < 5; index += 1) {
      cards.push(
        await store.create({
          title: `Queued worker ${index + 1}`,
          status: "ready",
          agentId: `worker-${index + 1}`,
          workspaceAccess: { unrestricted: true },
        }),
      );
    }
    const run = vi.fn().mockRejectedValue(new Error("provider unavailable"));

    const result = await dispatchAndStartWorkboardCards({
      store,
      subagent: { run },
      options: { now: 10, maxStarts: 1 },
    });

    expect(run).toHaveBeenCalledTimes(2);
    expect(result.started).toEqual([]);
    expect(result.startFailures.map((failure) => failure.cardId)).toEqual([
      cards[0]?.id,
      cards[1]?.id,
    ]);
    const persisted = await Promise.all(cards.map((card) => store.get(card.id)));
    expect(persisted).toMatchObject([
      { status: "blocked" },
      { status: "blocked" },
      { status: "ready" },
      { status: "ready" },
      { status: "ready" },
    ]);
    for (const rejected of persisted.slice(0, 2)) {
      expect(rejected).not.toHaveProperty("metadata.claim");
      expect(rejected).not.toHaveProperty("sessionKey");
      expect(rejected).not.toHaveProperty("runId");
      expect(rejected).not.toHaveProperty("execution");
    }
  });

  it("does not spend worker attempts on cards that fail workspace preflight", async () => {
    const store = createWorkboardSqliteTestStore();
    const inaccessible = [];
    for (const [index, priority] of (["urgent", "high"] as const).entries()) {
      inaccessible.push(
        await store.create({
          title: `Inaccessible worker ${index + 1}`,
          status: "ready",
          priority,
          agentId: `inaccessible-worker-${index + 1}`,
          workspace: { kind: "worktree", path: "/repo" },
        }),
      );
    }
    const healthy = await store.create({
      title: "Healthy worker",
      status: "ready",
      agentId: "healthy-worker",
      workspaceAccess: { unrestricted: true },
    });
    const run = vi.fn().mockResolvedValue({ runId: "run-healthy-worker" });

    const result = await dispatchAndStartWorkboardCards({
      store,
      subagent: { run },
      options: { now: 10, maxStarts: 1 },
    });

    expect(result.startFailures.map((failure) => failure.cardId)).toEqual(
      inaccessible.map((card) => card.id),
    );
    expect(result.started).toEqual([
      expect.objectContaining({ cardId: healthy.id, runId: "run-healthy-worker" }),
    ]);
    expect(run).toHaveBeenCalledOnce();
    for (const card of inaccessible) {
      await expect(store.get(card.id)).resolves.toMatchObject({ status: "ready" });
    }
  });

  it.each([
    {
      stage: "missing-target",
      error: "target agent workspace is unavailable for restricted dispatch",
    },
  ])(
    "keeps $stage preflight failures unclaimed and continues to a healthy card",
    async ({ stage, error }) => {
      const store = createWorkboardSqliteTestStore();
      const rejected = [];
      const workspace: Parameters<typeof store.create>[0]["workspace"] =
        stage === "explicit" ? { kind: "dir", path: "/workspace/denied" } : undefined;
      for (const [index, priority] of (["urgent", "high"] as const).entries()) {
        rejected.push(
          await store.create({
            title: `Rejected worker ${index + 1}`,
            status: "ready",
            priority,
            agentId: `rejected-worker-${index + 1}`,
            workspaceAccess: { unrestricted: true },
            ...(workspace ? { workspace } : {}),
          }),
        );
      }
      const healthy = await store.create({
        title: "Healthy worker",
        status: "ready",
        agentId: "healthy-worker",
        workspaceAccess: { unrestricted: true },
      });
      const rejectedIds = new Set(rejected.map((card) => card.id));
      const before = await Promise.all(rejected.map((card) => store.get(card.id)));
      const resolveAccess = dispatcherWorkspace.resolveDispatchWorkspaceAccess;
      const resolve = vi
        .spyOn(dispatcherWorkspace, "resolveDispatchWorkspaceAccess")
        .mockImplementation(async (params) => {
          if (!rejectedIds.has(params.card.id)) {
            return await resolveAccess(params);
          }
          if (stage === "authority") {
            throw new Error("workspace authority unavailable");
          }
          if (stage === "non-error") {
            return await vi
              .fn<() => Promise<never>>()
              .mockRejectedValue("non-Error authority failure")();
          }
          return {
            workspaceAccess: {
              unrestricted: false,
              roots: ["/workspace/denied"],
              writable: true,
            },
            ...(stage === "missing-target" ? {} : { targetWorkspace: "/workspace/denied" }),
            persistWorkspaceAccess: false,
          };
        });
      const implicit = vi
        .spyOn(workspaceAccess, "assertCanonicalWorkboardRootAccess")
        .mockRejectedValue(new Error("implicit workspace denied"));
      const explicit = vi
        .spyOn(workspaceAccess, "assertWorkboardWorkspaceSourceAccess")
        .mockRejectedValue(new Error("explicit workspace denied"));
      const claim = vi.spyOn(store, "claim");
      const prepare = vi.spyOn(store, "prepareExecutionLaunch");
      const block = vi.spyOn(store, "block");
      const fail = vi.spyOn(store, "failPreparedLaunch");
      const run = vi.fn().mockResolvedValue({ runId: "run-healthy-worker" });

      try {
        const result = await dispatchAndStartWorkboardCards({
          store,
          subagent: { run },
          options: { now: 10, maxStarts: 1 },
        });

        expect(result.startFailures).toEqual(
          rejected.map((card) => ({ cardId: card.id, title: card.title, error })),
        );
        expect(result.started).toEqual([
          {
            cardId: healthy.id,
            title: healthy.title,
            sessionKey: expect.any(String),
            runId: "run-healthy-worker",
          },
        ]);
        expect(claim.mock.calls.map(([cardId]) => cardId)).toEqual([healthy.id]);
        expect(prepare.mock.calls.map(([cardId]) => cardId)).toEqual([healthy.id]);
        expect(run).toHaveBeenCalledOnce();
        expect(block).not.toHaveBeenCalled();
        expect(fail).not.toHaveBeenCalled();
        const after = await Promise.all(rejected.map((card) => store.get(card.id)));
        expect(after).toEqual(before);
        await expect(store.get(healthy.id)).resolves.toMatchObject({
          status: "running",
          execution: { runId: "run-healthy-worker" },
        });
      } finally {
        for (const spy of [resolve, implicit, explicit, claim, prepare, block, fail]) {
          spy.mockRestore();
        }
      }
    },
  );

  it("tries a healthy owner before retrying a failed owner's queued cards", async () => {
    const store = createWorkboardSqliteTestStore();
    const failed = await store.create({
      title: "Failing urgent worker",
      status: "ready",
      priority: "urgent",
      agentId: "unavailable-worker",
      workspaceAccess: { unrestricted: true },
    });
    const deferred = await store.create({
      title: "Another unavailable worker card",
      status: "ready",
      priority: "high",
      agentId: "unavailable-worker",
      workspaceAccess: { unrestricted: true },
    });
    const healthy = await store.create({
      title: "Healthy independent worker",
      status: "ready",
      agentId: "healthy-worker",
      workspaceAccess: { unrestricted: true },
    });
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("provider unavailable"))
      .mockResolvedValueOnce({ runId: "run-healthy-owner" });

    const result = await dispatchAndStartWorkboardCards({
      store,
      subagent: { run },
      options: { now: 10, maxStarts: 1 },
    });

    expect(run).toHaveBeenCalledTimes(2);
    expect(result.started).toEqual([
      expect.objectContaining({ cardId: healthy.id, runId: "run-healthy-owner" }),
    ]);
    expect(result.startFailures).toEqual([
      expect.objectContaining({ cardId: failed.id, error: "provider unavailable" }),
    ]);
    await expect(store.get(failed.id)).resolves.toMatchObject({ status: "blocked" });
    await expect(store.get(deferred.id)).resolves.toMatchObject({ status: "ready" });
    await expect(store.get(healthy.id)).resolves.toMatchObject({ status: "running" });
  });

  it.each([{ name: "different", agentId: "assigned-worker" }])(
    "keeps a cross-board running worker slot for a $name assigned agent until its heartbeat grace expires",
    async ({ agentId }) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(10_000);
        const store = createWorkboardSqliteTestStore();
        // Three stale claims fill the multi-claim bound (owner directive
        // 2026-11-25): the fence must hold across the heartbeat grace, and the
        // stale cards must come free only once their claims expire.
        const staleCards = [];
        let expiresAt: number | undefined;
        for (let index = 0; index < 3; index += 1) {
          const stale = await store.create({
            title: `Abandoned product worker ${index + 1}`,
            status: "running",
            agentId,
            boardId: "product",
            execution: {
              id: `stale-execution-${index}`,
              kind: "agent-session",
              mode: "autonomous",
              status: "running",
              startedAt: 1,
              updatedAt: 1,
            },
          });
          const claimed = await store.claim(stale.id, {
            ownerId: "shared-worker",
            token: `stale-token-${index}`,
            ttlSeconds: 1,
          });
          expiresAt ??= claimed.card.metadata?.claim?.expiresAt;
          staleCards.push(stale);
        }
        expect(expiresAt).toBeDefined();
        const ready = await store.create({
          title: "Ready operations recovery",
          status: "ready",
          agentId: "shared-worker",
          boardId: "ops",
          workspaceAccess: { unrestricted: true },
        });
        const run = vi.fn().mockResolvedValue({ runId: "run-after-grace" });

        vi.setSystemTime(expiresAt! + CLAIM_RECLAIM_MS);
        const withinGrace = await dispatchAndStartWorkboardCards({
          store,
          subagent: { run },
          options: {
            maxStarts: 1,
            boardId: "ops",
          },
        });

        expect(withinGrace.started).toEqual([]);
        expect(run).not.toHaveBeenCalled();
        for (const stale of staleCards) {
          await expect(store.get(stale.id)).resolves.toMatchObject({
            status: "running",
            execution: { status: "running" },
            metadata: { claim: { ownerId: "shared-worker" } },
          });
        }

        vi.setSystemTime(expiresAt! + CLAIM_RECLAIM_MS + 1);
        const reclaimed = await dispatchAndStartWorkboardCards({
          store,
          subagent: { run },
          options: {
            maxStarts: 1,
            boardId: "ops",
          },
        });

        expect(reclaimed.started).toEqual([
          expect.objectContaining({ cardId: ready.id, runId: "run-after-grace" }),
        ]);
        expect(run).toHaveBeenCalledOnce();
        for (const stale of staleCards) {
          await expect(store.get(stale.id)).resolves.toMatchObject({
            status: "running",
            execution: { status: "running" },
            metadata: { claim: { ownerId: "shared-worker" } },
          });
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([{ wallClock: 10_000, dispatchNow: 50_000, expectedClaimAttempts: 1 }])(
    "selects at the dispatch snapshot while claiming at current time ($wallClock, $dispatchNow)",
    async ({ wallClock, dispatchNow, expectedClaimAttempts }) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(wallClock);
        const store = createWorkboardSqliteTestStore();
        // Three review claims are live at claim wall-clock time but expired at
        // the dispatch-time snapshot — the fence must judge at claim time.
        for (let index = 0; index < 3; index += 1) {
          await store.create({
            title: `Review claim with a deterministic expiry ${index + 1}`,
            status: "review",
            agentId: "shared-worker",
            metadata: {
              claim: {
                ownerId: "shared-worker",
                token: `timed-token-${index}`,
                claimedAt: 1_000,
                lastHeartbeatAt: 1_000,
                expiresAt: 20_000,
              },
            },
          });
        }
        const ready = await store.create({
          title: "Worker using dispatch-time capacity",
          status: "ready",
          agentId: "shared-worker",
          workspaceAccess: { unrestricted: true },
        });
        const run = vi.fn().mockResolvedValue({ runId: "run-at-dispatch-time" });
        const claim = vi.spyOn(store, "claim");

        const result = await dispatchAndStartWorkboardCards({
          store,
          subagent: { run },
          options: { now: dispatchNow, maxStarts: 1 },
        });

        expect(claim.mock.calls.map(([id]) => id)).toEqual(
          expectedClaimAttempts === 1 ? [ready.id] : [],
        );
        expect(run).not.toHaveBeenCalled();
        expect(result.started).toEqual([]);
        expect(result.startFailures).toEqual(
          expectedClaimAttempts === 1
            ? [
                expect.objectContaining({
                  cardId: ready.id,
                  error: expect.stringContaining(
                    "Owner shared-worker already has active Workboard work",
                  ),
                }),
              ]
            : [],
        );
        const unchangedReady = await store.get(ready.id);
        expect(unchangedReady?.status).toBe("ready");
        expect(unchangedReady?.metadata?.claim).toBeUndefined();
        const reviewCards = await store.list();
        const reviewClaims = reviewCards.filter((card) => card.status === "review");
        expect(reviewClaims).toHaveLength(3);
        for (const reviewCard of reviewClaims) {
          await expect(store.get(reviewCard.id)).resolves.toMatchObject({
            status: "review",
            metadata: { claim: { ownerId: "shared-worker", token: expect.any(String) } },
          });
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([{ agentId: undefined, ownerId: "workboard-dispatcher" }])(
    "replaces an expired ready-card claim with the $ownerId slot",
    async ({ agentId, ownerId }) => {
      const store = createWorkboardSqliteTestStore();
      const now = Date.now();
      const card = await store.create({
        title: "Ready with an expired lease",
        status: "ready",
        agentId,
        workspaceAccess: { unrestricted: true },
        metadata: {
          claim: {
            ownerId: "retired-worker",
            token: "expired-token",
            claimedAt: now - 60_000,
            lastHeartbeatAt: now - 60_000,
            expiresAt: now - 1_000,
          },
        },
      });
      const run = vi.fn().mockResolvedValue({ runId: "run-reclaimed" });

      const result = await dispatchAndStartWorkboardCards({
        store,
        subagent: { run },
        options: { maxStarts: 1 },
      });

      expect(result.started).toEqual([
        expect.objectContaining({ cardId: card.id, runId: "run-reclaimed" }),
      ]);
      expect(run).toHaveBeenCalledOnce();
      await expect(store.get(card.id)).resolves.toMatchObject({
        status: "running",
        metadata: { claim: { ownerId } },
      });
      expect((await store.get(card.id))?.agentId).toBe(agentId);
      expect((await store.get(card.id))?.metadata?.claim?.token).not.toBe("expired-token");
    },
  );

  it("starts each card of concurrent board dispatches for the same worker within the claim bound", async () => {
    // Rework r1 (was "serializes concurrent board dispatches for the same
    // worker", a bound=1 pin): under the multi-claim bound (owner directive
    // 2026-11-25) two concurrent passes whose snapshots both show the worker
    // idle may each start their own card — capacity is decided by the atomic
    // claim-time fence, not the stale snapshot. The invariants that hold
    // regardless of the bound: every card starts exactly once (card-level
    // single-start), run ids are distinct, and the owner's active-claim count
    // stays within MAX_OWNER_ACTIVE_CLAIMS.
    const store = createWorkboardSqliteTestStore();
    const ops = await store.create({
      title: "Ops shared worker",
      status: "ready",
      boardId: "ops",
      agentId: "shared-worker",
      workspaceAccess: { unrestricted: true },
    });
    const product = await store.create({
      title: "Product shared worker",
      status: "ready",
      boardId: "product",
      agentId: "shared-worker",
      workspaceAccess: { unrestricted: true },
    });
    const originalList = store.list.bind(store);
    let snapshotCount = 0;
    let releaseSnapshots: (() => void) | undefined;
    const snapshotsReleased = new Promise<void>((resolve) => {
      releaseSnapshots = resolve;
    });
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    vi.spyOn(store, "list").mockImplementation(async (options) => {
      const cards = await originalList(options);
      if (options === undefined && snapshotCount < 2) {
        snapshotCount += 1;
        if (snapshotCount === 1) {
          releaseTimer = setTimeout(() => releaseSnapshots?.(), 0);
        } else {
          if (releaseTimer !== undefined) {
            clearTimeout(releaseTimer);
          }
          releaseSnapshots?.();
        }
        await snapshotsReleased;
      }
      return cards;
    });
    let runCalls = 0;
    const run = vi.fn().mockImplementation(async () => {
      runCalls += 1;
      return { runId: `run-shared-board-${runCalls}` };
    });

    const results = await Promise.all([
      dispatchAndStartWorkboardCards({
        store,
        subagent: { run },
        options: { boardId: "ops", maxStarts: 1 },
      }),
      dispatchAndStartWorkboardCards({
        store,
        subagent: { run },
        options: { boardId: "product", maxStarts: 1 },
      }),
    ]);

    const started = results.flatMap((result) => result.started);
    expect(started).toHaveLength(2);
    expect(new Set(started.map((startedRun) => startedRun.cardId))).toEqual(
      new Set([ops.id, product.id]),
    );
    expect(new Set(started.map((startedRun) => startedRun.runId)).size).toBe(2);
    expect(run).toHaveBeenCalledTimes(2);
    for (const result of results) {
      expect(result.startFailures).toEqual([]);
    }
    await expect(store.get(ops.id)).resolves.toMatchObject({
      status: "running",
      metadata: { claim: { ownerId: "shared-worker" } },
    });
    await expect(store.get(product.id)).resolves.toMatchObject({
      status: "running",
      metadata: { claim: { ownerId: "shared-worker" } },
    });
    // Per-owner count respected: two concurrent starts, two active claims.
    await expect(store.listClaims("shared-worker")).resolves.toHaveLength(2);
  });

  it.each(["dashboard exact-card start"] as const)(
    "persists launch association before %s and keeps accepted runs visible",
    async (origin) => {
      const store = createWorkboardSqliteTestStore();
      const card = await store.create({
        title: "Worker with unavailable execution persistence",
        status: "ready",
        workspaceAccess: { unrestricted: true },
      });
      vi.spyOn(store, "acceptExecutionLaunch").mockRejectedValue(
        new Error("execution enrichment unavailable"),
      );
      let provisionalRunId = "";
      const canonicalSessionKey = `agent:worker:subagent:workboard-default-${card.id}`;
      const run = vi.fn().mockImplementation(async (input) => {
        provisionalRunId = input.idempotencyKey;
        const persisted = await store.get(card.id);
        expect(persisted).toMatchObject({
          status: "running",
          sessionKey: input.sessionKey,
          runId: provisionalRunId,
          execution: {
            status: "running",
            sessionKey: input.sessionKey,
            runId: provisionalRunId,
          },
          metadata: {
            automation: {
              launch: {
                phase: "prepared",
                requestedSessionKey: input.sessionKey,
                provisionalRunId,
              },
            },
          },
        });
        return { sessionKey: canonicalSessionKey, runId: "accepted-run" };
      });

      const result = await dispatchAndStartWorkboardCards({
        store,
        subagent: { run },
        options: {
          maxStarts: 1,
          ...(origin === "dashboard exact-card start" ? { cardId: card.id } : {}),
        },
      });

      expect(run).toHaveBeenCalledOnce();
      expect(result.started).toEqual([
        expect.objectContaining({
          cardId: card.id,
          sessionKey: canonicalSessionKey,
          runId: "accepted-run",
          ...(origin === "dashboard exact-card start"
            ? {
                card: expect.objectContaining({
                  sessionKey: canonicalSessionKey,
                  runId: "accepted-run",
                }),
              }
            : {}),
        }),
      ]);
      expect(result.startFailures).toEqual([]);
      await expect(store.get(card.id)).resolves.toMatchObject({
        status: "running",
        runId: provisionalRunId,
        execution: { status: "running", runId: provisionalRunId },
        metadata: {
          automation: { launch: { phase: "prepared", provisionalRunId } },
          claim: { ownerId: "workboard-dispatcher" },
          workerLogs: [expect.objectContaining({ runId: "accepted-run" })],
        },
      });
      await expect(
        store.heartbeat(card.id, { ownerId: "workboard-dispatcher" }),
      ).resolves.toMatchObject({
        status: "running",
        metadata: { claim: { ownerId: "workboard-dispatcher" } },
      });

      const retry = await dispatchAndStartWorkboardCards({
        store,
        subagent: { run },
        options: { maxStarts: 1 },
      });

      expect(retry.started).toEqual([]);
      expect(retry.startFailures).toEqual([]);
      expect(run).toHaveBeenCalledOnce();
    },
  );

  it.each([{ label: "future", offsetMs: 60_000, starts: false }])(
    "handles a $label scheduled exact dashboard card",
    async ({ offsetMs, starts }) => {
      const store = createWorkboardSqliteTestStore();
      const now = Date.now();
      const card = await store.create({
        title: "Scheduled exact",
        status: "scheduled",
        scheduledAt: now + offsetMs,
        agentId: "scheduled-worker",
        workspaceAccess: { unrestricted: true },
      });
      const run = vi.fn().mockResolvedValue({ runId: "scheduled-run" });

      const result = await dispatchAndStartWorkboardCards({
        store,
        subagent: { run },
        options: { cardId: card.id, maxStarts: 1, now },
      });

      expect(run).toHaveBeenCalledTimes(starts ? 1 : 0);
      expect(result.started).toHaveLength(starts ? 1 : 0);
      expect(result.startFailures).toHaveLength(starts ? 0 : 1);
      await expect(store.get(card.id)).resolves.toMatchObject({
        status: starts ? "running" : "scheduled",
      });
    },
  );

  it("starts the exact lower-priority card without selecting a sibling", async () => {
    const store = createWorkboardSqliteTestStore();
    const urgent = await store.create({
      title: "Urgent sibling",
      status: "ready",
      priority: "urgent",
      agentId: "urgent-owner",
      workspaceAccess: { unrestricted: true },
    });
    const target = await store.create({
      title: "Exact low priority",
      status: "todo",
      priority: "low",
      agentId: "target-owner",
      workspaceAccess: { unrestricted: true },
    });
    const run = vi.fn().mockResolvedValue({ runId: "target-run" });

    const result = await dispatchAndStartWorkboardCards({
      store,
      subagent: { run },
      options: { cardId: target.id, maxStarts: 1 },
    });

    expect(result.started).toEqual([expect.objectContaining({ cardId: target.id })]);
    await expect(store.get(urgent.id)).resolves.toMatchObject({ status: "ready" });
  });

  it("keeps an accepted worker running when its worker log cannot be recorded", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({
      title: "Worker with unavailable logging",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    const run = vi.fn().mockResolvedValue({ runId: "run-without-log" });
    vi.spyOn(store, "addWorkerLog").mockRejectedValueOnce(new Error("logger unavailable"));

    const result = await dispatchAndStartWorkboardCards({
      store,
      subagent: { run },
      options: { maxStarts: 1 },
    });

    expect(run).toHaveBeenCalledOnce();
    expect(result.started).toEqual([
      expect.objectContaining({ cardId: card.id, runId: "run-without-log" }),
    ]);
    expect(result.startFailures).toEqual([]);
    await expect(store.get(card.id)).resolves.toMatchObject({
      status: "running",
      runId: "run-without-log",
      execution: { status: "running", runId: "run-without-log" },
      metadata: { claim: { ownerId: "workboard-dispatcher" } },
    });
  });
});
