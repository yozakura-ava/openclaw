// Session-audit 2026-11-16 #3 follow-up (card 20a3a9b5): the owner-slot fence
// must name the holder card, session, and claim age, and a read-only view must
// list active claims per owner. Store-level pins; tool wiring in tools.test.ts.
import { describe, expect, it } from "vitest";
import { createWorkboardSqliteTestStore } from "./test/sqlite-store.js";

const HOUR_MS = 60 * 60 * 1000;

describe("claim fence enrichment + claims listing (#115 follow-up)", () => {
  it("fence_error_names_holder_card_session_and_claim_age", async () => {
    const store = createWorkboardSqliteTestStore();
    // Multi-claim era (owner directive 2026-11-25, rework r1): the fence fires
    // at MAX_OWNER_ACTIVE_CLAIMS concurrent claims, so the enriched rejection
    // needs a full fence. Every holder is named with card, session, and age.
    const holders = [];
    for (const index of [1, 2, 3]) {
      const holder = await store.create({
        title: index === 1 ? "Holder card" : `Holder card ${index}`,
        status: "ready",
        workspaceAccess: { unrestricted: true },
        execution: {
          id: `holder-execution-${index}`,
          kind: "agent-session",
          mode: "autonomous",
          status: "done",
          startedAt: 1,
          updatedAt: 1,
          sessionKey: `agent:tsubaki:session-${index}`,
        },
      });
      await store.claim(holder.id, { ownerId: "owner-a" });
      holders.push(holder);
    }
    const blocked = await store.create({
      title: "Blocked card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    const rejection = await store.claim(blocked.id, { ownerId: "owner-a" }).then(
      () => {
        throw new Error("expected the fourth claim to be fenced");
      },
      (error: Error) => error,
    );
    expect(rejection.message).toMatch(
      /already has active Workboard work: card .+ "Holder card".+claim held for \d+s/,
    );
    for (const index of [1, 2, 3]) {
      expect(rejection.message).toContain(`session agent:tsubaki:session-${index}`);
      expect(rejection.message).toContain(index === 1 ? '"Holder card"' : `"Holder card ${index}"`);
    }
    // The rejected card keeps its ready state and never gets a claim.
    await expect(store.get(blocked.id)).resolves.toMatchObject({ status: "ready" });
    expect(holders).toHaveLength(3);
  });

  it("listClaims_reports_active_claim_with_owner_filter", async () => {
    const store = createWorkboardSqliteTestStore();
    const held = await store.create({
      title: "Held card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    await store.claim(held.id, { ownerId: "owner-a" });
    const free = await store.create({
      title: "Free card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });

    const all = await store.listClaims();
    expect(all.map((c) => c.cardId)).toEqual([held.id]);
    expect(all[0]).toMatchObject({ ownerId: "owner-a", status: "running", title: "Held card" });
    expect(typeof all[0]!.claimedAt).toBe("number");
    expect(all[0]!.expiresAt).toBeGreaterThan(Date.now());

    await expect(store.listClaims("owner-a")).resolves.toHaveLength(1);
    await expect(store.listClaims("owner-nobody")).resolves.toEqual([]);
    // Unclaimed card holds no slot.
    await expect(store.get(free.id)).resolves.toMatchObject({ status: "ready" });
  });

  it("listClaims_omits_released_and_expired_claims", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({
      title: "Temporary claim",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    await store.claim(card.id, { ownerId: "owner-a", ttlSeconds: 1 });
    await store.releaseClaim(card.id, {
      ownerId: "owner-a",
      token: (await store.get(card.id))!.metadata?.claim?.token,
    });
    await expect(store.listClaims("owner-a")).resolves.toEqual([]);
  });
});

describe("multi-claim bound — 3 concurrent active claims per owner (owner directive 2026-11-25)", () => {
  async function claimSlotCard(
    store: ReturnType<typeof createWorkboardSqliteTestStore>,
    index: number,
  ) {
    const card = await store.create({
      title: `Slot card ${index}`,
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    const { token } = await store.claim(card.id, { ownerId: "owner-a" });
    expect(token).toBeTruthy();
    return card;
  }

  it("allows_three_concurrent_claims_then_rejects_the_fourth_with_the_fenced_message", async () => {
    const store = createWorkboardSqliteTestStore();
    const held = [];
    for (let index = 1; index <= 3; index += 1) {
      held.push(await claimSlotCard(store, index));
    }
    expect((await store.listClaims("owner-a")).map((c) => c.cardId).sort()).toEqual(
      held.map((c) => c.id).sort(),
    );

    const fourth = await store.create({
      title: "Fourth card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    await expect(store.claim(fourth.id, { ownerId: "owner-a" })).rejects.toThrow(
      /already has active Workboard work: card .+ "Slot card .+".+card .+ "Slot card .+".+card .+ "Slot card .+"/,
    );
    // Rejected card keeps its ready state and never gets a claim.
    await expect(store.get(fourth.id)).resolves.toMatchObject({ status: "ready" });
    await expect(store.listClaims("owner-a")).resolves.toHaveLength(3);
  });

  it("releasing_a_claim_frees_a_slot_for_the_next_claim", async () => {
    const store = createWorkboardSqliteTestStore();
    const held = [];
    for (let index = 1; index <= 3; index += 1) {
      held.push(await claimSlotCard(store, index));
    }
    const fourth = await store.create({
      title: "Fourth card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    await expect(store.claim(fourth.id, { ownerId: "owner-a" })).rejects.toThrow(
      /already has active Workboard work/,
    );

    await store.releaseClaim(held[0]!.id, {
      ownerId: "owner-a",
      token: (await store.get(held[0]!.id))!.metadata?.claim?.token,
    });

    const { token } = await store.claim(fourth.id, { ownerId: "owner-a" });
    expect(token).toBeTruthy();
    await expect(store.get(fourth.id)).resolves.toMatchObject({
      status: "running",
      metadata: { claim: { ownerId: "owner-a" } },
    });
    await expect(store.listClaims("owner-a")).resolves.toHaveLength(3);
  });

  it("a_full_fence_for_one_owner_does_not_block_another_owner", async () => {
    const store = createWorkboardSqliteTestStore();
    for (let index = 1; index <= 3; index += 1) {
      await claimSlotCard(store, index);
    }
    const other = await store.create({
      title: "Other owner card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    const { token } = await store.claim(other.id, { ownerId: "owner-b" });
    expect(token).toBeTruthy();
    await expect(store.listClaims("owner-b")).resolves.toHaveLength(1);
    await expect(store.listClaims("owner-a")).resolves.toHaveLength(3);
  });

  it("fence_rejection_lists_every_holder_when_the_bound_is_full", async () => {
    const store = createWorkboardSqliteTestStore();
    for (let index = 1; index <= 3; index += 1) {
      await claimSlotCard(store, index);
    }
    const fourth = await store.create({
      title: "Fourth card",
      status: "ready",
      workspaceAccess: { unrestricted: true },
    });
    const rejection = await store
      .claim(fourth.id, { ownerId: "owner-a" })
      .catch((error: Error) => error);
    expect(rejection).toBeInstanceOf(Error);
    const message = (rejection as Error).message;
    expect(message).toContain("already has active Workboard work:");
    // All three holders are named, each with the standard claim-age part.
    expect(message.match(/card .+? "Slot card \d+"/g)).toHaveLength(3);
    expect(message).toContain(
      "Release or heartbeat those cards, or wait for their claims to expire.",
    );
  });
});
