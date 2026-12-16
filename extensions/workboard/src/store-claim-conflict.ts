// PATCH workboard-claim-conflict-history (issue #24 prior art; upstream issue
// CLOSED — rebuilt 2026-11-02 for yozakura-ava/openclaw#115 scope): bounded
// in-memory ring buffer for takeover / claim-conflict events. Records the
// prior owner, prior expiry, attempted owner, and timestamp at the moment the
// claim fence fires. Operators query this surface for "who took over card X?"
// forensics without exposing runtime configuration paths in the public
// per-card diagnostic channel.
//
// Module-scoped (single source of truth for the process), capped at
// CLAIM_CONFLICT_HISTORY_CAP entries (FIFO). NOT persisted: restarts clear
// the buffer. This is intentional and matches the issue scope ("Keep
// diagnostic history bounded").
//
// Re-ported onto v2026.12.4 by intent (workboard re-port slice A, card
// 47cb5939-c55f-46e5-b05c-167c941a1e3f): 12.4 verified to have no equivalent
// surface before this port.

// Module-internal on purpose (knip unused-export ratchet is hard-zero; no
// consumers exist outside this module).
const CLAIM_CONFLICT_HISTORY_CAP = 64;

type WorkboardClaimConflictKind =
  | "takeover" // foreign live claim rejected (prior owner kept in event)
  | "claim_on_done" // claim attempt on a card in "done" status (rejected)
  | "claim_on_archived"; // claim attempt on an archived card (rejected)

export interface WorkboardClaimConflictEvent {
  kind: WorkboardClaimConflictKind;
  cardId: string;
  attemptedOwnerId: string;
  priorOwnerId?: string;
  priorExpiresAt?: number;
  at: number;
}

const claimConflictHistory: WorkboardClaimConflictEvent[] = [];

export function recordClaimConflict(event: WorkboardClaimConflictEvent): void {
  claimConflictHistory.push(event);
  if (claimConflictHistory.length > CLAIM_CONFLICT_HISTORY_CAP) {
    claimConflictHistory.splice(0, claimConflictHistory.length - CLAIM_CONFLICT_HISTORY_CAP);
  }
}

export function snapshotClaimConflictHistory(): readonly WorkboardClaimConflictEvent[] {
  return claimConflictHistory.slice();
}

// Module-internal reset seam (knip unused-export ratchet is hard-zero).
function clearClaimConflictHistory(): void {
  claimConflictHistory.length = 0;
}
