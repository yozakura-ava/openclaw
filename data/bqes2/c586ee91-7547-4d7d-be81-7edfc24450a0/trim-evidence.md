# CI + Dependabot trim evidence — card c586ee91-7547-4d7d-be81-7edfc24450a0

Date: 2026-12-15 ~20:30–21:00Z. Builder: tomoe. Base: fold-v2026.12.12 @ 2d6cd8220870d2b84863faa431b1755092501448.
Amended set per card notes (Ava-approved 2026-12-15): 114 REMOVE / 11 TRIM / 8 KEEP = 133.

## Reconciliation (verified against tree before acting)

- `git ls-tree -r --name-only HEAD -- .github/workflows/` at base = **133** files.
- Census REMOVE SET (102, re-verified name-by-name against tree; all present) + 12 amendment moves
  (9 mantis-*, ci-build-artifacts-testbox.yml, clawsweeper-dispatch.yml, vitest-cache-warm.yml) = **114 REMOVE**.
- TRIM (11): ci.yml (precise trim) + census TRIM survivors codeql.yml, codeql-critical-quality.yml,
  node-runtime-compat.yml, node-runtime-conformance.yml, openclaw-performance.yml,
  plugin-init-scaffold-validation.yml, postgres-conformance-weekly.yml, sandbox-common-smoke.yml
  (schedule trigger removed only) + security-review.yml, iroh-ffi-audit.yml (schedule removed, dispatch-only kept).
- KEEP untouched (8): browser-mcp-contract, dependency-audit, iroh-ffi, iroh-node, opengrep-precise,
  opengrep-precise-full, real-behavior-proof, workflow-sanity.
- Post-change `ls .github/workflows | wc -l` = 19. 133 − 114 = 19 ✓.

## Row re-verification (card rule: contradiction = stop)

- Automated check: every REMOVE/TRIM/KEEP row exists; census `†` schedule flags confirmed present in
  each marked file; all TRIM files retain workflow_dispatch. **Result: no contradictions; no rows stopped.**
- Census discrepancy noted (non-blocking): census claims ci.yml has "no pull_request trigger"; the file does have
  `pull_request` (paths) in `on:`. The trim reason (hourly `23 * * * *` schedule) is confirmed true, so the row
  proceeded; the pull_request trigger was left intact.

## ci.yml precise trim

- Removed only `schedule: cron "23 * * * *"` from `on:`; workflow_dispatch (incl. target_ref) kept; pull_request kept.
- Removed jobs with non-Linux runs-on: checks-windows, macos-node, macos-swift, macos-swift-packages,
  ios-build, ios-screenshot-capture (42 → 36 jobs).
- Forced caller removals (AC3 "no workflow_call target deleted without callers"):
  - `published-driver-update` (called deleted ci-published-driver-update.yml)
  - `seal_release_child_evidence` in ci.yml and in openclaw-performance.yml (called deleted full-release-child-evidence.yml)
- Minimal needs pruning: removed dropped-job names from `needs:` of ci-gate, pr-failure-report and others;
  inlined YAML anchor `ios_screenshot_capture_gate` at its single alias site (anchor lived in a removed job).
- Proof (checked): no remaining job `needs:` a removed job; no `needs.<removed>.` context references remain;
  ci-gate present with 33 needs, all resolving. Kept lint/test/smoke jobs untouched.

## dependabot.yml

Kept: npm (/) weekly, open-pull-requests-limit 5, cooldown/groups/registries preserved;
github-actions (/) weekly, open-pull-requests-limit 3. Removed: swift x4 (/apps/macos, /apps/shared/OpenClawKit,
/apps/macos-mlx-tts, /apps/swabble), gradle /apps/android, docker /. Parses (PyYAML, 2 updates entries).

## AC1/AC2/AC7 — delta proof

`git diff --name-only 2d6cd8220870d2b84863faa431b1755092501448 <new-tip>` =
114 deleted workflow files (REMOVE set) + 11 modified workflow files (TRIM set incl. ci.yml and the two forced
caller-removal hosts) + .github/dependabot.yml + data/bqes2/c586ee91-7547-4d7d-be81-7edfc24450a0/trim-evidence.md.
Nothing else. R-01..R-08 stamp scope untouched (AC7 holds: delta is CI/Dependabot/evidence-only).
Note: AC2 wording lists "removed workflows + dependabot + evidence"; the 11 TRIM modifications are part of the
amended set and are listed here explicitly.

## AC3 — checks (commands + results)

- Parse sweep: PyYAML safe_load over all 19 remaining workflows → 0 errors; dependabot.yml parses (2 entries).
- actionlint not installed on this host; PyYAML parse sweep used as the available equivalent.
- Kept→removed references: after forced caller removals, grep over remaining workflows = none
  (`uses: ./.github/workflows/<removed>` = 0; `workflows: [...]` lists = 0 clean).
- ci.yml needs-graph integrity: all `needs:` targets exist; no kept job needs a removed job.

## AC4 — scoped search result (honest report; HR50 scoped paths only)

Command: `grep -r -n -F -f /tmp/removed-basenames.txt docs/ scripts/` (114 removed basenames as fixed strings;
scoped to docs/ and scripts/ only). **Exit 0 — matches found.** ~200+ references remain in docs/ (upstream
release/QA documentation: full-release-validation, qa-runners, ci/local-proof, mantis runbooks, etc.) and scripts/
(dead upstream release/QA automation: release-publish-children.sh, frv*.mjs, mantis/*, ci-policy tests, etc.).
These files are outside AC1's allowed_files (workflows + dependabot + evidence only), so they were NOT edited.
Interpretation for reviewer: the references are inert docs and never-invoked fork scripts, not active wiring;
the workflows they name no longer exist. Full docs/scripts cleanup needs its own approved card.

## AC6 — not executed by builder (orchestrator owns CI dispatch).

## AC8 — HARD FACT

The default branch is **main**. GitHub runs Dependabot version updates and workflow `schedule:` triggers only from
the default branch. This trim lives on fold-v2026.12.12 and therefore does NOT stop today's Dependabot burn or
scheduled workflow burn until card 30e37bf1-3861-4ca8-8963-502754cb23bb promotes the branch to default —
or Craig pauses Dependabot / disables Actions at repo level. main was not touched; the 8 open Dependabot PRs
were not closed (Craig's dispositions pending).

## Constraints honored

No merge, no main touch, no CI dispatch, no gateway/release-dir contact; scoped work only; CPU guard n/a (no heavy jobs).
