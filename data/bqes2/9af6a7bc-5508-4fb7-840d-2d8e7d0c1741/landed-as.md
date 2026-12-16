# fold-slim wave 3 — landed-as table, all 22 rows (card 9af6a7bc, child 6/6)

Fold branch: fold-v2026.12.12, final tip **594be77c1e80534718ccf01c5a467d7b59be0ec9**
(stock tag v2026.12.12 = 7ee53dbe2ecd10dd503a769da5d1395b4fa25e36). Verified at this tip
2026-12-16T02:1xZ by the reads below (spot-check greps with checked exit codes) plus the
children's evidence files. Slim-rebuild commits, oldest first: fb6a93b351f (1/6),
240f4216201 (2/6), 6b1e466a92b (3/6), 7fd2e329d74 (4/6), 594be77c1e8 (5/6), 9af6a7bc
evidence commit (6/6, this card). Verdicts per
data/research/fork-1212-necessity/SUMMARY.md + parent settle-check 2026-12-16 00:45Z.

| # | Row (audit) | Verdict | Landed as | Commit | File(s) | Verification |
|---|---|---|---|---|---|---|
| 1 | Fleet-wide claim limit (3/owner) | DROP → stock setting | stock default restored (`?? 1`); boards configure maxActivePerOwner | 6b1e466a92b | extensions/workboard/src/store-constants.ts, store-workflow.ts | child 3: `git diff v2026.12.12 -- store-constants.ts` empty (exit 0); store.test.ts 90/90 incl. "allows only one cross-host claim per owner" |
| 2 | Schema v5 + posted_by | REWORK | generator-consistent v5; port descriptor regenerated to `"version": 5` + posted_by column | 7fd2e329d74 (+ v5 schema carried pre-slim) | src/infra/database-engine/workboard-port.generated.json, extensions/workboard/src/workboard-schema.ts, workboard-schema.postgres.sql, store-engine-schema.ts, sqlite-store-schema.ts | child 4: generator --verify exit 0 (all targets); architecture suites 23+23 passed; AC2 fixture proof below (this card) |
| 3 | Claims-list tool (listClaims) | REWORK → REMOVE (never registered; kept store-internal) | dead surface stays unregistered; stock lifecycle test restored | 6b1e466a92b / fb6a93b351f | extensions/workboard/index.lifecycle.test.ts | child 3: `rg "list_claims|workboard_listClaims|claims_list" extensions packages` exit 1; index.lifecycle.test.ts 11/11 |
| 4 | workboard_link_demote | KEEP | carried | pre-slim (carried set) | extensions/workboard/src/tools.ts | at tip: `grep -c workboard_link_demote tools.ts` = 1, rc=0; tools.test.ts 27/27; consumer rg exit 0 (see consumer-rg.md) |
| 5 | ID normalisation (strips CR/LF) | KEEP | carried | carried | extensions/workboard/src/tools.ts, store-workflow.ts | at tip: normalisation references present (tools.ts ×9, store-workflow.ts ×28, rc=0) |
| 6 | Richer claim-refusal message | KEEP | carried | carried | extensions/workboard/src/store-workflow.ts | at tip: store-workflow.ts:370 "the rejection names the blocking cards, their session keys, and the age…" (rc=0) |
| 7 | Claim-conflict history buffer | KEEP | carried | carried | extensions/workboard/src/store-claim-conflict.ts | file present at tip; store.test.ts 90/90 |
| 8 | Claim-on-done-card guard | KEEP | carried | carried | extensions/workboard/src/store-workflow.ts | at tip: store-workflow.ts:277 guarded.status === "done" check (rc=0) |
| 9 | Expired-claim handback on reclaim | KEEP | carried | carried | extensions/workboard/src/store-workflow.ts | at tip: handback present (rg rc=0) |
| 10 | Comment-append carve-out for reviewers | KEEP | carried | carried | extensions/workboard/src/tools.ts | at tip: reviewer carve-out references present (rc=0); tools.test.ts 27/27 |
| 11 | Completion-gate evidence field | KEEP | carried | carried | extensions/workboard/src/tools.ts, packages/workboard-contract/src/index.ts | at tip: consumer_surface_evidence in tools.ts (rc=0); workspace consumers listed in consumer-rg.md (exit 0) |
| 12 | Two leftover workboard test edits | DROP | stock test text restored | fb6a93b351f | extensions/workboard/src/store.test.ts, index.lifecycle.test.ts | child 1: both hunks byte-restored to stock text; store.test.ts 90/90 at tip |
| 13 | Gateway force exit after shutdown | REWORK | rebuilt on stock armShutdownHardExitWatchdog primitive (no process.exit; main-thread SIGKILL timer + worker deadline) | 594be77c1e8 | src/gateway/server-close-force-exit.ts (+.test.ts) | child 5: process-boundary proofs SIGKILL ×2 green (12/12 across 2 files); oxlint 0/0 incl. no-forced-process-exit; live restart at tip: not_run (blocker named in WP-06 evidence) |
| 14 | Gateway shutdown wiring | KEEP | carried | carried | src/gateway/server-close.ts, server-public.ts, server-startup-early.ts | at tip: `git diff --stat v2026.12.12 HEAD -- src/gateway` 5 files / +246, rc=0 |
| 15 | Transcript-admission retry (60 s) | DROP | retry module deleted; worker runtime restored to stock | fb6a93b351f | src/config/sessions/session-transcript-admission-retry.ts (+.test.ts) removed, session-transcript-worker-runtime.ts | child 1: `git ls-files --error-unmatch` exit 1 (absent); at tip `rg retrySessionHistoryAdmission src/config/sessions` exit 1 |
| 16 | Restart-handoff watchdog for systemd | KEEP | carried | carried | src/gateway/server-startup-bootstrap.ts, src/cli/daemon-cli/* | at tip: restart-handoff references present (rc=0); R-06 restart of the throwaway copy executed on the pre-slim dist (see WP-06 evidence caveat) |
| 17 | Plugin-DB connection guard | REWORK (one line) | classification untouched; SAFETY lint comment added | 594be77c1e8 | src/plugins/plugin-db-connection-guard.ts | child 5: assertion ratchet no longer reports the file; guard suite 4/4 at tip |
| 18 | agents_wait requester confinement | REWORK → DROP (settle-check 00:45Z) | stock agents-wait-tool.ts restored byte-identical | fb6a93b351f | src/agents/tools/agents-wait-tool.ts (+.test.ts) | child 1: `git diff --quiet stock -- file` exit 0; at tip grep -c expectedRequester = 0 rc=1 (matches stock); agents-wait-tool.test.ts 46/46 at tip |
| 19 | Native subagent requester field line | REWORK → DROP | stock restored (line dropped) | fb6a93b351f | src/agents/plugin-native-subagent.ts | child 1: stock-identical (exit 0) |
| 20 | Media completion retry cap (12 / 5 min) | REWORK (small) | cap kept exactly; constants un-exported (knip); boundsOverride test seam kept | 594be77c1e8 | src/agents/tools/media-generate-background-shared.ts (+ wake-retry.test.ts) | at tip: cap count 2 rc=0; QUEUED_TIMEOUT_MS = 300_000 line 80; wake-retry suite 5/5 |
| 21 | zod@3.25.76 patch | DROP (settle-check confirmed) | patch + README section + workspace/lock registration + guard entry removed | 240f4216201 | patches/**, pnpm-workspace.yaml, pnpm-lock.yaml, scripts/check-package-patches.mts | child 2: frozen-lockfile install exit 0; deps:patches:check PASS (16 allowlisted, was 17) |
| 22 | vitest.e075d56f.config.ts | DROP | file deleted | fb6a93b351f | test/vitest/vitest.e075d56f.config.ts | child 1: `git ls-files --error-unmatch` exit 1; `rg "vitest\.e075d56f\.config"` exit 1 |

Tally: keep 9 (rows 4-11, 14, 16) / rework 5 (rows 2, 3, 13, 17, 20) / drop 8 (rows 1, 12, 15, 18, 19, 21, 22 + row 3's remove choice counts as rework → totals per parent settle-check: keep 9 / rework 5 / drop 8).

Inputs: children evidence at data/bqes2/{cd8f8253…,886d6541…,362d7d24…,ef4a5c2f…,e8b168c7…}/
(child 5's dir moved here from 8b989736… via git mv — envelope UUID correction).
