# Gateway dist fold plan — openclaw base 2026.11.6 → v2026.12.4

- Plan date: 2026-12-07 (evidence gathered 15:05–15:30 UTC)
- Owner: Craig · Orchestrator: Ava · Parent tracker: card `ef2a2224-8a54-4ca1-b508-ecd2aed37440`
- Status: EXECUTED 2026-12-08; canonical-main reconciliation held pending
  merge-gate clearance. The live gateway cutover and evidence review are
  recorded in the Ava deployment record.

## Baseline (observed 2026-12-07)

| Fact | Value | Source |
|---|---|---|
| Live release | `openclaw-2026.11.6-port-e1e9d53b` | `readlink /opt/ava-staging/releases/current` |
| Canonical main | `97e743bded9`, clean tree | `git -C openclaw-canonical status -sb` |
| Commits on main, not live | 17 | `git log e1e9d53b..main` |
| Our delta over upstream v2026.11.6 | 22 commits / 47 files | `git rev-list --count v2026.11.6..main` |
| Upstream 11.6 → 12.4 | 11,310 commits / ~31k files | `git diff --stat v2026.11.6 v2026.12.4` |
| Upstream workboard churn | 37 files, +1197 / −1279 | `git diff --stat -- extensions/workboard/src` |
| Files we and upstream both touched | ~25 (17 in workboard) | `comm -12` of name-only diffs |
| Host | 31 GB RAM, 21 GB available, 8 CPU | `free -g`, `nproc` |
| Hygiene gate H1–H4 | LIFTED 2026-11-26 19:25Z (Ava + Craig) | card `658d877b-285f-487d-b4c5-17d77eb7fb5a` |
| H2 overlay-parity debt | both done | cards `ada229cc-…`, `ed72d179-…` |

## Owner decisions (Craig, 2026-12-07)

1. Target base = upstream `v2026.12.4`; keep only custom integrations still needed.
2. Cutover is performed by Craig through Codex from a full handoff document (incl. `openclaw doctor --fix`, plugin pins, post-live checks).
3. memory-lancedb is sunset: remove from production in this fold; corpus **archived outside the live path** (not deleted).
4. Tests run in groups (per vitest project, sequential) in a 6 GB systemd unit — scoped exception to the cpu_guard fence for this cycle; groups over 6 GB are split, never raised.
5. Fold in any carded-but-unimplemented dist fixes.

## memory-lancedb residue (verified)

- Plugin dir gone; `plugins.entries` removed 2026-11-23.
- `"memory-lancedb"` still in the plugins `allow` array (`~/.openclaw/openclaw.json` ~line 1060).
- Corpus `~/.openclaw/memory/lancedb` 1.9 MB on disk.
- Upstream 12.4 still ships `extensions/memory-lancedb` — no breakage either way.

## Phases

### Phase 0 — gates
- Grouped vitest runner built (`481717b4-…`), first run = green result for UNVERIFIED commit `e18dc31b235`.
- Parked watchdog `ed65f610-1a68-4c67-9031-1f4de96ae297` finished + Rin reviewed (commit `9fbc7a1503d`, branch `park/runloop-watchdog-20261207`).
- Staging soak + supervised restart test satisfied (`2188a5b9-908c-4d8e-9b06-48ff7071acc5`).

### Phase 1 — carry forward
The 17 merged commits already on main: workboard claim-fence rewrite + claims confinement (`5bda9041`), verdict self-posting (`fefc020a`), `workboard_link_demote` (`cfbd808f`), reclaim expired-claim handback (`f97257ba`), normalizeId shields + CR/LF strip (`4694aeb1`, `0b6d43e6`), plugin pg errors recoverable + force-exit (`e075d56f`), media completion wake retry cap (`d12bf24b`).

### Phase 2 — build on pristine v2026.12.4 (method decided by Craig 2026-12-07)
Start from the upstream `v2026.12.4` tag and replay our 22-commit delta onto it. No rebase or merge across the ~12k-commit fork/upstream gap.
1. Rebase spike → conflict inventory (`57978bca-143c-4f07-a873-07b00bfdeb68`, Rin) — DELIVERED: 2 of 15 non-merge commits conflict, both entirely in `extensions/workboard` (`88ec6bf4`, `1f33d2de`); non-workboard commits `0110a745`, `b7165fa3`, `d8b8ba96` apply clean and are not already upstream. "Clean" for the other workboard commits is textual only and not a safe auto-merge.
2. Workboard re-port by intent, decomposed after inventory (`dff11061-eb62-4b33-a7fa-10a27f9570a4`, Rin; blocked on the spike card).
3. Custom-integration audit → keep / re-port / drop table (`305e9fd3-a672-44e1-bad6-7490b60fe982`, Satsuki).
4. Tests: per-project groups, sequential, 6 GB units, CPU ≤ 2 daytime.

### Phase 2.5 — staging
Build (memory profile: `data/build-rin-reviews/658d877b-build-memory-profile.md`) → soak battery → plugin-load battery (produces the pin list) → rollback drill against the live tarball → supervised restart test.

### Phase 3 — tarball + Codex handoff
Tarball + sha256, then the handoff document (`0810113e-73e2-4d74-837b-00825a33bb4c`) written from observed values only.

