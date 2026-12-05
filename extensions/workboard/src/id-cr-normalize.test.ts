// Defensive CR-strip normalization for workboard ids: transport providers
// intermittently inject interior \r between hyphen groups; lookups must
// resolve the clean card anyway.
import { describe, expect, it, vi } from "vitest";
import type { WorkboardStore } from "./store.js";
import { createWorkboardSqliteTestStore } from "./test/sqlite-store.js";
import { createWorkboardCardMutations } from "./tools-card-mutations.js";
import { createWorkboardTools } from "./tools.js";

const CORRUPTED_ID = "6b662467\r-2815\r-418a\r-af4e\r-c6c5e7126da3";
const CLEAN_ID = "6b662467-2815-418a-af4e-c6c5e7126da3";

describe("id normalization (CR strip)", () => {
  it("strips interior \\r and trims via normalizeId at the mutation entry point", async () => {
    const get = vi.fn(async () => ({
      id: CLEAN_ID,
      title: "t",
      status: "todo",
      labels: [],
      position: 1,
      createdAt: 1,
      updatedAt: 2,
    }));
    const mutate = vi.fn(async () => ({
      id: CLEAN_ID,
      title: "t",
      status: "running",
      labels: [],
      position: 1,
      createdAt: 1,
      updatedAt: 3,
    }));
    const fakeStore = { get, mutate } as unknown as WorkboardStore;
    const { scopedCardMutation } = createWorkboardCardMutations(fakeStore, "tester");
    const execute = scopedCardMutation(mutate);
    const result = (await execute("call-1", { id: CORRUPTED_ID })) as {
      details: { id: string };
    };
    expect(get).toHaveBeenCalledWith(CLEAN_ID);
    expect(mutate).toHaveBeenCalledWith(
      CLEAN_ID,
      expect.anything(),
      expect.anything(),
    );
    expect(result.details.id).toBe(CLEAN_ID);
  });

  it("resolves the clean card from the real store via store.get with a corrupted id", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({ title: "cr normalize" });
      expect(card.id).toBeTruthy();
      const corrupted = card.id.split("-").join("\r-");
      expect(corrupted).toContain("\r");
      const fetched = await store.get(corrupted);
      expect(fetched?.id).toBe(card.id);
      // Clean id unchanged.
      expect((await store.get(card.id))?.id).toBe(card.id);
      // Lookup-miss path unchanged.
      await expect(store.get("deadbeef-0000-0000-0000-000000000000")).resolves.toBeUndefined();
  });
});

describe("linkDemote CR normalization (card 4694aeb1)", () => {
  it("resolves the link pair from CR-corrupted childId/parentId before the compare", async () => {
    const store = createWorkboardSqliteTestStore();
    const parent = await store.create({ title: "parent" });
    const child = await store.create({ title: "child", parents: [parent.id] });
    const corruptedChild = child.id.split("-").join("\r-");
    const corruptedParent = parent.id.split("-").join("\r-");

    const { child: afterChild, parent: afterParent } = await store.linkDemote(
      corruptedChild,
      corruptedParent,
    );

    expect(afterChild.metadata?.links?.find((l) => l.targetCardId === parent.id)?.type).toBe(
      "relates_to",
    );
    expect(afterParent.metadata?.links?.find((l) => l.targetCardId === child.id)?.type).toBe(
      "relates_to",
    );
  });

  it("still refuses a corrupted self-demote after normalization", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({ title: "solo" });
    const corrupted = card.id.split("-").join("\r-");
    await expect(store.linkDemote(corrupted, corrupted)).rejects.toThrow(
      "parent and child cards must differ.",
    );
  });
});

describe("attachment read/delete CR normalization (card 4694aeb1)", () => {
  it("resolves and deletes an attachment via CR-corrupted ids through the tool surface", async () => {
    const store = createWorkboardSqliteTestStore();
    const card = await store.create({ title: "att host" });
    await store.addAttachment(card.id, {
      fileName: "note.txt",
      contentBase64: Buffer.from("hello").toString("base64"),
    });
    const withAtt = await store.get(card.id);
    const attachmentId = withAtt?.metadata?.attachments?.[0]?.id;
    expect(attachmentId).toBeTruthy();
    const corruptedAttachmentId = attachmentId!.split("-").join("\r-");
    const corruptedCardId = card.id.split("-").join("\r-");

    const tools = createWorkboardTools({ store });
    const read = tools.find((tool) => tool.name === "workboard_attachment_read");
    expect(read).toBeTruthy();
    const found = (await read!.execute("call-1", { id: corruptedAttachmentId })) as unknown;
    expect(JSON.stringify(found)).toContain(attachmentId!);

    const del = tools.find((tool) => tool.name === "workboard_attachment_delete");
    expect(del).toBeTruthy();
    await del!.execute("call-2", { id: corruptedCardId, attachmentId: corruptedAttachmentId });
    const after = await store.get(card.id);
    expect(after?.metadata?.attachments ?? []).toHaveLength(0);
  });
});
