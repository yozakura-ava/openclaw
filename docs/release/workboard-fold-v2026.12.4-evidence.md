---
title: "Workboard fold v2026.12.4 evidence"
---

# Workboard fold v2026.12.4 evidence

This record covers Tasks 1–5 of the approved fold plan. It is source-only
evidence plus the staged-build receipts; generated `dist` files are build
outputs and are not committed.

Implementation commit: `5ef55396476`.

## Workboard behavior pin map

The corrected `extensions/workboard/src/store.test.ts` suite is the executable
pin surface. The twelve intent families are mapped below to their assertions:

| Intent | Test assertion evidence |
| --- | --- |
| lifecycle create/update/archive/delete | lifecycle and archive tests in `store.test.ts` |
| claim ownership and strict claim fence | `claims`, `reclaims`, and claimed-card mutation tests |
| bounded owner claims | multiclaim bound tests |
| dispatch and retry handling | `dispatches ready cards` and in-flight retry tests |
| scheduling | `keeps future scheduled cards scheduled until their time arrives` |
| dependency gating and cycle rejection | dependency status, invalid parent, and cycle tests |
| completion and structured handoff | completion notification and structured handoff tests |
| decomposition and child links | decomposition visibility and parent-child link tests |
| notification replay/subscriptions | mixed-sequence replay and subscription deletion tests |
| board/tenant/idempotency scope | board and tenant-scoped idempotency tests |
| claim history and active claims | `behavior pins for slice A` claim-history tests |
| transport-id normalization | `normalizes transport CR/LF characters in store ids` |

The last two pins are intentionally isolated with a fresh store. The CR/LF
normalization fix uses normalized local IDs throughout the link mutation path,
so the probe cannot change the caller's inputs or compare against raw transport
characters.

## Overlay provenance and removal probes

- Session-history admission retry is implemented in
  `src/config/sessions/session-transcript-admission-retry.ts` and invoked from
  `session-transcript-worker-runtime.ts`. The focused tests prove retry only for
  `overloaded`, preserve non-admission failures, and enforce the request
  deadline.
- Target-scoped spawn-model precedence is already present in
  `src/agents/model-selection.ts` and the child-plan path. The visible spawn
  matrix in `src/agents/tools/sessions-spawn-tool.test.ts` proves reviewer
  configuration, main-agent configuration, and same-agent inheritance; an
  explicit model remains the documented final override.
- No byte-swapped generated artifacts were used. Source and tests are the
  provenance boundary for this fold.

## `postedBy` persistence evidence

`postedBy` is optional and additive across the contract, SQLite storage, and
Postgres schema/migration. The focused store test proves write, reopen/read-back,
legacy rows without invented attribution, one-time column addition, and
idempotent reopen. The migration is nullable, so old rows remain unattributed.

## Housekeeping evidence

- `runloop-watchdog` remains retained at
  `/home/ava-agent/.openclaw/canonical-worktrees/runloop-watchdog`.
- `rin-rebase-spike-2026124` remains retained because its tip is not an
  ancestor of the fold (`merge-base --is-ancestor` returned false).
- The staging-window `lancedb` package exclusion was removed from `package.json`
  and the final package build passed.

## Task 5 staging evidence

- Fold fix commit: `cd529675ee934ae71e9c8eb5eb12dcb7a659ad26`.
- Living-kernel host re-pin and rebuild: workspace commit `ec08a44d`; the
  plugin remained enabled, typecheck passed, and 894 tests passed.
- Final fold package build: `pnpm build:package` passed under a 6 GB memory cap
  and 100% CPU quota.
- Final staged CLI: `OpenClaw 2026.12.4`; plugin registry: 184 entries.
- Final soak receipt:
  `data/releases/soak/rc-fold-v2026.12.4-cd529675-final.json`; status green
  with `plugin_load`, `store_migrations`, `scoped_suites`, and
  `changed_surface_smoke`, no failures.
- Supervised staged restart: isolated gateway on loopback port 18791 remained
  active with a new PID after systemd restart; post-restart probe reported the
  gateway reachable. The live gateway was not restarted.
- Rollback drill: restore-from-tarball passed; restored CLI reported 12.4 and
  the restored registry contained 184 plugins. Receipt is in
  `data/releases/rollback-drills.jsonl`.
- The session-retry overlay is marked retired for this fold in the overlay
  manifest; legacy patch files remain provenance-only.

## Validation commands

The final handoff records exact commit SHAs alongside these focused gates:

```text
pnpm exec vitest run extensions/workboard/src/store.test.ts --maxWorkers=1
pnpm exec vitest run src/config/sessions/session-transcript-admission-retry.test.ts --maxWorkers=1
pnpm exec vitest run src/agents/tools/sessions-spawn-tool.test.ts --maxWorkers=1
pnpm tsgo:extensions
pnpm tsgo:core
pnpm exec oxfmt --check <changed source and test files>
pnpm exec oxlint <changed source and test files>
```
