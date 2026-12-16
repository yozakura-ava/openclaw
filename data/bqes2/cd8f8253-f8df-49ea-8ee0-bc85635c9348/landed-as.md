# fold-slim 1/6 — DROP restores, rows 12/15/18/19/22 (card cd8f8253-f8df-49ea-8ee0-bc85635c9348)

Branch: fold-v2026.12.12, base tip 13c275b3029e7deec0593bc42136e77034bc94d7, stock tag 7ee53dbe2ecd10dd503a769da5d1395b4fa25e36.
Board state: claim dep-gated by parent 49ae8993 (status todo by design); worked tokenless per workboard-claim-dep-gate.

## Row-by-row landed-as (stock tag = ST)

| Row | File(s) | Action | Verification |
|---|---|---|---|
| 18 | src/agents/tools/agents-wait-tool.ts | checkout ST | `git diff --quiet ST -- <file>` exit 0 |
| 18 | src/agents/tools/agents-wait-tool.test.ts | checkout ST | same, exit 0 |
| 19 | src/agents/plugin-native-subagent.ts | checkout ST (drops `expectedRequester` line) | same, exit 0 |
| 15 | src/config/sessions/session-transcript-worker-runtime.ts | checkout ST | same, exit 0 |
| 15 | src/config/sessions/session-transcript-admission-retry.ts (+.test.ts) | `git rm` | `git ls-files --error-unmatch` exit 1 (untracked/absent) |
| 12 | extensions/workboard/src/store.test.ts | two hunks restored to ST text: re-added `findCardIdsByPrefix` mock line; re-added stock test "allows only one cross-host claim per owner" | grep lines 110 / 386 |
| 12 | extensions/workboard/index.lifecycle.test.ts | checkout ST (drops dead `workboard_claims` filter, fixes TS2367) | `git diff --quiet ST -- <file>` exit 0 |
| 22 | test/vitest/vitest.e075d56f.config.ts | `git rm` | `git ls-files --error-unmatch` exit 1 |

## AC1 — stock-identity diffs (all exit 0 = identical)
`git diff --quiet 7ee53dbe2ecd -- src/agents/tools/agents-wait-tool.ts src/agents/tools/agents-wait-tool.test.ts src/agents/plugin-native-subagent.ts src/config/sessions/session-transcript-worker-runtime.ts extensions/workboard/index.lifecycle.test.ts` → identical individually (exit 0 each). Retry files + vitest lane: not tracked (exit 1). store.test.ts still differs from stock ONLY in hunks owned by other rows (schema v5 / posted_by / claims pins — children 3/4); the two row-12 hunks are byte-restored ST text.

## AC2 — scoped tests (run-vitest wrapper OOM-killed by the shared exec memory budget, so direct `./node_modules/.bin/vitest run --maxWorkers=1 --no-file-parallelism`, `taskset -c 0,1`, `NODE_OPTIONS=--max-old-space-size=2300` inside the command; scripts/cpu_guard.sh is not readable from this sandbox — permission denied — noted as deviation)
- extensions/workboard/index.lifecycle.test.ts: 11 passed (53.2 s)
- src/agents/tools/agents-wait-tool.test.ts: 46 passed (34.6 s)
- src/agents/tools/agents-wait-tool.native.test.ts: 4 passed (48.3 s) [stock-identical file]
- extensions/workboard/src/store.test.ts: 89 passed / 1 FAILED — the failure is the restored stock test "allows only one cross-host claim per owner", which the card itself marks "valid again once row 1 drops": it red-pins the fork's fleet default 3 still present in store-constants.ts (`?? 3`), owned by the workboard-tools child. Expected transient red at this tip; greens when row 1 lands.
- tsc: `node scripts/run-tsgo.mjs -p tsconfig.core.json --incremental` exit 0; `-p tsconfig.extensions.json --incremental` exit 0. (Stale dist-artifacts.lock from dead PID 3909439 was verified dead and removed per the tool's own instruction.)

## AC3 — scoped rg (checked exit statuses)
- `rg -n expectedRequester src/agents src/config/sessions` → 1 hit: src/agents/tools/agents-wait-tool.native.test.ts:24 — exit 0, but that file is byte-identical to stock (`git diff --quiet ST -- <file>` exit 0; `git grep expectedRequester ST -- src/agents` hits the same file/line). No fork-added references remain.
- `rg -n 'retrySessionHistoryAdmission|session-transcript-admission-retry' src/config/sessions` → exit 1 (none).
- `rg -n 'vitest\.e075d56f\.config' --glob '!data/bqes2/**' .` → exit 1 (none). (Plain `e075d56f` hits in src/gateway/src/plugins are the unrelated bug-diagnosis id, out of scope.)

## AC4 — this file.
