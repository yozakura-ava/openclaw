# fold-slim 3/6 — landed-as (card 362d7d24-4cdf-4557-b13c-3434ae649eac)

Base: 240f4216201 (fold-slim(2/6)) on fold-v2026.12.12. Worktree: /home/ava-agent/.openclaw/canonical-worktrees/fold-v2026.12.12 (git fetch run before work).

## Row 1 — fleet claim limit: DROP → stock setting (LANDED)

- Change: `extensions/workboard/src/store-constants.ts` — `workboardBoardOwnerSlotLimit` restored to stock: `return board?.orchestration?.maxActivePerOwner ?? 1;` (fork comment "Fleet default 3 (owner directive 2026-11-25, card 7935f55f)" removed). Boards configure the bound at cutover — not in this card.
- Companion comment fix in `extensions/workboard/src/store-workflow.ts` (describeOwnerSlotHolder): "(board limit, fleet default 3)" → "up to the board's maxActivePerOwner limit" — stale fleet reference only, no behaviour change.
- AC1 proof:
  - `git diff v2026.12.12 -- extensions/workboard/src/store-constants.ts` → EMPTY (exit 0): stock-equivalent.
  - `rg -n 'fleet default|fleet-wide' extensions/workboard packages/workboard-contract` → no hits, exit 1 (checked).
  - `rg -n -i 'maxActivePerOwner|claim.?limit|claims.?per|MAX_CLAIMS' extensions/workboard packages/workboard-contract/src/index.ts` → only stock-style per-board knob sites (tools-orchestration schema, store-board-normalizers, contract index.ts:385) + the fence enrichment comments; no fleet symbol.
- Child-1 expected red now green: store.test.ts "allows only one cross-host claim per owner" (line ~386) passes — under stock default 1 the second host's claim is refused.

## Row 3 — claims-list tool (`listClaims`): REMOVE (dead surface already gone; listClaims kept as store-internal diagnostics)

- Choice: REMOVE (not finish). Registering `workboard_claims` would need plugin.json + workspace-access + tools.ts + inventory/protocol regen — new API surface, exactly what the card says to avoid.
- State found on this branch: the dead `workboard_claims` test filter reported by the audit (`index.lifecycle.test.ts` filtering a name absent from `WORKBOARD_CARD_TOOL_NAMES`, CI job 152977903909 TS2367) is already gone — child 1 restored the stock lifecycle test: `git diff v2026.12.12 -- extensions/workboard/index.lifecycle.test.ts` → EMPTY (exit 0). The tool itself was never registered on this branch.
- AC2 proof (checked exit statuses):
  - `rg -rn 'workboard_claims' . --glob '!node_modules' -l` → only `data/bqes2/cd8f8253-.../landed-as.md` (prior evidence doc, not code). No code references.
  - `rg -n 'list_claims|workboard_listClaims|workboard_list_claims|claims_list' extensions packages` → no hits, exit 1.
  - `rg -n 'listClaims' extensions/workboard/src --glob '!store.test.ts'` → only `store-workflow.ts` (store method + `WorkboardClaimSummary` type). Stock v2026.12.12 has no listClaims (git grep exit 1) — it remains a store-internal diagnostics surface exercised by store.test.ts:2953-2956, per the audit's rework option B.

## AC3 — checks (scoped; cpu_guard.sh/run_test_scope.sh unreadable in sandbox — substituted `taskset -c 0,1` + isolation vars inside the command, per dispatch note)

- store.test.ts: `env NODE_OPTIONS=--max-old-space-size=4096 OPENCLAW_STATE_DIR=/tmp/wb-test-state OPENCLAW_CONFIG_PATH=/tmp/wb-test-state/config.json taskset -c 0,1 ./node_modules/.bin/vitest run extensions/workboard/src/store.test.ts --reporter=dot` → **Test Files 1 passed (1), Tests 90 passed (90)**, 82.4s. Includes "allows only one cross-host claim per owner" and listClaims tests. (First attempt with `--reporter=basic` failed to resolve the reporter name — rerun with `--reporter=dot`; throwaway fixture DB under /tmp only, no live state.)
- Changed-files tsc: scoped `node scripts/run-tsgo.mjs -p test/tsconfig/tsconfig.workboard-slim.json` (temp tsconfig extending tsconfig.extensions.test.json, include narrowed to extensions/workboard/** tests + d.ts; deleted after run, not committed) → **exit 0**. Full-project tsgo twice exceeded the shared exec memory budget (3782 MiB), hence the scoped substitution.

## Hard rules

No gateway restart, no /opt/ava-staging, no live DB (throwaway /tmp fixtures only), no main/.github touches, no history rewrite; push fold-v2026.12.12 only. HR5 scoped tests only; HR50 checked exit statuses.
