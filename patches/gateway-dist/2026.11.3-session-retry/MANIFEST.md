# Hash manifest — session-retry gateway-dist overlay

Hash records for the patched dist chunks. "Old" = stock (pristine upstream)
bytes, "new" = patched bytes produced by `apply-overlay.mjs` in this
directory. Superseded records are kept for audit; never deploy from them.

## Record 3 — 2026-11-25 corrected overlay (CURRENT; card 3818ab65)

- Target build: upstream 2026.11.6 (chunk names as hashed below).
- `session-transcript-worker-runtime-QukpyJhW.mjs`
  - old (stock): `104e7338d08dce7d1685181cb26f00baaf41389e6445ad78aa3968b052a1bdec`
  - new (patched): `06263f46b357d390181e71c3c6d8b58baf164b0136f0bfbfb32b566a0d34cc7f`
- `session-transcript-worker-resources-iRPRFMsU.mjs`
  - old (stock): `c3c8808e60bc3e4c89b2a2795bf795846c95c3bc6cd0763453383a10513aaec0`
  - new (patched): `26ea075ad128288e1cf5e679ac3daa32fe524957fdaf3365cfce63bffb553e87`
- Provenance: `apply-overlay.mjs` applied to pristine upstream chunks
  (`/opt/ava-staging/releases/openclaw-2026.11.6/runtime/node_modules/openclaw/dist/`).
  Runtime call-site correction: the retry wrapper's 3rd argument is the
  runRequest AbortSignal taken from the request-context object declared above
  the call block (`_.signal`, that object's `signal` property), captured into
  `admissionSignal` in the enclosing block — a bare `_` or `_.signal` AT the
  call site would still resolve to the call block's own later-declared
  `const _` (block-scoped TDZ), and `c` resolves to the shadowed lane const
  (abort-inert). Hunk semantics come from the source-level retry merged as
  bafa1031 (merge of 847611dcaa + 8dbc7ae7133) — not db18658d207.
- Validation (2026-11-25, targeted per HR5): `node --check` PASS on both
  patched outputs; resources output is byte-identical to the deployed
  port-release resources bytes (`26ea075a…`); runtime output differs from the
  live hot-fix (`5d95b8f7…`) ONLY by the hoisted capture line and the
  corrected 3rd argument (`admissionSignal` vs `c`). Scratch proof:
  `/tmp/overlay-tdz-fix-3818ab65/`.

## Record 2 — 2026-11-25 release assembly (SUPERSEDED — never deploy)

- Runtime chunk "new": sha256 prefix `4efd1103` — full hash unrecoverable
  (the assembled bytes were replaced in place by the 19:16:47Z hot-edit); the
  prefix survives in the deploy postmortem and the incident record
  (`~/.openclaw/workspace/data/ops/incident-gateway-firststart-tdz-2026-11-25.md`).
  These bytes carried the TDZ (`_` = later-declared same-scope const):
  10/10 failed cold boots, systemd StartLimitBurst dead unit ~7.5 min.
- Resources chunk "new": `26ea075a…` — correct at assembly and unchanged by
  Record 3.

## Live hot-fix (transitional; replaced at the next owner-gated restart)

- Runtime chunk: `5d95b8f7d402df282ba46b6ec7d8dbdbf23d09f37aa9ec27f810b26e4fa87510`
  — untracked in-place hot-edit (19:16:47Z). Boots OK, but the abort wiring is
  INERT (passes the shadowed lane const `c`, not the AbortSignal). Do not
  reproduce these bytes; the Record 3 runtime output is the replacement at the
  next owner-gated restart (HR2). Live release dir must not be touched until
  then.

## Record 1 — 2026-11-18, upstream 2026.11.3 build (historical)

| Target | Stock SHA-256 | Patched SHA-256 |
| --- | --- | --- |
| `dist/session-transcript-worker-runtime-DyHfVUVm.mjs` | `f88a7e49ad69d10ddcd520a6306ca4f23351510eda192dc680c5cd51db1837ad` | `111b90f8c34a93eba4230fdf226a4ec78b5d707af8a96082d9cb7d8720339c66` |
| `dist/session-transcript-worker-resources-D1956Oac.mjs` | `c4bc5a6d939c0ae91378619297ee9cc3288b324a5e75f21ec8c44bfeaad3369f` | `c7d57c9aa6f6b590038387f680f3ce3b7a615befdb36adec93b6a47988c0d939` |

Provenance: `~/.openclaw/repair-evidence-20261118/successful-runtime-config-hashes.txt`
(bytes serving live traffic 2026-11-18 until the 2026-11-25 flip).
