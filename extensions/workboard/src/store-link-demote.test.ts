// Tests for workboard_link_demote (store.linkDemote) — card cfbd808f.
// Documented contract: docs/skills/workboard-management/
// dep-gate-blocked-parent-recovery.md (added by card d844a0c4).
// Covers: demote mode (both sides -> relates_to, lineage kept), unlink mode,
// missing-pair throw, claim fencing on both cards, untouched sibling links,
// and the end-to-end AC: a done child under a live parent can be completed
// after demote while the parent stays open.
import { describe, expect, it } from "vitest";
import { createWorkboardSqliteTestStore } from "./test/sqlite-store.js";

describe("workboard_link_demote", () => {
  it("demote rewrites both sides of the pair to relates_to, keeping targetCardId", async () => {
    const store = createWorkboardSqliteTestStore();
    const parent = await store.create({ title: "live umbrella parent" });
    const child = await store.create({
      title: "observation child",
      parents: [parent.id],
    });

    const { child: afterChild, parent: afterParent } = await store.linkDemote(
      child.id,
      parent.id,
    );

    const childLink = afterChild.metadata?.links?.find(
      (link) => link.targetCardId === parent.id,
    );
    const parentLink = afterParent.metadata?.links?.find(
      (link) => link.targetCardId === child.id,
    );
    expect(childLink?.type).toBe("relates_to");
    expect(parentLink?.type).toBe("relates_to");
    expect(childLink?.targetCardId).toBe(parent.id);
    expect(parentLink?.targetCardId).toBe(child.id);
    // Original parent link preserved for lineage.
    const originalChildLink = child.metadata?.links?.find(
      (link) => link.targetCardId === parent.id,
    );
    expect(childLink?.id).toBe(originalChildLink?.id);
  });

  it("unlink removes both links", async () => {
    const store = createWorkboardSqliteTestStore();
    const parent = await store.create({ title: "parent" });
    const child = await store.create({ title: "child", parents: [parent.id] });

    await store.linkDemote(child.id, parent.id, { mode: "unlink" });

    const afterChild = await store.get(child.id);
    const afterParent = await store.get(parent.id);
    expect(
      (afterChild?.metadata?.links ?? []).some(
        (link) => link.targetCardId === parent.id && link.type === "parent",
      ),
    ).toBe(false);
    expect(
      (afterParent?.metadata?.links ?? []).some(
        (link) => link.targetCardId === child.id && link.type === "child",
      ),
    ).toBe(false);
  });

  it("throws when the pair is not present on BOTH cards (no partial demote)", async () => {
    const store = createWorkboardSqliteTestStore();
    const parent = await store.create({ title: "parent" });
    const child = await store.create({ title: "child", parents: [parent.id] });
    const stranger = await store.create({ title: "stranger" });

    await expect(store.linkDemote(child.id, stranger.id)).rejects.toThrow(
      /dependency link pair not found/,
    );
    // No partial mutation on the real pair.
    const afterChild = await store.get(child.id);
    expect(
      (afterChild?.metadata?.links ?? []).some(
        (link) => link.type === "parent" && link.targetCardId === parent.id,
      ),
    ).toBe(true);
  });

  it("throws when parent and child ids are identical", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({ title: "card" });
    await expect(store.linkDemote(card.id, card.id)).rejects.toThrow(/must differ/);
  });

  it("enforces the claim fence on BOTH cards", async () => {
    const store = createWorkboardSqliteTestStore();
    const parent = await store.create({ title: "parent" });
    const child = await store.create({ title: "child", parents: [parent.id] });
    // The dep gate binds claim on a gated child, so fence via the PARENT
    // (claimed, un-gated) and the child via its token once demoted.
    await store.claim(parent.id, { ownerId: "other-agent" });

    await expect(
      store.linkDemote(child.id, parent.id, { scope: { ownerId: "me" } }),
    ).rejects.toThrow(/claimed by other-agent/);
    // No partial mutation: the pair is still intact.
    const stillLinked = await store.get(child.id);
    expect(
      (stillLinked?.metadata?.links ?? []).some(
        (link) => link.type === "parent" && link.targetCardId === parent.id,
      ),
    ).toBe(true);

    // Correct token passes; afterwards the (now un-gated) child itself can be
    // claimed only with its own token — fence runs on the child side too.
    const claim = await store.get(parent.id);
    await store.linkDemote(child.id, parent.id, {
      scope: { ownerId: "me", token: claim?.metadata?.claim?.token },
    });
    await store.claim(child.id, { ownerId: "closer" });
    await store.releaseClaim(parent.id, { ownerId: "other-agent" });
    const childClaim = await store.get(child.id);
    await expect(
      store.linkDemote(child.id, parent.id, { scope: { ownerId: "me" } }),
    ).rejects.toThrow(/claimed by closer/);
    await expect(
      store.linkDemote(child.id, parent.id, {
        scope: { ownerId: "me", token: childClaim?.metadata?.claim?.token },
      }),
    ).rejects.toThrow(/dependency link pair not found/);
  });

  it("leaves sibling dependency links untouched (multi-parent child stays gated)", async () => {
    const store = createWorkboardSqliteTestStore();
    const parentA = await store.create({ title: "parent A" });
    const parentB = await store.create({ title: "parent B" });
    const child = await store.create({
      title: "child",
      parents: [parentA.id, parentB.id],
    });

    await store.linkDemote(child.id, parentA.id);

    const afterChild = await store.get(child.id);
    const remaining = (afterChild?.metadata?.links ?? []).find(
      (link) => link.type === "parent" && link.targetCardId === parentB.id,
    );
    expect(remaining?.type).toBe("parent");
  });

  it("AC end-to-end: done-work child under a live parent completes after demote; parent untouched", async () => {
    const store = createWorkboardSqliteTestStore();
    const parent = await store.create({ title: "live umbrella parent" });
    const child = await store.create({
      title: "observation child",
      parents: [parent.id],
      notes: "content fully absorbed elsewhere; documented in body",
    });

    // Before demote: the dep gate binds BOTH claim AND move while the parent
    // is open — the exact e8ce0e0b-class failure.
    await expect(store.claim(child.id, { ownerId: "tester" })).rejects.toThrow(
      /dependencies are not done/,
    );
    await expect(
      store.move(child.id, "done", undefined, { ownerId: "tester" }),
    ).rejects.toThrow(/dependencies are not done/);

    await store.linkDemote(child.id, parent.id);

    // After demote: the child closes; the parent stays open and untouched.
    await store.claim(child.id, { ownerId: "tester" });
    await store.complete(child.id, {
      ownerId: "tester",
      summary: "work done, parent still live",
    });
    const closedChild = await store.get(child.id);
    const stillOpenParent = await store.get(parent.id);
    expect(closedChild?.status).toBe("done");
    expect(stillOpenParent?.status).toBe("todo");
    // Lineage preserved.
    const relates = (closedChild?.metadata?.links ?? []).find(
      (link) => link.targetCardId === parent.id,
    );
    expect(relates?.type).toBe("relates_to");
  });
});
