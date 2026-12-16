# Consumer check — parent AC2 (card 9af6a7bc fold-slim 6/6)
Scope: /home/ava-agent/.openclaw/workspace scripts/ + skills/ ONLY, named paths (HR50).
Run 2026-12-16T02:0xZ at fold tip 594be77c1e80534718ccf01c5a467d7b59be0ec9. Every
absence/expectation cites a checked exit status (0 = hits; 1 = no match; 2 = tool/path error).

## Surface 1 — workboard_link_demote
- `rg -ln "workboard_link_demote" scripts skills` → exit 1 (no direct consumer by exact name).
- Widened pattern `rg -ln "link_demote|link-demote" scripts skills` → exit 0:
  scripts/research/wp06_surface_metrics.py:851 — RegisterRow("R-02", …, "Native-equivalence
  test (§3): link-demote, claims-listing surfaces"). The tool is consumed by agents through
  the OpenClaw tool surface, not by workspace scripts; the one workspace reference is the
  WP-06 surface registry, which still names it. Consumers intact.

## Surface 2 — completion-gate evidence field (consumer_surface_evidence)
- `rg -ln "consumer_surface_evidence" scripts skills` → exit 0:
  - skills/workboard-management/SKILL.md (lines ~160-173: the filePath is `stat`ed as an
    absolute path; rejection text documented)
  - skills/agent-dispatch/SKILL.md
  - scripts/dispatch/schema_expectations.json
- Supporting: `rg -ln "workboard_complete" scripts skills` → exit 0 (verify-and-close-protocol,
  pre-build-checklist, workboard-management, tool-call-type-discipline, reina-sprint SKILL.md).
  Consumers intact.

## Surface 3 — claim-refusal text
- `rg -n "claim token does not match|card dependencies are not done|already claimed by" scripts skills`
  → exit 0:
  - scripts/dispatch/dep_resolver.py:24 — "matching the live plugin gate ("card dependencies
    are not done"…)" (consumer of the dep-gate refusal)
  - scripts/testboard/testboard_lib.py:178 — "CLAIM CONFLICT on card …: already claimed by attempt"
- `rg -n "claim.?refus" extensions/workboard` (fork side, this worktree): store-workflow.ts:370
  documents "the rejection names the blocking cards, their session keys, and the age of…"
  (row 6 KEEP landed). Consumers intact.

## Surface 4 — agents_wait
- `rg -l "agents_wait" scripts skills` → exit 0:
  - skills/audit/SKILL.md
  - scripts/testboard/wp14_r1_r2_suites.py
  - scripts/durability/watch_restart_harness.py
  Consumers intact. (Note: rows 18/19 — the fork's expectedRequester confinement — were
  DROPped in this slim rebuild per card cd8f8253 and the parent settle-check
  2026-12-16 00:45Z; stock confines collectors by session key. agents_wait callers above
  call the tool/wait on runs, not the dropped requester field, so they are unaffected:
  at tip 594be77 `grep -c expectedRequester src/agents/tools/agents-wait-tool.ts` → 0, rc=1,
  matching stock; agents-wait-tool.test.ts 46/46 green.)
