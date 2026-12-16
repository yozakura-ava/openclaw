import type {
  WorkboardAttachment,
  WorkboardBoardMetadata,
  WorkboardCard,
  WorkboardCardCursor,
  WorkboardNotificationSubscription,
  WorkboardSessionPlacement,
  WorkboardSessionsBoard,
  WorkboardSessionsBoardSpec,
} from "@openclaw/workboard-contract";
import type { SessionReferenceEdits } from "./sessions-board-references.js";

/**
 * Guard the first accepted write (including CAS retries), then allow its settlement.
 * Independently authorized effects need separate scopes; settled scopes cannot be reused.
 */
/**
 * Independently verifiable evidence that a completed build produced a real
 * consumer surface (code, skill, or research artifact). The validator checks
 * these claims against the world (git object store, filesystem) and never
 * trusts caller-supplied proof text.
 *
 * Re-ported onto v2026.12.4 (workboard re-port slice A, card
 * 47cb5939-c55f-46e5-b05c-167c941a1e3f).
 */
// Module-internal on purpose (knip unused-export ratchet is hard-zero; the
// exported evidence type below is the only public surface).
type ConsumerSurfaceEvidenceKind = "code" | "skill" | "research";

export type ConsumerSurfaceEvidence = {
  kind: ConsumerSurfaceEvidenceKind;
  /** kind=code: repository containing the verified commit. */
  repoPath?: string;
  /** kind=code: commit SHA that must resolve in repoPath's object store. */
  commitSha?: string;
  /** kind=code: optional file that must exist on disk; kind=skill: SKILL.md path; kind=research: non-empty artifact path. */
  filePath?: string;
  /** Optional stable consumer identifier (plugin id, skill name, report id). */
  consumerId?: string;
};

export type WorkboardWriteAuthority = <T>(
  assertCurrent: () => void,
  run: () => Promise<T>,
) => Promise<T>;

export type PersistedWorkboardCard = {
  version: 1;
  card: WorkboardCard;
};

export type PersistedWorkboardBoard = {
  version: 1;
  board: WorkboardBoardMetadata;
};

export type PersistedWorkboardNotificationSubscription = {
  version: 1;
  subscription: WorkboardNotificationSubscription;
};

export type PersistedWorkboardAttachment = {
  version: 1;
  attachment: WorkboardAttachment;
  contentBase64: string;
};

export type WorkboardKeyedStore<T = PersistedWorkboardCard> = {
  register(key: string, value: T): Promise<void>;
  lookup(key: string): Promise<T | undefined>;
  delete(key: string): Promise<boolean>;
  entries(): Promise<Array<{ key: string; value: T }>>;
};

export type WorkboardSessionPlacementWrite = WorkboardSessionPlacement & {
  source: "operator";
  /** Undefined requires an absent row; otherwise compare the last observed revision. */
  expectedUpdatedAt?: number;
};

export type WorkboardSessionsBoardStore = {
  get(boardId: string): Promise<WorkboardSessionsBoard>;
  update(
    boardId: string,
    patch: unknown,
    referenceEdits?: SessionReferenceEdits,
  ): Promise<WorkboardSessionsBoard>;
  listPlacements(boardId: string): Promise<WorkboardSessionPlacement[]>;
  repairPlacements(): Promise<{ placements: number; boards: number }>;
  writePlacement(
    boardId: string,
    placement: WorkboardSessionPlacementWrite,
    expectedSpec: WorkboardSessionsBoardSpec,
  ): Promise<boolean>;
};

export type WorkboardSubscriptionStore = Omit<
  WorkboardKeyedStore<PersistedWorkboardNotificationSubscription>,
  "entries"
> & {
  entries(options?: {
    boardId?: string;
    cardId?: string;
  }): Promise<Array<{ key: string; value: PersistedWorkboardNotificationSubscription }>>;
};

type WorkboardBoardCardAggregate = {
  boardId: string;
  status: WorkboardCard["status"];
  total: number;
  archived: number;
  updatedAt: number;
};

export type WorkboardCardStatsAggregate = {
  status: WorkboardCard["status"];
  agentId: string | undefined;
  total: number;
  archived: number;
  updatedAt: number;
  oldestReadyAt: number | undefined;
};

/** Claim succeeds only while `ownerId` holds fewer than `limit` running or claimed cards. */
export type WorkboardOwnerSlot = { ownerId: string; now: number; limit: number };

export type WorkboardOwnerClaimResult = "updated" | "conflict" | "owner_busy";

export type WorkboardCardReadScope =
  | {
      kind: "page";
      boardId?: string;
      sessionKey?: string;
      after?: WorkboardCardCursor;
      limit: number;
    }
  | { kind: "board"; boardId: string }
  | { kind: "session"; sessionKey: string }
  | { kind: "session-links"; sessionKey: string; boardId?: string }
  | {
      kind: "worker-context";
      cardId: string;
      boardId: string;
      agentId?: string;
      parentIds: readonly string[];
    };

export type WorkboardCardStore = Omit<WorkboardKeyedStore, "entries"> & {
  entries(
    scope?: WorkboardCardReadScope,
  ): Promise<Array<{ key: string; value: PersistedWorkboardCard }>>;
  registerIfAbsent(key: string, value: PersistedWorkboardCard): Promise<boolean>;
  registerIfUpdatedAt(
    key: string,
    value: PersistedWorkboardCard,
    expectedUpdatedAt: number,
  ): Promise<boolean>;
  deleteIfUpdatedAt(key: string, expectedUpdatedAt: number): Promise<boolean>;
  claimIfOwnerAvailable(
    key: string,
    value: PersistedWorkboardCard,
    expectedUpdatedAt: number,
    ownerSlot: WorkboardOwnerSlot,
  ): Promise<WorkboardOwnerClaimResult>;
  findCardIdsByPrefix(prefix: string): Promise<string[]>;
  listCardStatuses(ids: readonly string[]): Promise<Array<{ id: string; status: string }>>;
  listBoardAggregates(): Promise<WorkboardBoardCardAggregate[]>;
  listStatsAggregates(boardId?: string): Promise<WorkboardCardStatsAggregate[]>;
  hasCards(boardId: string): Promise<boolean>;
};

export type WorkboardPersistence = {
  cards: WorkboardCardStore;
  boards: WorkboardKeyedStore<PersistedWorkboardBoard>;
  sessionsBoard: WorkboardSessionsBoardStore;
  subscriptions: WorkboardSubscriptionStore;
  attachments: WorkboardKeyedStore<PersistedWorkboardAttachment>;
};
