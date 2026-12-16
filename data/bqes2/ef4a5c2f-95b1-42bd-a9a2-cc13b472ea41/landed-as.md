# fold-slim 4/6 — landed-as (card ef4a5c2f-95b1-42bd-a9a2-cc13b472ea41, row 2 REWORK)

Base: 6b1e466a92b (fold-slim(3/6)) on fold-v2026.12.12. Worktree: /home/ava-agent/.openclaw/canonical-worktrees/fold-v2026.12.12 (git fetch run before work).

## What landed

Row 2 capability (schema v5 + `posted_by` card attribution) rebuilt on upstream's generator mechanism. State found on the branch: `extensions/workboard/src/workboard-schema.ts` (SCHEMA_VERSION = 5, WORKBOARD_SCHEMA_SQL with `posted_by`), the generated DDL `extensions/workboard/src/workboard-schema.postgres.sql` (already v5 with `"posted_by" text COLLATE "C"`, loaded by the engine via `workboard-postgres-schema.ts` — no hand-written DDL path), the v4→v5 `postgresMigrations` rows in `store-engine-schema.ts`, and the SQLite lineage in `sqlite-store-schema.ts` (ALTER TABLE ADD COLUMN + `schema-4`/`schema-5` migration rows) were already generator-consistent. The one stale generator artifact was **`src/infra/database-engine/workboard-port.generated.json`** — still at `"version": 4`, missing the `posted_by` column in the `workboard_cards` descriptor tables, with stale byte offsets/hashes. That is exactly the red from run 49666106531 ("architecture: schema 4 vs 5"): the descriptor the port inspector (port-descriptor.ts:199-207 strict coverage check) reads disagreed with the generated schema, so any workboard DB with `posted_by` failed coverage.

## AC1 — generator outputs, zero drift

- Generator run (regeneration): `taskset -c 0,1 env OPENCLAW_SANDBOX=1 CI= node --import ./scripts/tsx.mjs scripts/generate-postgres-schema.mts --target workboard` → "Generated extensions/workboard/src/workboard-schema.postgres.sql" + "Generated src/infra/database-engine/workboard-port.generated.json", **exit 0**.
- Regenerate-and-diff zero drift (post-commit equivalent): `node --import ./scripts/tsx.mjs scripts/generate-postgres-schema.mts --target workboard --verify` → "workboard-schema.postgres.sql: up to date" + "workboard-port.generated.json: up to date", **exit 0**.
- Other generator targets on the same tip: `--target canonical --verify` **exit 0**; `--target logbook --verify` → both files "up to date", **exit 0**.
- Port descriptor diff vs base: `"version": 4 → 5`; `posted_by` column entry added to the `workboard_cards` descriptor table (name "posted_by", type text, nullable true, identity false, default null); byte offsets/hash block updated (6963→6995 etc.). DDL byte-identical to what the generator had already written.

## AC2 — architecture check + DDL

- Scoped architecture check (local equivalent of the CI red): `taskset -c 0,1 env NODE_OPTIONS=--max-old-space-size=3072 OPENCLAW_SANDBOX=1 CI= node scripts/run-vitest.mjs run test/scripts/generate-postgres-schema.test.ts test/scripts/sqlite-schema-catalog-equivalence.test.ts` → **Test Files 1+1 passed, Tests 23 passed + 23 passed** ("keeps the complete workboard artifact current and uses the admitted search path" included), 48.63s, **exit 0**. (This is the same pair `npm run db:postgres:check` runs before its three generator --verify invocations; all three verifies above are exit 0.)
- Generated DDL parses/validates: the generator itself asserts the catalog and writes the file only after checks (assertPostgresCatalog etc.); the passing verify + the 23-test suite cover the DDL round-trip.
- Port-strictness consumers green: `src/infra/database-engine/workboard-port-descriptor.test.ts` + `port-provider-imports.test.ts` → 2/2 passed, exit 0.

## AC3 — throwaway fixture proof (never the live DB)

`taskset -c 0,1 env NODE_OPTIONS=--max-old-space-size=1024 OPENCLAW_SANDBOX=1 node --import ./scripts/tsx.mjs /tmp/ac3-fixture-ef4a5c2f.mts` → **exit 0**, throwaway DBs under `/tmp/wb-fixture-ef4a5c2f-2Ral33/`:

```
FRESH migrations: [{"id":"schema-4"},{"id":"schema-5"}] posted_by: true SCHEMA_VERSION: 5
LEGACY migrations: ["schema-3","schema-4","schema-5"] posted_by column: true card posted_by: operator:ava
```

Fixture A = fresh DB opened by the rebuilt plugin (`createWorkboardDatabase`): migration rows schema-4/schema-5, `posted_by` present. Fixture B = legacy schema-3-generation DB (v4 SQL shape, no `posted_by`, pre-seeded `schema-3` + `schema-4` rows as the stock v4 bootstrap wrote them) opened by the rebuilt plugin: migrated to schema-5, `posted_by` column added, and a round-tripped card reads back `posted_by = "operator:ava"`. Full live-content proof remains child 6's.

## AC4 — scoped tests + changed-files tsc

- `extensions/workboard/src/store-engine-schema.test.ts` ("introduces posted_by only at v5 and connects the v3/v4/v5 shapes") → 1/1 passed, exit 0.
- `extensions/workboard/src/store.test.ts` → **90/90 passed**, exit 0 (incl. posted_by attribution/migration tests).
- `sqlite-store-records.test.ts` + `sqlite-store-write.test.ts` → passed in the same run, exit 0.
- Changed-files tsc: only `src/infra/database-engine/workboard-port.generated.json` changed (data, not TS), so the TS program is byte-identical to base; scoped check run anyway: `node scripts/run-tsgo.mjs -p test/tsconfig/tsconfig.ef4a5c2f.tmp.json` (temp config extending tsconfig.extensions.json, rootDir ../.., include = the changed file's TS consumers: workboard-port.ts, workboard-port-descriptor.ts, port-descriptor.ts, database-port-api.ts, store-engine-schema.ts, workboard-postgres-schema.ts, sqlite-store-schema.ts, sqlite-store-records.ts, sqlite-store-write.ts, plus src/**/*.d.ts; deleted after run) → **exit 0**. Full-project tsgo/tsc repeatedly exceeded the shared exec memory budget (3782 MiB; another resident build holds ~6 GB), hence the scoped substitution. cpu_guard.sh/run_test_scope.sh unreadable in sandbox — substituted `taskset -c 0,1` + isolation vars inside each command per the dispatch note.

## AC5 — evidence

This file under `data/bqes2/ef4a5c2f-95b1-42bd-a9a2-cc13b472ea41/landed-as.md`.

## Hard rules

No gateway restart, no /opt/ava-staging, no live DB (throwaway /tmp fixtures only), no main/.github touches, no history rewrite; push fold-v2026.12.12 only. HR5 scoped tests only; HR50 checked exit statuses. Card left for review (not completed by builder).
