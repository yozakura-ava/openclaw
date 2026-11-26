// Verdict self-posting carve-out tests (card fefc020a).
//
// Pins the addComment-local exception to the claim fence: an AUTHENTICATED
// non-owner scope carrying `authorizeCommentAppend` may append a comment to a
// claimed card; every other shape keeps the strict shared
// `assertCanMutateClaimedCard` semantics.
import { describe, expect, it } from "vitest";
import { createWorkboardSqliteTestStore } from "./test/sqlite-store.js";

async function claimedCard(store: ReturnType<typeof createWorkboardSqliteTestStore>) {
  const card = await store.create({
    title: "Pinned card",
    status: "ready",
    workspaceAccess: { unrestricted: true },
  });
  await store.claim(card.id, { ownerId: "builder-a" });
  return card;
}

describe("workboard comment self-posting carve-out (fefc020a)", () => {
  it("authenticated_non_owner_scope_with_marker_can_comment_on_claimed_card", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await claimedCard(store);
    const updated = await store.addComment(
      card.id,
      { body: "Reviewer verdict: SOUND with constraints." },
      { ownerId: "relay-bot", authorizeCommentAppend: true },
    );
    const comments = updated.metadata?.comments ?? [];
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      body: "Reviewer verdict: SOUND with constraints.",
      postedBy: "relay-bot",
    });
    const reloaded = await store.get(card.id);
    expect(reloaded?.metadata?.comments?.[0]?.postedBy).toBe("relay-bot");
  });

  it("owner_path_unchanged", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await claimedCard(store);
    const updated = await store.addComment(
      card.id,
      { body: "Owner note" },
      { ownerId: "builder-a", token: "owner-token" },
    );
    expect(updated.metadata?.comments).toHaveLength(1);
    // Owner path unchanged: fence passes; poster identity is recorded but
    // grants no new capability (owner already had it).
    expect(updated.metadata?.comments?.[0]?.postedBy).toBe("builder-a");
  });

  it("non_owner_complete_and_move_on_claimed_card_still_throw", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await claimedCard(store);
    const relay = { ownerId: "relay-bot", authorizeCommentAppend: true };
    await expect(store.complete(card.id, {}, relay)).rejects.toThrow(
      /card is claimed by builder-a/,
    );
    await expect(store.reassign(card.id, { agentId: "someone-else" }, relay)).rejects.toThrow(
      /card is claimed by builder-a/,
    );
  });

  it("anonymous_or_unauthenticated_scope_does_not_gain_the_carve_out", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await claimedCard(store);
    // Marker without an authenticated ownerId: worthless.
    await expect(
      store.addComment(card.id, { body: "nope" }, { authorizeCommentAppend: true }),
    ).rejects.toThrow(/card is claimed by builder-a/);
    // Anonymous scope object.
    await expect(store.addComment(card.id, { body: "nope" }, {})).rejects.toThrow(
      /card is claimed by builder-a/,
    );
    // Authenticated but no marker.
    await expect(
      store.addComment(card.id, { body: "nope" }, { ownerId: "relay-bot" }),
    ).rejects.toThrow(/card is claimed by builder-a/);
  });

  it("unclaimed_card_is_noop_for_the_fence", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({
      title: "Free card",
      status: "todo",
      workspaceAccess: { unrestricted: true },
    });
    const updated = await store.addComment(
      card.id,
      { body: "Anyone may comment" },
      { ownerId: "relay-bot", authorizeCommentAppend: true },
    );
    expect(updated.metadata?.comments).toHaveLength(1);
  });
});
