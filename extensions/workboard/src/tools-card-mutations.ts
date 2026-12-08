import { isDeepStrictEqual } from "node:util";
import type { WorkboardCard } from "@openclaw/workboard-contract";
import { jsonResult, readStringParam } from "openclaw/plugin-sdk/core";
import { safeEqualSecret } from "openclaw/plugin-sdk/security-runtime";
import { asRecord, readStringValue } from "openclaw/plugin-sdk/string-coerce-runtime";
import { Type, type TProperties } from "typebox";
import { redactClaimToken } from "./card-redaction.js";
import { normalizeId } from "./store-card-helpers.js";
import type { WorkboardMutationScope } from "./store-inputs.js";
import type { WorkboardStore } from "./store.js";

type WorkboardCardMutation = (
  id: string,
  record: Record<string, unknown>,
  scope: WorkboardMutationScope,
) => Promise<WorkboardCard>;

const CARD_DIFF_IGNORED_KEYS = new Set(["updatedAt"]);

function changedCardFields(before: WorkboardCard, after: WorkboardCard): string[] {
  const changed: string[] = [];
  const beforeFields: Record<string, unknown> = before;
  const afterFields: Record<string, unknown> = after;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (CARD_DIFF_IGNORED_KEYS.has(key)) {
      continue;
    }
    if (key === "metadata") {
      const beforeMeta: Record<string, unknown> = before.metadata ?? {};
      const afterMeta: Record<string, unknown> = after.metadata ?? {};
      for (const metaKey of new Set([...Object.keys(beforeMeta), ...Object.keys(afterMeta)])) {
        if (!isDeepStrictEqual(beforeMeta[metaKey], afterMeta[metaKey])) {
          changed.push(`metadata.${metaKey}`);
        }
      }
      continue;
    }
    if (!isDeepStrictEqual(beforeFields[key], afterFields[key])) {
      changed.push(key);
    }
  }
  return changed.toSorted();
}

export function slimCardEcho(
  before: WorkboardCard,
  after: WorkboardCard,
  options: { includeToken?: boolean } = {},
) {
  const echo: Record<string, unknown> = {
    id: after.id,
    status: after.status,
    changed: changedCardFields(before, after),
  };
  if (options.includeToken && after.metadata?.claim) {
    const tokenChanged = before.metadata?.claim?.token !== after.metadata.claim.token;
    const callerHoldsClaim =
      after.metadata.claim.ownerId === before.metadata?.claim?.ownerId ||
      before.metadata?.claim === undefined;
    if (tokenChanged && callerHoldsClaim) {
      echo.token = after.metadata.claim.token;
    }
  }
  return echo;
}

export function createWorkboardCardMutations(
  store: WorkboardStore,
  ownerId: string,
  runId: string | undefined,
) {
  const readParams = async (rawParams: unknown, requireClaim = false) => {
    const record = asRecord(rawParams);
    const id = normalizeId(readStringParam(record, "id", { required: true }));
    const token = readStringValue(record.token);
    const card = await store.get(id);
    if (!card) {
      throw new Error(`card not found: ${id}`);
    }
    const claim = card.metadata?.claim;
    if (claim && claim.ownerId !== ownerId && !safeEqualSecret(token, claim.token)) {
      throw new Error(`card is claimed by ${claim.ownerId ?? "another agent"}.`);
    }
    if (requireClaim && !claim) {
      throw new Error("card must be claimed before lifecycle completion.");
    }
    return { record, id, scope: { ownerId, token, runId } };
  };
  const cardMutation =
    (mutate: WorkboardCardMutation, requireClaim = false) =>
    async (_toolCallId: string, rawParams: unknown) => {
      const { record, id, scope } = await readParams(rawParams, requireClaim);
      // Nest cards so their status cannot be mistaken for the tool result's status.
      return jsonResult({ card: redactClaimToken(await mutate(id, record, scope)) });
    };
  const commentMutation = async (_toolCallId: string, rawParams: unknown) => {
    const record = asRecord(rawParams);
    const id = normalizeId(readStringParam(record, "id", { required: true }));
    const token = readStringValue(record.token);
    const card = await store.get(id);
    if (!card) {
      throw new Error(`card not found: ${id}`);
    }
    const claim = card.metadata?.claim;
    const authenticatedReviewer = ownerId.trim() !== "" && ownerId !== "agent";
    if (
      claim &&
      claim.ownerId !== ownerId &&
      !safeEqualSecret(token, claim.token) &&
      !authenticatedReviewer
    ) {
      throw new Error(`card is claimed by ${claim.ownerId ?? "another agent"}.`);
    }
    return jsonResult({
      card: redactClaimToken(
        await store.addComment(
          id,
          { body: record.body },
          { ownerId, token, runId, authorizeCommentAppend: authenticatedReviewer },
        ),
      ),
    });
  };
  return {
    readScopedCardToolParams: (rawParams: unknown) => readParams(rawParams),
    scopedCardMutation: cardMutation,
    commentMutation,
    claimedCardMutation: (mutate: WorkboardCardMutation) => cardMutation(mutate, true),
  };
}

export function cardIdField() {
  return Type.String({ description: "Workboard card id." });
}

export function claimTokenField(description = "Claim token returned by workboard_claim.") {
  return Type.Optional(Type.String({ description }));
}

export function strictObject<const Properties extends TProperties>(properties: Properties) {
  return Type.Object(properties, { additionalProperties: false });
}

export function workspaceField() {
  return Type.Optional(
    strictObject({
      kind: Type.String({ description: "scratch, dir, or worktree." }),
      path: Type.Optional(Type.String({ description: "Absolute dir/worktree path." })),
      branch: Type.Optional(
        Type.String({
          description:
            "Optional worktree source base ref. Re-dispatch reuses a retained checkout; use a new card for a different base ref.",
        }),
      ),
    }),
  );
}
