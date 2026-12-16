import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import type {
  WorkboardArtifact,
  WorkboardCard,
  WorkboardClaim,
  WorkboardMetadata,
  WorkboardRunAttempt,
} from "@openclaw/workboard-contract";
import {
  isFutureDateTimestampMs,
  resolveOptionalIntegerOption,
} from "openclaw/plugin-sdk/number-runtime";
import { safeEqualSecret } from "openclaw/plugin-sdk/security-runtime";
import { isRecord, normalizeOptionalString } from "openclaw/plugin-sdk/string-coerce-runtime";
import type { ConsumerSurfaceEvidence } from "./persistence-types.js";
import {
  appendComment,
  assertCanMutateClaimedCard,
  cardBoardId,
  cardChildIds,
  cardParentIds,
  cardRunId,
  cardSessionKey,
  closeRunningAttempts,
  retryBudgetExhausted,
} from "./store-card-helpers.js";
import {
  recordClaimConflict,
  snapshotClaimConflictHistory,
  type WorkboardClaimConflictEvent,
} from "./store-claim-conflict.js";
import {
  addWorkboardDurationMs,
  DEFAULT_CLAIM_TTL_MS,
  isWorkboardClaimReclaimable,
  MAX_CARD_ARTIFACTS,
  secondsToDurationMs,
  workboardBoardOwnerSlotLimit,
  workboardCardConsumesOwnerSlot,
  workboardCardSlotOwner,
} from "./store-constants.js";
import { WorkboardOwnerActiveWorkError } from "./store-core.js";
import type {
  WorkboardBlockInput,
  WorkboardCardPatch,
  WorkboardClaimInput,
  WorkboardClaimOptions,
  WorkboardCompleteInput,
  WorkboardDecomposeInput,
  WorkboardHeartbeatInput,
  WorkboardMutationScope,
  WorkboardReassignInput,
  WorkboardReclaimInput,
  WorkboardSpecifyInput,
  WorkboardVerifyInput,
} from "./store-inputs.js";
import {
  appendCompletionProof,
  capText,
  clearDiagnostics,
  deriveChildIdempotencyKey,
  normalizeArtifact,
  normalizeBoundedString,
  normalizeProofInput,
  normalizeStatus,
  normalizeStringList,
} from "./store-normalizers.js";
import { WorkboardPromoteStore } from "./store-promote.js";
import { readCards } from "./store-read.js";
import { finishRun } from "./store-status-write.js";
import { appendVerification, buildVerification, verificationFits } from "./store-verification.js";

class WorkboardClaimRefusedError extends Error {
  constructor(message: string) {
    super(message);
    // The name lets Gateway tool invocation return the actionable message.
    this.name = "ToolInputError";
  }
}

function assertClaimIdentity(claim: WorkboardClaim, input: WorkboardHeartbeatInput): void {
  const token = normalizeOptionalString(input.token);
  const ownerId = normalizeOptionalString(input.ownerId);
  if (token && !safeEqualSecret(token, claim.token)) {
    throw new Error("claim token does not match.");
  }
  if (!token && ownerId && ownerId !== claim.ownerId) {
    throw new Error("claim owner does not match.");
  }
}

const execFileAsync = promisify(execFile);

/** Card labels that gate completion on consumer_surface_evidence. */
const CONSUMER_SURFACE_EVIDENCE_LABELS = new Set(["[BUILD]", "[INFRA]"]);

/** Cap on holder cards named in an owner-slot fence rejection (multi-claim era). */
const OWNER_SLOT_HOLDER_DESCRIPTION_LIMIT = 5;

