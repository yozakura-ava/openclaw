# Gateway dist overlay — 2026.11.3 session-history admission retry

Owner-authorized temporary overlay for the **installed gateway release**, not a
pnpm dependency patch. It is not registered with patch-package: apply it after
installing/updating the gateway dist, as described below.

Current target build: upstream 2026.11.6 (first applied to the
`openclaw-2026.11.6-port-e1e9d53b` release on 2026-11-25). Hash records,
superseded records and provenance live in `MANIFEST.md` next to this file.

## Bug

Cold boot crash-looped while projecting session history:

```text
WorkerTaskError: worker task capacity reached
code: overloaded
```

After the 21 agent databases were prepared, `sessions.projection` released
session-history reads onto the process-global transcript worker lanes at once.
The pool's bounded admission (shipped limits: 128 pending tasks / 256 MiB
pending input) rejected the excess with `overloaded`, and the caller treated
that transient rejection as a fatal startup error, aborting the gateway.
Upstream: [openclaw#195316](https://github.com/openclaw/openclaw/issues/195316).
Incident + remediation record:
`/home/ava-agent/.openclaw/repair-evidence-20261118/openclaw-startup-capacity-healing.md`.

## 2026-11-25 assembly defect (TDZ) — corrected in this directory

The 2026-11-25 release assembly transcribed the runtime-chunk call site with
`_` — a later-declared same-scope `const` — as the retry wrapper's 3rd
argument: deterministic V8 TDZ (`Cannot access '_' before initialization`),
10/10 failed cold boots, systemd `StartLimitBurst` dead unit ~7.5 minutes
(incident record:
`~/.openclaw/workspace/data/ops/incident-gateway-firststart-tdz-2026-11-25.md`;
root cause card a041649c, fix card 3818ab65). The in-place live hot-fix (sha
`5d95b8f7…`) passes the shadowed lane const `c` instead: it boots, but the
abort wiring is silently inert.

`apply-overlay.mjs` in this directory is the corrected patch source: the call
site receives the runRequest AbortSignal via the request-context object
declared above the call block (`_.signal`), captured into `admissionSignal`
in the enclosing block. A bare `_` or `_.signal` AT the call site would still
resolve to the call block's own later-declared `const _` (block-scoped TDZ),
and `c` resolves to the shadowed lane const — hence the hoisted capture.

## Fix (dist overlay)

Only the two session-history admission call sites retry transient `overloaded`
admission failures: 25 ms initial delay, exponential growth capped at 1 s,
±50% jitter, the request timeout as the total retry deadline, abort-signal
support. No worker-task or byte limit was raised.

## Provenance

The hunks are the dist-level port of the source-level retry merged as
**bafa1031** (merge of 847611dcaa + 8dbc7ae7133; card 07579577 line;
`src/config/sessions/session-transcript-admission-retry.ts`) — **not**
db18658d207. Commit db18658d207 predates the review rework and carries only
the removed guard-forbidden standalone artifacts (`.patch` files and
originals/patched snapshot chunks for the 2026.11.3 build), recoverable via
`git show db18658d20714ff62178084a224d1d73632ffbc3:<path>` for historical
reference. Do not reuse those snapshots for new builds: re-port from the
bafa1031 source semantics or apply this directory's `apply-overlay.mjs`
(fail-closed on stock hashes).

## Targets (current build: upstream 2026.11.6)

| Target | Stock SHA-256 | Patched SHA-256 |
| --- | --- | --- |
| `dist/session-transcript-worker-runtime-QukpyJhW.mjs` | `104e7338d08dce7d1685181cb26f00baaf41389e6445ad78aa3968b052a1bdec` | `06263f46b357d390181e71c3c6d8b58baf164b0136f0bfbfb32b566a0d34cc7f` |
| `dist/session-transcript-worker-resources-iRPRFMsU.mjs` | `c3c8808e60bc3e4c89b2a2795bf795846c95c3bc6cd0763453383a10513aaec0` | `26ea075ad128288e1cf5e679ac3daa32fe524957fdaf3365cfce63bffb553e87` |

Both patched outputs pass `node --check`; the resources output is
byte-identical to the bytes deployed in the port release. Full records
(including the superseded 2026-11-25 assembly record `4efd1103…` and the
2026-11-18 2026.11.3 records) live in `MANIFEST.md`. Hashed chunk names are
build-specific: a new gateway release regenerates them, so re-derive the
anchors and stock hashes in `apply-overlay.mjs` from the new build (the hunk
semantics above do not change) instead of copying files wholesale.

## Reapply on update

From this directory, against an installed stock release at
`/opt/ava-staging/releases/openclaw-<version>` (never patch a live release
dir in place — patch a staged copy):

```bash
W=$(git rev-parse --show-toplevel 2>/dev/null || echo ~/.openclaw/openclaw-canonical-worktrees/overlay-tdz-fix-3818ab65)
D=$W/patches/gateway-dist/2026.11.3-session-retry            # this directory
REL=/opt/ava-staging/releases/openclaw-<version>             # stock release to patch
REL_RETRY=$REL-session-retry                                 # staged patched copy
cp -a "$REL" "$REL_RETRY"
DIST=$REL_RETRY/runtime/node_modules/openclaw/dist           # 2026.11.6 layout
node "$D/apply-overlay.mjs" \
  "$REL/runtime/node_modules/openclaw/dist/session-transcript-worker-runtime-QukpyJhW.mjs" \
  "$REL/runtime/node_modules/openclaw/dist/session-transcript-worker-resources-iRPRFMsU.mjs" \
  "$DIST"                                                    # fails closed on stock-hash mismatch
node --check "$DIST/session-transcript-worker-runtime-QukpyJhW.mjs"
node --check "$DIST/session-transcript-worker-resources-iRPRFMsU.mjs"
sha256sum "$DIST/"session-transcript-worker-{runtime-QukpyJhW,resources-iRPRFMsU}.mjs   # must match the table above
```

Then point the service at the staged runtime via the existing drop-in and
restart — gateway restart is owner-gated (HR2), and post-restart verification
gates on `is-active=active` + gateway readiness (journal boot window, no
`Gateway failed to start`, no breaker suppression), NEVER on the restart
command's exit code (`RESTART_EXIT=0` only means systemctl accepted the
request; the 2026-11-25 flip declared success while `activating`/`MAINPID=0`).
See the workspace runbook
`docs/runbooks/gateway-release-update-checklist.md` for the full checklist.

## Removal gate

Drop this overlay when an upstream release fixes the cold-start admission
burst (watch the resolution of openclaw#195316 and the release notes for the
session-history retry). Until then, every `openclaw update` review must check
whether the new release still needs it. The durable fix is the source-level
port of the retry hunks into this fork (merged as bafa1031; builder lane +
Rin review + owner merge); this artifact remains the bridge for upstream
releases that lack the fix.
