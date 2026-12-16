# fold-slim 5/6 — landed-as (card 8b989736-0d6f-460e-b657-3ce19c881637)

Worktree: /home/ava-agent/.openclaw/canonical-worktrees/fold-v2026.12.12, branch fold-v2026.12.12, base tip 7fd2e329d7401c325cbb6b71798d4583971b29f2 (origin fetched before build).

## Row 13 — gateway force-exit after shutdown (rebuilt on stock primitive)
- `src/gateway/server-close-force-exit.ts`: `armGatewayShutdownForceExit` no longer uses
  forced termination (banned by `no-forced-process-exit`, V8 worker-join deadlock class).
  It now arms the stock `armShutdownHardExitWatchdog` primitive
  (`src/cli/gateway-cli/shutdown-hard-exit.ts`): main-thread timer SIGKILL at the grace
  deadline (5 s default kept) + independent worker thread holding an absolute monotonic
  deadline, so the guarantee survives both the stray-handle retain and a solidly blocked
  main thread (7-h-hung-shutdown incident class). `resolveGatewayForceExitArming` gate
  unchanged (restart / embedded / opt-out / Vitest stay disarmed). Returns the watchdog
  handle for future cancellation needs; `src/gateway/server-close.ts` call site unchanged.
- `src/gateway/server-close-force-exit.test.ts`: rewritten to process-boundary proofs —
  (1) stray-handle child → stderr "forcing SIGKILL", exit by signal SIGKILL;
  (2) `while(true)` blocked-main child → SIGKILL from the worker deadline alone;
  arming-decision matrix retained (vitest why-string updated).

## Row 17 — plugin-DB connection guard
- `src/plugins/plugin-db-connection-guard.ts`: error classification untouched (57P01/57P03/
  57P05/08003/08006 + message RE). One-line class of change: added the ratchet-required
  `// SAFETY:` line above the `(candidate as { message?: unknown } | null)?.message`
  assertion (assertion-safety ratchet requires it immediately above or same line).

## Row 20 — media completion retry cap kept; test-only exports fixed
- `src/agents/tools/media-generate-background-shared.ts`: cap kept exactly
  (12 attempts / 300 000 ms queued window). The two constants un-exported (knip
  unused-export is hard-zero; only consumers were this module and its test) with a
  comment naming the ratchet and the `boundsOverride` test seam.
- `src/agents/tools/media-generate-background-shared.wake-retry.test.ts`: constant-import
  assertions replaced by a default-bounds-path smoke test; cap/deadline behavior proofs
  (boundsOverride seams) unchanged.

## Evidence (this worktree, environment substitutions cited)
- Substitutions: cpu_guard.sh/run_test_scope.sh unreadable → `taskset -c 0,1` +
  `OPENCLAW_TEST_ISOLATION=1` + `node --max-old-space-size=1024` INSIDE the command;
  full-project tsc/tsgo exceeds shared RAM → temp narrowed `tsconfig.fold-slim-5.tmp.json`
  (extends ./tsconfig.json, 6 changed-file includes + `src/types/qrcode.d.ts`, lib ESNext
  to match full-project semantics) via `node scripts/run-tsgo.mjs -p <tmp>` (removed after).
- Targeted vitest run (3 files, pre-comment-fix): `Test Files 3 passed (3); Tests 16 passed (16)`.
- Targeted vitest re-run after test-file edit (force-exit + wake-retry):
  `Test Files 2 passed (2); Tests 12 passed (12)` (both SIGKILL process proofs green).
- Scoped tsc (tsgo): exit 0, no errors.
- Scoped oxlint (.oxlintrc.json incl. boundary guards) over all 5 touched files:
  `Found 0 warnings and 0 errors` (includes `no-forced-process-exit` on the rebuilt file).
- Assertion-safety ratchet: `plugin-db-connection-guard.ts` no longer reported. Ratchet run
  still exits 1 on four files OUTSIDE this card's rows (extensions/nostr/browser/controller.ts,
  extensions/workboard/src/tools.ts, ui/src/app/notifications-auto-prompt.ts,
  ui/src/pages/chat/chat-state-page.ts) — pre-existing at base tip, untouched here.
- Scoped rg for forced termination in all 5 touched files: `rg -n "process\.exit" <file>`
  → exit 1 (no matches) for every touched file.
- Card 8b989736 not readable via workboard tools from this session (not found in board
  list); worked tokenless per dispatch (dep-gated on open parent), NOT completed here.