function asConsumerSurfaceEvidence(input: unknown): ConsumerSurfaceEvidence {
  if (!isRecord(input)) {
    throw new Error(
      '[BUILD]/[INFRA] cards require consumer_surface_evidence on completion: an object like { kind: "code" | "skill" | "research", repoPath?, commitSha?, filePath?, consumerId? }. The evidence is verified independently; caller-supplied proof text is never trusted.',
    );
  }
  const kind = input.kind;
  if (kind !== "code" && kind !== "skill" && kind !== "research") {
    throw new Error(
      'consumer_surface_evidence.kind must be one of "code", "skill", or "research".',
    );
  }
  const readPath = (field: string): string | undefined => {
    const value = input[field];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "string" || value.trim() === "") {
      throw new Error(`consumer_surface_evidence.${field} must be a non-empty string.`);
    }
    return value;
  };
  const evidence: ConsumerSurfaceEvidence = {
    kind,
    ...(readPath("repoPath") ? { repoPath: readPath("repoPath") } : {}),
    ...(readPath("commitSha") ? { commitSha: readPath("commitSha") } : {}),
    ...(readPath("filePath") ? { filePath: readPath("filePath") } : {}),
    ...(readPath("consumerId") ? { consumerId: readPath("consumerId") } : {}),
  };
  return evidence;
}

/**
 * Independently verify consumer surface evidence against the world — never
 * trusting caller-supplied text. kind=code resolves the commit in the given
 * git repository; kind=skill requires an existing SKILL.md; kind=research
 * requires an existing non-empty artifact file.
 */
async function verifyConsumerSurfaceEvidence(
  input: unknown,
  now: number,
): Promise<WorkboardArtifact> {
  const evidence = asConsumerSurfaceEvidence(input);
  if (evidence.kind === "code") {
    if (!evidence.repoPath || !evidence.commitSha) {
      throw new Error('consumer_surface_evidence kind "code" requires repoPath and commitSha.');
    }
    try {
      await execFileAsync("git", [
        "-C",
        evidence.repoPath,
        "cat-file",
        "-e",
        `${evidence.commitSha}^{commit}`,
      ]);
    } catch {
      throw new Error(
        `consumer_surface_evidence rejected: commit ${evidence.commitSha} does not resolve in repository ${evidence.repoPath}.`,
      );
    }
  }
  if (evidence.filePath) {
    try {
      const info = await stat(evidence.filePath);
      if (evidence.kind === "research" && !info.isFile()) {
        throw new Error("not a file");
      }
      if (evidence.kind === "research" && info.size === 0) {
        throw new Error("empty file");
      }
      if (
        evidence.kind === "skill" &&
        (!info.isFile() || !evidence.filePath.split("/").at(-1)?.endsWith(".md"))
      ) {
        throw new Error("not a markdown skill file");
      }
    } catch (error) {
      throw new Error(
        `consumer_surface_evidence rejected: filePath ${evidence.filePath} failed verification (${error instanceof Error ? error.message : String(error)}).`,
        { cause: error },
      );
    }
  } else if (evidence.kind === "skill" || evidence.kind === "research") {
    throw new Error(`consumer_surface_evidence kind "${evidence.kind}" requires filePath.`);
  }
  return {
    id: randomUUID(),
    createdAt: now,
    label: `consumer_surface_evidence:${evidence.kind}`,
    ...(evidence.filePath
      ? { path: evidence.filePath }
      : evidence.repoPath
        ? { path: evidence.repoPath }
        : {}),
    ...(evidence.consumerId ? { url: `consumer:${evidence.consumerId}` } : {}),
  };
}

export type WorkboardClaimSummary = {
  cardId: string;
  title: string;
  status: WorkboardCard["status"];
  ownerId: string;
  claimedAt?: number;
  expiresAt?: number;
  sessionKey?: string;
};

export class WorkboardWorkflowStore extends WorkboardPromoteStore {
  /**
   * Read-only snapshot of the bounded takeover / claim-conflict history
   * (#115 scope, prior art upstream issue #24 — CLOSED). Records every
   * archived/done rejection and every foreign takeover attempt the store
   * has rejected since process start. Bounded at CLAIM_CONFLICT_HISTORY_CAP
   * entries, FIFO. Not persisted — restarts clear it. Re-ported onto
   * v2026.12.4 (workboard re-port slice A, card
   * 47cb5939-c55f-46e5-b05c-167c941a1e3f).
   */
  get claimConflicts(): readonly WorkboardClaimConflictEvent[] {
    return snapshotClaimConflictHistory();
  }