### Phase 4 — cutover (Craig via Codex)
Follows the handoff doc + `docs/runbooks/gateway-release-update-checklist.md` (ws-ava-workspace symlink). Folds: overlay byte-swap to `06263f46` (`62567937-8690-4214-8529-012db8ec40d2`), spawn overlay + T2 probe (`2a41e9e2-e411-4b54-80e8-b742f3c73b03`, candidate), memory-lancedb sunset (`e337b379-9184-4e40-aea5-170d1b50c980`).

### Phase 5 — post-live
Verification battery + closeout (`7131cc3e-99e8-4855-8ada-b42ea70f01bc`), BCA4 re-verification after any cleanup.

## Risks (ranked)

1. **Workboard re-port is judgment work** (~2–5 SP), not mechanical — mitigations: inventory first, decompose, behavior-pin tests before port, design conflicts surfaced to Ava rather than forced.
2. **31k-file upstream delta may break our plugins' API assumptions silently** — mitigation: plugin-load battery on staging with the real plugin set, not just unit-green.
3. **Memory in tests** — mitigation: grouped runner; split oversize groups.
4. **One-shot cutover by a non-Ava executor** — mitigation: handoff doc with observed values, explicit stop-and-escalate conditions, rollback drill row.

## Open decisions

- `2a41e9e2-…` (spawn overlay + T2 probe): now lands in source on the fold branch (card `1b881ab9-5542-4506-bf24-f3154539c9ca`); whether the T2 probe re-run rides this window is still open.

## Phase 2 card set (2026-12-07, after wave 1)

Wave 1 results: runner `481717b4-…` built (e18dc31b235 tests 94/94, peak ~5.5 GiB under a proven 6G limit; in Rin review); spike `57978bca-…` done; audit `305e9fd3-…` done.

Serial lane, Rin (one active claim per agent):
1. `44ab7c8d-1bce-4696-a549-ffd3656889e5` — pristine v2026.12.4 fold branch + non-workboard replay
2. `47cb5939-c55f-46e5-b05c-167c941a1e3f` — workboard slice A, store layer
3. `bc725a84-927b-4ef5-b61d-7e8e49627a07` — workboard slice B, tools layer
4. `01f1596b-6a5d-401b-87d4-526cf2f2adf4` — workboard slice C, behavior pins + test re-pin
5. `1b881ab9-5542-4506-bf24-f3154539c9ca` — dist overlays to source

Parallel lane, Tomoe (after the runner merge):
- `6c8dea34-fc76-4cf6-aa0d-ee817e79bb73` — patches/ + patch-guard reconciliation
- `560866bf-1faa-49a1-ba7b-be57c05b236c` — ava-living-kernel host re-pin + rebuild (Ava review)

Risks added by the audit (source-level only; nothing built or run):
- `ava-living-kernel` pins `openclaw@2026.11.6` and will refuse the new host until re-pointed.
- Our zod security patch disappears silently if upstream's `pnpm-workspace.yaml` is taken as-is.
- The session-retry fix is carried only by a dist overlay today; its manifest provenance is wrong.
- The whole workboard test group will not fit in one 6 GB unit; split by path filter.

Process note: the spike builder committed three artifact-only commits straight to workspace `main` (`5b85e5ed`, `cc15c51c`, `7cb13ea3`) instead of a branch. Flagged, not reverted.

## Owner decisions — Craig, 2026-12-07 20:42Z
- **D1 agents-wait confinement:** Option A — accept upstream 12.4 chat-scoped ownership (fork's incarnation-scoped check is dropped). Builder's rework on rin/replay-2026124 stands as-is.
- **D2 fold lineage:** Option A — at cutover, fold-v2026.12.4 replaces canonical main; old main renamed and kept as a labelled archive branch. Craig re-confirms at cutover time before the swap executes.

## Temporary agent-model pin — Craig, 2026-12-07 20:50Z
- Sprint-scoped ONLY (dist fold v2026.12.4 phase 2): subagents rin + tomoe pinned to primary `openai/gpt-5.6-luna` in ~/.openclaw/openclaw.json. NOT a long-term model correction.
- REVERT at sprint close from backup `~/.openclaw/openclaw.json.bak-agent-model-20261207T2049Z` (rin -> zai/glm-5.3, tomoe -> zai/glm-5.3-flash).

## Execution addendum — 2026-12-08

The approved cutover plan was executed from `/home/ava-agent` as `ava-agent`.
The validated artifact is `openclaw-2026.12.4-cd529675.tgz` with SHA-256
`703e71b9408db627b2912039ad833cea7dc7158f4e2d2a0747d1c68404652b28`; the
canonical binding receipt is
`data/releases/artifacts/openclaw-2026.12.4-cd529675-integrity.json`.
The fold's deployed code tip for this execution is
`80c59781e91c138d8b92d03a121c0e664f7ec483`, with source candidate
`cd529675ee934ae71e9c8eb5eb12dcb7a659ad26`. The evidence binding was finalized
by commit `77296b107fa73b0c6247aa96e90b784a598bd137`; any later tip under review
is documentation-only after that binding, and the source-code tree is unchanged
across the range.

The exact-code-tip soak receipt is committed at
`data/releases/soak/rc-fold-v2026.12.4-cd529675-final.json`; it records green
plugin-load, store-migration, scoped-suite, and changed-surface checks against
 the Ava-owned staging view of the release. Its evidence binding records the
 deployed code tip and the unchanged-source relationship. The live gateway is
 healthy. Rin clearance was verified for the exact reviewed tip, and the
 approved D2 fold replacement moved canonical `main` to that tip; the prior
 main remains preserved as `backup/main-pre-fold-v2026124`.