  async claim(
    id: string,
    input: WorkboardClaimInput,
    options: WorkboardClaimOptions = {},
  ): Promise<{ card: WorkboardCard; token: string }> {
    const ownerId = normalizeBoundedString(input.ownerId, undefined, 120, "claim owner");
    if (!ownerId) {
      throw new Error("claim ownerId is required.");
    }
    const ttlSeconds = resolveOptionalIntegerOption(input.ttlSeconds, { min: 1 });
    const token =
      normalizeBoundedString(input.token, undefined, 160, "claim token") ?? randomUUID();
    return await this.enqueueMutation(async () => {
      const now = Date.now();
      const expiresAt = addWorkboardDurationMs(
        now,
        ttlSeconds ? secondsToDurationMs(ttlSeconds) : DEFAULT_CLAIM_TTL_MS,
      );
      const guarded = await this.promoteDependencyReady(await this.requireCard(id), now);
      if (guarded.metadata?.archivedAt) {
        recordClaimConflict({
          kind: "claim_on_archived",
          cardId: id,
          attemptedOwnerId: ownerId,
          at: now,
        });
        throw new Error("card is archived.");
      }
      const expectedAuthority = options.expectedAuthority;
      if (
        expectedAuthority &&
        (guarded.status !== expectedAuthority.status ||
          cardBoardId(guarded) !== expectedAuthority.boardId ||
          guarded.agentId !== expectedAuthority.agentId ||
          !isDeepStrictEqual(
            guarded.metadata?.automation?.workspace,
            expectedAuthority.workspace,
          ) ||
          !isDeepStrictEqual(
            guarded.metadata?.automation?.workspaceAccess,
            expectedAuthority.workspaceAccess,
          ))
      ) {
        throw new Error("card workspace or placement changed. Retry the claim.");
      }
      // Terminal-card guard (staging line; re-ported, card
      // 47cb5939-c55f-46e5-b05c-167c941a1e3f): a done card must never accept a
      // new claim — this covers both the expectedAuthority path and the
      // no-expectedAuthority direct-claim path where the authority check above
      // cannot judge status drift. Without it a stale orchestrator can attach
      // a new claim token to a terminal card and silently re-open the work
      // surface.
      if (guarded.status === "done") {
        recordClaimConflict({
          kind: "claim_on_done",
          cardId: id,
          attemptedOwnerId: ownerId,
          at: now,
        });
        throw new Error("card is completed.");
      }
      const existingClaim = guarded.metadata?.claim;
      const activeClaim =
        existingClaim &&
        (isFutureDateTimestampMs(existingClaim.expiresAt, { nowMs: now }) ||
          // Direct claims must honor the same running-worker heartbeat grace
          // as dispatcher recovery; otherwise they silently steal live tokens.
          (guarded.status === "running" && !isWorkboardClaimReclaimable(existingClaim, now)))
          ? existingClaim
          : undefined;
      const parentIds = cardParentIds(guarded);
      if (parentIds.length > 0 && guarded.status !== "ready" && !activeClaim) {
        if (guarded.status === "blocked") {
          throw new WorkboardClaimRefusedError(
            "card is blocked; use workboard_unblock before claiming.",
          );
        }
        // Dependency promotion skips review and running cards, so judge the parents.
        if (!(await this.parentsDone(parentIds))) {
          throw new WorkboardClaimRefusedError("card dependencies are not done.");
        }
      }
      if (guarded.status === "scheduled") {
        throw new WorkboardClaimRefusedError("card is scheduled for later.");
      }
      if (retryBudgetExhausted(guarded)) {
        throw new WorkboardClaimRefusedError("card exhausted its retry budget.");
      }
      if (activeClaim) {
        // PATCH takeover diagnostic (#115 scope, prior art issue #24; re-ported):
        // record the takeover ONLY when rejecting a FOREIGN live claim attempt.
        // Same-owner self-recovery does not record a takeover event — the
        // original owner reclaiming its own slot is not a takeover.
        if (activeClaim.ownerId !== ownerId) {
          recordClaimConflict({
            kind: "takeover",
            cardId: id,
            attemptedOwnerId: ownerId,
            priorOwnerId: activeClaim.ownerId,
            priorExpiresAt: activeClaim.expiresAt,
            at: now,
          });
        }
        throw new WorkboardClaimRefusedError(`card already claimed by ${activeClaim.ownerId}.`);
      }
      const metadata = clearDiagnostics(guarded.metadata, ["stranded_ready"]);
      const board = await this.boardStore.lookup(cardBoardId(guarded));
      let card: WorkboardCard;
      try {
        card = await this.updateCard(
          guarded,
          {
            status:
              guarded.status === "backlog" ||
              guarded.status === "todo" ||
              guarded.status === "ready"
                ? "running"
                : guarded.status,
            ...(options.adoptWorkspaceAccess && !guarded.metadata?.automation?.workspaceAccess
              ? { workspaceAccess: options.adoptWorkspaceAccess }
              : {}),
            metadata: {
              ...metadata,
              claim: { ownerId, token, claimedAt: now, lastHeartbeatAt: now, expiresAt },
            },
          },
          {
            expectedUpdatedAt: guarded.updatedAt,
            ownerSlot: { ownerId, now, limit: workboardBoardOwnerSlotLimit(board?.board) },
          },
        );
      } catch (error) {
        if (!(error instanceof WorkboardOwnerActiveWorkError)) {
          throw error;
        }
        throw await this.describeOwnerSlotHolder(error.ownerId, guarded.id, now);
      }
      return { card, token };
    }, options.assertOwnerCurrent);
  }

  /**
   * Claim-fence enrichment (session-audit 2026-11-16 #3, workboard card
   * 20a3a9b5; re-ported onto v2026.12.4, slice A): when the owner-slot fence
   * rejects a claim, find the cards that currently hold that owner's slots so
   * the rejection names the blocking cards, their session keys, and the age of
   * each blocking claim (multi-claim era: there may be up to the board's
   * maxActivePerOwner holders). Pure read — never mutates the holders.
   */
  protected async describeOwnerSlotHolder(
    ownerId: string,
    attemptedCardId: string,
    now: number,
  ): Promise<Error> {
    const cards = await readCards(this.store);
    const holders = cards
      .filter((card) => card.id !== attemptedCardId)
      .filter(
        (card) =>
          workboardCardConsumesOwnerSlot(card, now) && workboardCardSlotOwner(card) === ownerId,
      );
    if (holders.length === 0) {
      // Fence fired but the holder is no longer visible (e.g. it completed
      // between the fence check and this read). Keep the rejection, drop the
      // pointer we cannot verify.
      return new WorkboardClaimRefusedError(
        `Owner ${ownerId} already has active Workboard work (holder card no longer visible; it may have completed mid-claim).`,
      );
    }
    // The fence allows multiple concurrent claims up to the board's
    // maxActivePerOwner limit, so a rejection may have several holders. Describe each one; cap the
    // list so a degenerate store state cannot bloat the message.
    const described = holders.slice(0, OWNER_SLOT_HOLDER_DESCRIPTION_LIMIT).map((holder) => {
      const sessionKey = holder.sessionKey ?? holder.execution?.sessionKey;
      const claim = holder.metadata?.claim;
      const ageSeconds = claim
        ? Math.max(0, Math.round((now - claim.claimedAt) / 1000))
        : undefined;
      const sessionPart = sessionKey ? `, session ${sessionKey}` : "";
      const agePart =
        ageSeconds !== undefined ? `, claim held for ${ageSeconds}s` : " (no live claim metadata)";
      return `card ${holder.id} "${holder.title}"${sessionPart}${agePart}`;
    });
    const omitted = holders.length - described.length;
    const omittedPart = omitted > 0 ? ` (+${omitted} more)` : "";
    const plural = holders.length > 1;
    return new WorkboardClaimRefusedError(
      `Owner ${ownerId} already has active Workboard work: ${described.join(", ")}${omittedPart}. ` +
        `Release or heartbeat ${plural ? "those cards" : "that card"}, or wait for ${
          plural ? "their claims" : "its claim"
        } to expire.`,
    );
  }

  /**
   * Read-only listing of currently active claims (session-audit 2026-11-16 #3,
   * AC2; re-ported onto v2026.12.4, slice A): one compact entry per card
   * consuming an owner slot. Optional ownerId filter narrows to one owner's
   * claims; omit it for a full fence map.
   */
  async listClaims(ownerId?: string): Promise<WorkboardClaimSummary[]> {
    const now = Date.now();
    const cards = await readCards(this.store);
    const summaries: WorkboardClaimSummary[] = [];
    for (const card of cards) {
      if (!workboardCardConsumesOwnerSlot(card, now)) {
        continue;
      }
      const slotOwner = workboardCardSlotOwner(card);
      if (ownerId !== undefined && slotOwner !== ownerId) {
        continue;
      }
      const claim = card.metadata?.claim;
      summaries.push({
        cardId: card.id,
        title: card.title,
        status: card.status,
        ownerId: slotOwner,
        claimedAt: claim?.claimedAt,
        expiresAt: claim?.expiresAt,
        sessionKey: card.sessionKey ?? card.execution?.sessionKey,
      });
    }
    return summaries;
  }

  async heartbeat(id: string, input: WorkboardHeartbeatInput): Promise<WorkboardCard> {
    const note = normalizeBoundedString(input.note, undefined, 400, "heartbeat note");
    return await this.updateMetadata(id, (existing) => {
      const claim = existing.metadata?.claim;
      if (!claim) {
        throw new Error("card is not claimed.");
      }
      const now = Math.max(Date.now(), claim.lastHeartbeatAt + 1);
      assertClaimIdentity(claim, input);
      const nextClaim = {
        ...claim,
        lastHeartbeatAt: now,
        expiresAt: claim.expiresAt
          ? addWorkboardDurationMs(
              now,
              Math.max(
                1,
                claim.expiresAt > claim.claimedAt
                  ? claim.expiresAt - claim.lastHeartbeatAt
                  : DEFAULT_CLAIM_TTL_MS,
              ),
            )
          : undefined,
      };
      const metadata = clearDiagnostics(existing.metadata, ["running_without_heartbeat"]);
      return {
        ...metadata,
        claim: nextClaim,
        comments: appendComment(metadata.comments, note, now),
      };
    });
  }

  async releaseClaim(
    id: string,
    input: WorkboardHeartbeatInput & { status?: unknown } = {},
  ): Promise<WorkboardCard> {
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      const status = normalizeStatus(input.status, existing.status);
      const claim = existing.metadata?.claim;
      if (claim) {
        assertClaimIdentity(claim, input);
      }
      return await this.updateCard(
        existing,
        {
          status,
          metadata: { ...existing.metadata, claim: undefined },
        },
        { enforceStatusHolds: input.status !== undefined },
      );
    });
  }

  async complete(
    id: string,
    input: WorkboardCompleteInput = {},
    scope: WorkboardMutationScope | null | undefined = input,
  ): Promise<WorkboardCard> {
    return await this.enqueueMutation(() => this.completeDirect(id, input, scope));
  }

  private async completeDirect(
    id: string,
    input: WorkboardCompleteInput = {},
    scope: WorkboardMutationScope | null | undefined = input,
  ): Promise<WorkboardCard> {
    const existing = await this.requireCard(id);
    assertCanMutateClaimedCard(existing, scope === null ? undefined : scope);
    const now = Date.now();
    const createdCardIds = normalizeStringList(input.createdCardIds, "created card ids", 120);
    const childIds = cardChildIds(existing);
    for (const createdCardId of createdCardIds) {
      const createdCard = await this.get(createdCardId);
      if (!createdCard) {
        throw new Error(`created card not found: ${createdCardId}`);
      }
      const linkedFromParent =
        childIds.includes(createdCardId) && cardParentIds(createdCard).includes(existing.id);
      if (!linkedFromParent) {
        throw new Error(`created card is not linked to this card: ${createdCardId}`);
      }
    }
    const summary = normalizeBoundedString(input.summary, undefined, 2000, "summary");
    const proofInput = isRecord(input.proof) ? input.proof : undefined;
    const proofId = normalizeBoundedString(input.proofId, undefined, 120, "proof id");
    if (input.proofId !== undefined && !proofId) {
      throw new Error("proofId must be a non-empty string.");
    }
    const proof = proofInput ? normalizeProofInput(proofInput, now) : undefined;
    const buildCardRequiresEvidence = (existing.labels ?? []).some((label) =>
      CONSUMER_SURFACE_EVIDENCE_LABELS.has(label),
    );
    let evidenceArtifact: WorkboardArtifact | undefined;
    if (buildCardRequiresEvidence) {
      evidenceArtifact = await verifyConsumerSurfaceEvidence(input.consumer_surface_evidence, now);
    }
    const artifacts = Array.isArray(input.artifacts)
      ? input.artifacts
          .map((artifact) => normalizeArtifact({ ...artifact, createdAt: now }))
          .filter((artifact): artifact is WorkboardArtifact => artifact !== null)
          .slice(-MAX_CARD_ARTIFACTS)
      : [];
    const finished = finishRun(existing, "done", now);
    const metadata = clearDiagnostics(finished.metadata, ["missing_proof"]);
    const notifications = this.appendNotification(metadata, now, {
      kind: "completed",
      message: capText(summary, 240) ?? "Workboard card completed.",
      ...(cardSessionKey(existing) ? { sessionKey: cardSessionKey(existing) } : {}),
      ...(cardRunId(existing) ? { runId: cardRunId(existing) } : {}),
    });
    return await this.updateCard(
      existing,
      {
        ...finished,
        metadata: {
          ...metadata,
          automation: { ...metadata.automation, summary, createdCardIds },
          comments: appendComment(metadata.comments, summary, now),
          proof: appendCompletionProof(metadata.proof, proof, proofId),
          artifacts:
            evidenceArtifact || artifacts.length
              ? [
                  ...(metadata.artifacts ?? []),
                  ...artifacts,
                  ...(evidenceArtifact ? [evidenceArtifact] : []),
                ].slice(-MAX_CARD_ARTIFACTS)
              : metadata.artifacts,
          notifications,
        },
      },
      {
        enforceStatusHolds: true,
        preserveProofId: proofId ?? proof?.id,
        preserveNotificationId: notifications.at(-1)?.id,
      },
    );
  }

  /**
   * Records a checker's verdict. Evidence only: status, claim, proof, and dependency
   * scheduling are untouched, so it works the same before or after completion.
   */
  async verify(
    id: string,
    input: WorkboardVerifyInput,
    scope: WorkboardMutationScope,
  ): Promise<WorkboardCard> {
    const checkerId = normalizeOptionalString(scope.ownerId);
    if (!checkerId) {
      throw new Error("verification needs a caller identity.");
    }
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      assertCanMutateClaimedCard(existing, scope);
      const verification = buildVerification(existing, input, checkerId, Date.now());
      if (!verificationFits(existing, verification)) {
        // A checker gets a visible refusal, as a tool input error, rather than a silent drop.
        throw new WorkboardClaimRefusedError(
          "card metadata has no room for this verification; shorten scope, note, or url.",
        );
      }
      return await this.updateCard(
        existing,
        {},
        { automationVerifications: appendVerification(existing, verification) },
      );
    });
  }

  protected buildBlockedCardPatch(
    existing: WorkboardCard,
    reason: string,
    now: number,
    options: { clearExecutionAssociation?: boolean } = {},
  ): WorkboardCardPatch & { metadata: WorkboardMetadata } {
    const finished = finishRun(existing, "blocked", now, reason);
    const metadata = finished.metadata;
    const notifications = this.appendNotification(metadata, now, {
      kind: "failed",
      message: capText(reason, 240) ?? "Workboard card blocked.",
      ...(cardSessionKey(existing) ? { sessionKey: cardSessionKey(existing) } : {}),
      ...(cardRunId(existing) ? { runId: cardRunId(existing) } : {}),
    });
    return {
      ...finished,
      ...(options.clearExecutionAssociation
        ? { sessionKey: null, runId: null, execution: null }
        : {}),
      metadata: {
        ...metadata,
        comments: appendComment(metadata.comments, reason, now),
        notifications,
      },
    };
  }

  async block(
    id: string,
    input: WorkboardBlockInput = {},
    scope: WorkboardMutationScope | null | undefined = input,
    options: { clearExecutionAssociation?: boolean } = {},
  ): Promise<WorkboardCard> {
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      assertCanMutateClaimedCard(existing, scope === null ? undefined : scope);
      const now = Date.now();
      const reason =
        normalizeBoundedString(input.reason, undefined, 2000, "block reason") ??
        "Workboard card blocked.";
      return await this.updateCard(
        existing,
        this.buildBlockedCardPatch(existing, reason, now, options),
      );
    });
  }

  async unblock(id: string, scope?: WorkboardMutationScope): Promise<WorkboardCard> {
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      assertCanMutateClaimedCard(existing, scope);
      const metadata = clearDiagnostics(existing.metadata, ["blocked_too_long"]);
      return await this.updateCard(existing, {
        status: "todo",
        metadata: { ...metadata, stale: null },
      });
    });
  }

  async reassign(
    id: string,
    input: WorkboardReassignInput = {},
    scope?: WorkboardMutationScope | null,
  ): Promise<WorkboardCard> {
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      assertCanMutateClaimedCard(existing, scope === null ? undefined : scope);
      const agentId =
        input.agentId === undefined ? existing.agentId : normalizeOptionalString(input.agentId);
      const status = normalizeStatus(input.status, existing.status);
      const reason = normalizeBoundedString(input.reason, undefined, 1000, "reassign reason");
      const shouldResetFailures = input.resetFailures !== false;
      const baseMetadata = shouldResetFailures
        ? clearDiagnostics(existing.metadata, ["blocked_too_long", "repeated_failures"])
        : existing.metadata;
      const metadata = {
        ...baseMetadata,
        ...(shouldResetFailures ? { failureCount: 0 } : {}),
        comments: appendComment(baseMetadata?.comments, reason),
      };
      return await this.updateCard(
        existing,
        { agentId, status, metadata },
        { enforceStatusHolds: true },
      );
    });
  }

  async reclaim(
    id: string,
    input: WorkboardReclaimInput = {},
    scope?: WorkboardMutationScope | null,
  ): Promise<WorkboardCard> {
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      const now = Date.now();
      const staleClaim = existing.metadata?.claim;
      const claimExpired = isWorkboardClaimReclaimable(staleClaim, now);
      // Expired-claim handback (card f97257ba; re-ported onto v2026.12.4,
      // slice A): a claim past its expiresAt plus the reclaim grace no longer
      // fences reclaim — the same liveness rule the claim path uses when it
      // treats expired claims as absent. Staleness evidence (expiredAt +
      // heartbeat age) is appended to the reclaim comment. Live claims keep
      // the strict fence.
      if (!claimExpired) {
        assertCanMutateClaimedCard(existing, scope === null ? undefined : scope);
      }
      const reason =
        normalizeBoundedString(input.reason, undefined, 1000, "reclaim reason") ??
        "Workboard claim reclaimed.";
      const targetStatus =
        input.status === undefined
          ? existing.status === "running"
            ? "ready"
            : existing.status
          : normalizeStatus(input.status, existing.status);
      const reclaimed = await this.updateCard(
        existing,
        {
          status: targetStatus,
          execution: existing.execution?.status === "running" ? null : existing.execution,
          metadata: {
            ...existing.metadata,
            claim: undefined,
            attempts: closeRunningAttempts(existing.metadata?.attempts, now, "stopped", reason),
            comments: appendComment(
              existing.metadata?.comments,
              claimExpired && staleClaim && typeof staleClaim.expiresAt === "number"
                ? `${reason} [expired-claim handback: expiresAt=${new Date(
                    staleClaim.expiresAt,
                  ).toISOString()}, heartbeatAgeMs=${now - (staleClaim.lastHeartbeatAt ?? staleClaim.claimedAt)}]`
                : reason,
              now,
            ),
            stale: null,
          },
        },
        { enforceStatusHolds: true },
      );
      return await this.promoteDependencyReady(reclaimed, now);
    });
  }

  async runs(id: string): Promise<{ card: WorkboardCard; attempts: WorkboardRunAttempt[] }> {
    const card = await this.requireCard(id);
    return { card, attempts: card.metadata?.attempts ?? [] };
  }

  async specify(
    id: string,
    input: WorkboardSpecifyInput = {},
    scope?: WorkboardMutationScope | null,
  ): Promise<WorkboardCard> {
    return await this.enqueueMutation(async () => {
      const existing = await this.requireCard(id);
      assertCanMutateClaimedCard(existing, scope === null ? undefined : scope);
      if (
        existing.status !== "triage" &&
        existing.status !== "backlog" &&
        existing.status !== "todo"
      ) {
        throw new Error("only triage, backlog, or todo cards can be specified.");
      }
      const requestedStatus = normalizeStatus(input.status, "todo");
      if (requestedStatus !== "todo") {
        throw new Error("specified cards must move to todo.");
      }
      const now = Date.now();
      const summary = normalizeBoundedString(input.summary, undefined, 2000, "spec summary");
      const metadata = {
        ...existing.metadata,
        comments: appendComment(existing.metadata?.comments, summary, now),
        automation: {
          ...existing.metadata?.automation,
          summary: summary ?? existing.metadata?.automation?.summary,
        },
      };
      const { summary: _summary, status: _status, ...cardPatch } = input;
      return await this.updateCard(
        existing,
        {
          ...cardPatch,
          status: "todo",
          metadata,
        },
        { enforceStatusHolds: true, event: { kind: "specified" }, eventAt: now },
      );
    });
  }

  async decompose(
    id: string,
    input: WorkboardDecomposeInput = {},
    scope?: WorkboardMutationScope | null,
  ): Promise<{ parent: WorkboardCard; children: WorkboardCard[] }> {
    return await this.enqueueMutation(async () => {
      const parent = await this.requireCard(id);
      assertCanMutateClaimedCard(parent, scope === null ? undefined : scope);
      const childrenInput = Array.isArray(input.children) ? input.children : [];
      if (childrenInput.length === 0) {
        throw new Error("children are required.");
      }
      if (childrenInput.length > 20) {
        throw new Error("at most 20 children can be created at once.");
      }
      const parentAutomation = parent.metadata?.automation;
      const children: WorkboardCard[] = [];
      for (const child of childrenInput) {
        if (!isRecord(child)) {
          throw new Error("children must be objects.");
        }
        const created = await this.createDirect(
          {
            ...child,
            parents: [parent.id],
            boardId: child.boardId ?? parentAutomation?.boardId,
            tenant: child.tenant ?? parentAutomation?.tenant,
            createdByCardId: parent.id,
            idempotencyKey:
              child.idempotencyKey ??
              deriveChildIdempotencyKey(parentAutomation?.idempotencyKey, children.length + 1),
          },
          scope === null ? undefined : scope,
        );
        children.push(
          cardParentIds(created).includes(parent.id)
            ? created
            : await this.linkCardsDirect(parent.id, created.id, Date.now(), {
                allowStatusOnlyActiveChild: true,
                scope: scope === null ? undefined : scope,
              }),
        );
      }
      const summary = normalizeBoundedString(input.summary, undefined, 2000, "decompose summary");
      const completeParent = input.completeParent !== false;
      const updatedParent = completeParent
        ? await this.completeDirect(
            parent.id,
            { summary, createdCardIds: children.map((child) => child.id) },
            scope,
          )
        : await (async () => {
            const latestParent = await this.requireCard(parent.id);
            return await this.updateCard(
              latestParent,
              {
                status:
                  latestParent.status === "triage" || latestParent.status === "backlog"
                    ? "todo"
                    : latestParent.status,
                metadata: {
                  ...latestParent.metadata,
                  automation: {
                    ...latestParent.metadata?.automation,
                    summary,
                    createdCardIds: children.map((child) => child.id),
                  },
                },
              },
              { enforceStatusHolds: true },
            );
          })();
      const decomposedParent = await this.updateCard(
        updatedParent,
        {},
        {
          event: { kind: "decomposed" },
          expectedUpdatedAt: updatedParent.updatedAt,
        },
      );
      return { parent: decomposedParent, children };
    });
  }
}
