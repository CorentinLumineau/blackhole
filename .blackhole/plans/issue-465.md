---
issue: #465
plan_base_commit: ca7ad1e
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #465

## Objective

Implement **ADR-021 D1 only** (`documentation/decisions/ADR-021-durable-artifact-staging.md`):
redirect the two thinking-time writes that currently instruct an impossible action — `planner`'s
Design Track ADR/INDEX-row write, and `investigator`'s `analyze`/`investigate` promotion write —
away from `documentation/` (no PR branch exists at Phase 2, so that write can never be committed)
and into a new durable staging area, `.blackhole/staged/<issue>/`, passed to the agent as an
absolute repo-root path by the orchestrator. Also define the staged-manifest schema each
producer writes into, in a shape the sibling D4 reviewer audit (#468) can diff against — but do
not implement that audit. The carry-step that copies staged artifacts into `documentation/` and
commits them (D2, #467) is explicitly out of scope; this plan only makes staging possible and
documents the contract #467 will consume.

Testable goal: after this change, `src/agents/planner.md` and `src/agents/investigator.md` no
longer instruct a write to `documentation/` or a commit into a PR at thinking time; both instead
write to `.blackhole/staged/<issue>/` plus a manifest entry, gated by the existing
`docs_governance` kill switch; the orchestrator-side spawn contracts (`phase-plan.md`,
`phase-handle.md`, `orchestrator-dispatch.md`) pass that staging directory as an absolute path;
and the schema is documented once, in `blackhole-state.md`, per the Protocol SSOT convention.

## Touch-Paths

- `src/agents/planner.md`
- `src/agents/investigator.md`
- `src/references/blackhole-state.md`
- `src/references/phase-plan.md`
- `src/references/phase-handle.md`
- `src/references/orchestrator-dispatch.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No other file under `src/` or elsewhere is in scope. In particular, **not** in Touch-Paths:
`src/references/artifact-contract.md` (its § Delivery mechanism rewrite is D2/D3 territory, owned
by #467 — see Risks), `src/agents/implementer.md` (reserved, owned by #467/#448),
`src/references/orchestrator-runtime.md`, `src/references/worker-schemas.md`,
`src/references/blackhole-vcodes.md`, `scripts/lib/build/facts.ts`, `scripts/lib/build/trees.ts`,
`templates/hooks/**` (reserved, #447 implementing concurrently), and no new file under
`scripts/checks/` (the issue's own AC states `src/` is the only edit surface for this slice — see
§ Codebase Conventions and § Risks for the structural-test trade-off this implies).

## Critical Files

| File | Why it's sensitive |
|---|---|
| `src/agents/planner.md` | Defines every campaign issue's plan-generation behavior, including the Design Track gate that `scripts/checks/design-track.check.ts` structurally validates (`design-aggregate.ts`, `MUST NOT substitute its own judgment` markers). An edit here that drops those literal strings breaks `bun run verify` for the whole repo, not just this issue. |
| `src/agents/investigator.md` | `disallowedTools: [Write, Edit, Delete]` frontmatter is asserted by `scripts/checks/agents.check.ts`'s `AGENT_TOOL_POLICY_DENY_MATRIX` (`V-TOOLS-01`) — must survive the edit byte-for-byte. |
| `src/references/blackhole-state.md` | Protocol SSOT for `.blackhole/*` state; other agents/rules cross-reference "Full harness-wide rule: `blackhole-protocol.md` § ..." style pointers into this file. A malformed addition here is load-bearing for every future `.blackhole/staged/` consumer (#467, #468). |

## Codebase Conventions

| Convention | Source | Applies here as |
|---|---|---|
| Absolute repo-root path convention for phase-crossing artifacts | `phase-implement.md` § "Plan artifact paths (worktree rule)" — plan file passed as `{repo_root}/.blackhole/plans/issue-N.md`, never a worktree-relative path | The staging directory is passed the same way: `{repo_root}/.blackhole/staged/<issue>/`, an absolute path, because `planner`/`investigator` may run before any worktree exists |
| Bash heredoc + atomic `mv` write pattern | `investigator.md` § Tool policy (existing, lines ~29-36): the one filesystem write a `disallowedTools: [Write, Edit, Delete]` agent may still make, via Bash | Reused verbatim for staging writes — no new write mechanism invented |
| Atomic `.tmp` + `mv` read-modify-write | `blackhole-state.md` § Write protocol (existing) | Reused for the new `manifest.json` file — extend the existing protocol description, don't restate it |
| `docs_governance.enabled` / `docs_governance.write_governance` kill switch, "absent or false ⇒ inert" | `artifact-contract.md` lines 3-7 (existing, unedited by this plan) | D1's staging step must honor the identical phrasing ("absent or false"), not just "false" — otherwise the kill switch would be weaker for staging than it already is for the rest of the durable-artifact contract |
| Sibling-artifact-family naming (`plans/issue-N-design.md`, `plans/issue-N-analysis.md`, ...) | `planner.md` Design Track, `investigator.md` § Note schema | Not reused directly — staged files are named after their `documentation/` **target**, not the working note, since D2's carry-step needs a filename-preserving copy |
| Cross-reference by pointer, not restatement | Repo-wide (e.g. "Full harness-wide rule: `blackhole-protocol.md` § ...") | The absolute-path-passing instruction is defined once in `blackhole-state.md` § Staging and pointed to from `phase-plan.md`, `phase-handle.md`, `orchestrator-dispatch.md` — not restated three times (`V-DRY-01`/`V-INT-01`) |

## Database/API Schema Changes

No database changes. No new `.blackhole/config.json` keys — reuses the existing
`docs_governance.enabled` / `docs_governance.write_governance` fields (`config-template.md` rows
49/52) unchanged.

**New on-disk schema** (campaign state, gitignored, not a runtime API, but specified fully per
`V-API-01` since #468 depends on its exact shape):

`.blackhole/staged/<issue>/manifest.json`

```json
{
  "issue": 465,
  "updated_at": "2026-08-06T18:00:00.000Z",
  "entries": [
    {
      "route": "design",
      "sub_mode": null,
      "produced_by": "planner",
      "declared_at": "2026-08-06T17:55:00.000Z",
      "staged_path": ".blackhole/staged/465/ADR-021-durable-artifact-staging.md",
      "target_path": "documentation/decisions/ADR-021-durable-artifact-staging.md",
      "target_kind": "new_file"
    },
    {
      "route": "design",
      "sub_mode": null,
      "produced_by": "planner",
      "declared_at": "2026-08-06T17:55:00.000Z",
      "staged_path": ".blackhole/staged/465/decisions-index-row.md",
      "target_path": "documentation/decisions/INDEX.md",
      "target_kind": "append_row"
    }
  ]
}
```

| Field | Values | Notes |
|---|---|---|
| `issue` | number | Matches the `<issue>` directory name |
| `updated_at` | ISO8601 | Bumped on every append |
| `entries[].route` | `analyze` \| `investigate` \| `design` \| `brainstorm` | Matches `artifact-contract.md`'s route→artifact table; `brainstorm` is reserved for schema completeness — it is **not** populated by this plan (brainstorm already has its own working `.blackhole/plans/issue-N-brainstorm.md` → docs-only-implementer mechanism, untouched here) |
| `entries[].sub_mode` | `research` \| `investigate` \| `analyze` \| `null` | Set by `investigator` entries (`research` never appears — it has no `documentation/` target); `null` for `planner`/design entries |
| `entries[].produced_by` | `planner` \| `investigator` | Which agent staged the artifact |
| `entries[].declared_at` | ISO8601 | When the entry was staged |
| `entries[].staged_path` | string | Repo-relative path under `.blackhole/staged/<issue>/` |
| `entries[].target_path` | string | Repo-relative `documentation/` target, per `artifact-contract.md`'s route table |
| `entries[].target_kind` | `new_file` \| `append_row` | Tells the D2 carry-step (#467, not implemented here) whether to copy a whole file or append a row fragment to an existing file (e.g. `INDEX.md`) |

Write protocol: same atomic `.tmp` + `mv` read-modify-write as `blackhole-state.md` § Write
protocol. Each producer (`planner`, `investigator`) appends only its own entries and never
mutates another producer's row — this is **not** covered by the existing single-writer invariant
(`blackhole-state.md` § Single-writer invariant is scoped to `queue.json`/`findings-ledger.json`
only); concurrency safety here instead comes from `planner` and `investigator` never running for
the same issue in the same phase (design-track `planner` runs in Phase 2; `analyze`/`investigate`
`investigator` runs in Phase 1 or at escalation — never overlapping for one issue), so there is no
lost-update race to close.

## Execution Strategy (Stop Conditions)

- If `bun run verify` fails post-edit on `V-DESIGN-02` (`design-track.check.ts`'s
  `checkDesignAutonomyGateGrounding`): the literal strings `design-aggregate.ts` and
  `MUST NOT substitute its own judgment` must still be present verbatim in `planner.md`. Restore
  them; do not paraphrase.
- If `bun run verify` fails on `V-TOOLS-01` (`agents.check.ts`): `investigator.md`'s frontmatter
  `disallowedTools: [Write, Edit, Delete]` line must be byte-for-byte unchanged. Restore it.
- If `bun run verify` fails on `V-EPIC-01` (`links.check.ts`'s `checkEpicRunbook`): the edit to
  `phase-handle.md` must be additive only — the existing `epic-orchestration.md` reference must
  still appear in the file. Do not remove or restructure it.
- If implementation finds it cannot state the staging instruction in `planner.md`/
  `investigator.md` without also rewriting `artifact-contract.md`'s § Delivery mechanism to stay
  internally consistent: **stop, do not edit `artifact-contract.md`**. Leave a note in the PR
  description flagging the interim inconsistency (see § Risks) instead — that rewrite is #467's
  deliverable (D2's carry-step makes the "implementer carries the note" sentence literally true;
  rewriting it now, before the carry-step exists, would either restate #467's work or produce a
  second, conflicting description).
- If any grep-based Acceptance Criterion below fails after an edit, fix before proceeding to the
  next task — do not batch fixes at the end.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and `bun test` at `plan_base_commit`
  before any edit, to record the pre-existing pass/fail baseline this diff must not regress.
  `scripts/checks/*.ts` are this repo's structural "tests" for markdown agent/reference content —
  there is no separate `tests/` suite. — **AC**: both commands' exit codes and full output are
  quoted in the completion evidence.

- [ ] **Redirect `planner.md`'s Design Track ADR/INDEX-row write to staging** (§4.8 "Gate", both
  the `status: "ready"` branch and the `resume_context: design_approved` branch): replace "commit
  the ADR inside the issue's own PR" with staging the rendered ADR body at
  `.blackhole/staged/<issue>/ADR-{NNN}-{slug}.md` and the INDEX row fragment at
  `.blackhole/staged/<issue>/decisions-index-row.md`, both via Bash heredoc + atomic `mv`, at the
  absolute repo-root staging path the orchestrator passes at spawn time. Append both entries to
  `.blackhole/staged/<issue>/manifest.json` per the schema above. Keep `scripts/detect-doc-schema.sh`
  invocation and the `V-INT-01` WARN-on-ambiguous-schema behavior unchanged — only the write
  *destination* changes, not the schema-detection logic. Skip staging entirely (write nothing,
  append no manifest entry) when `docs_governance.enabled` or `docs_governance.write_governance`
  resolves absent or `false`. Preserve the `design-aggregate.ts` / `MUST NOT substitute its own
  judgment` literal markers. — **AC**: `grep -c "commit the ADR inside the issue's own PR"
  src/agents/planner.md` returns `0`; `grep -c "\.blackhole/staged/<issue>/" src/agents/planner.md`
  returns `2` or more; `grep -c "design-aggregate.ts" src/agents/planner.md` and
  `grep -c "MUST NOT substitute its own judgment" src/agents/planner.md` are unchanged from
  baseline.

- [ ] **Redirect and complete `investigator.md`'s promotion mechanism**: in the `analyze`
  sub-mode's "Promotion target" paragraph, delete the sentence "the promotion mechanism itself is
  not re-defined here" and replace the undefined mechanism with: stage a copy at
  `.blackhole/staged/<issue>/analysis-issue-N.md` via the same Bash heredoc + atomic `mv` pattern
  used for the working note, append the manifest entry, honor the same
  `docs_governance.enabled`/`write_governance` "absent or false ⇒ inert" gate as the planner edit
  above. Add an equivalent "Promotion target" paragraph to the `investigate` sub-mode (which
  currently has none, even though `artifact-contract.md`'s route table already declares
  `documentation/investigations/{concern-slug}.md` for it): stage at
  `.blackhole/staged/<issue>/{concern-slug}.md`, same mechanism, same gate. Leave the `research`
  sub-mode untouched — it has no `documentation/` route in `artifact-contract.md`'s table.
  Preserve `disallowedTools: [Write, Edit, Delete]` frontmatter exactly. — **AC**:
  `grep -c "the promotion mechanism itself is not re-defined here" src/agents/investigator.md`
  returns `0`; `grep -c "\.blackhole/staged/<issue>/" src/agents/investigator.md` returns `2` or
  more; `grep -c "disallowedTools: \[Write, Edit, Delete\]" src/agents/investigator.md` returns
  `1` (unchanged).

- [ ] **Document the staging area and manifest schema once, in `blackhole-state.md`**: add a new
  `## Staging (ADR-021 D1)` section covering the `.blackhole/staged/<issue>/` directory, the
  manifest.json schema (table above), the write protocol extension (atomic tmp+mv,
  append-only-by-producer), the `docs_governance` gate restated exactly as "absent or false ⇒
  inert" (matching `artifact-contract.md`'s existing phrasing), the absolute-path-passing
  convention statement that `phase-plan.md`/`phase-handle.md`/`orchestrator-dispatch.md` point
  back to, and explicit cross-references stating the carry-step (#467) and reviewer audit (#468)
  are **not** implemented by this section. Add a `staged/<issue>/manifest.json` row to the
  existing Paths table and a `staged/<issue>/` line to the Protocol SSOT list. — **AC**:
  `grep -c "## Staging" src/references/blackhole-state.md` returns `1`;
  `grep -c "target_kind" src/references/blackhole-state.md` returns `1` or more;
  `grep -c "staged/<issue>/manifest.json" src/references/blackhole-state.md` returns `1` or more.

- [ ] **Thread the absolute-path-passing instruction through the three orchestrator-side spawn
  points**: add a one-line pointer (not a restatement) to `blackhole-state.md` § Staging in each
  of: `phase-plan.md` (under "Route-derived planner spawn", for the `track: design` and
  `resume_context: design_approved` cases), `phase-handle.md` (under "Investigator agent", for
  the `analyze`/`investigate` sub-mode cases), and `orchestrator-dispatch.md` (§ Escalation
  dispatch's investigator spawn, step 2 "Output format"). Do not remove or restructure existing
  content in any of the three files — additive only. — **AC**:
  `grep -c "\.blackhole/staged/<issue>/" src/references/phase-plan.md
  src/references/phase-handle.md src/references/orchestrator-dispatch.md` returns `1` or more for
  each file; `grep -c "epic-orchestration.md" src/references/phase-handle.md` is unchanged from
  baseline (still present).

- [ ] **Verify Integrity**: `bun run build` (regenerate all dist trees per
  `scripts/lib/build/targets.ts`), then `bun run verify`, then `bun test`. Spot-check one
  generated dist file (e.g. the Claude distribution's `planner.md`) contains
  `.blackhole/staged/<issue>/`, confirming the build picked up the source edit. — **AC**:
  `bun run build` exits `0`; `bun run verify` exits `0` with zero new failing checks vs. the Task
  1 baseline; `bun test` exits `0`; the spot-checked generated file contains the staging path
  string.

## Sprint Contract

| Task | AC |
|---|---|
| TDD Baseline Verification | `bun run verify` + `bun test` run and quoted at base commit |
| `planner.md` redirect | `commit the ADR inside the issue's own PR` count `0`; `.blackhole/staged/<issue>/` count ≥ 2; `design-aggregate.ts` / `MUST NOT substitute its own judgment` counts unchanged |
| `investigator.md` redirect + completion | disclaimer count `0`; `.blackhole/staged/<issue>/` count ≥ 2; `disallowedTools: [Write, Edit, Delete]` count `1` |
| `blackhole-state.md` § Staging | `## Staging` count `1`; `target_kind` count ≥ 1; `staged/<issue>/manifest.json` count ≥ 1 |
| Spawn-point threading | `.blackhole/staged/<issue>/` present in all 3 files; `epic-orchestration.md` reference preserved in `phase-handle.md` |
| Verify Integrity | `bun run build`, `bun run verify`, `bun test` all exit `0`; generated dist spot-check contains the staging path |

Definition of done for any task without a narrower AC above: full test/verify/build suite green.

## Risks

| Risk | Severity | Mitigation |
|---|---|---|
| `artifact-contract.md` § Delivery mechanism still asserts "the note lands in the same PR branch the route is already working" after this PR merges — now doubly inaccurate (D1 redirects the write; D2 hasn't yet built the carry-step) | MEDIUM | Deliberately out of Touch-Paths (see § Touch-Paths). Documented here so the orchestrator/reviewer don't read the gap as an oversight; #467 owns the rewrite once the carry-step exists to make "the implementer carries the note" literally true |
| `.blackhole/staged/<issue>/` accumulates with nothing consuming it until #467 lands | LOW | Expected and harmless — `.blackhole/` is fully gitignored (confirmed: `.gitignore` line 2, `.blackhole/`), so no tracked-output risk; this is exactly the ADR-021 Risks table's "staged but never carried is lost silently... exactly what D4's BLOCK detects" row, and D4 is explicitly a later issue |
| Manifest schema drifts from what #468's audit actually needs, once that issue is planned | LOW | Schema is deliberately minimal and additive (`route`/`target_path`/`target_kind`); #468's planner can extend it without breaking this shape, since JSON objects tolerate additive fields |
| `design-track.check.ts` / `agents.check.ts` / `links.check.ts` structural checks regress if literal marker strings are lost during the `planner.md`/`investigator.md` edit | MEDIUM | § Execution Strategy names the exact markers and the check IDs; Task "Verify Integrity" re-runs `bun run verify` to catch this before PR |

## References

- `documentation/decisions/ADR-021-durable-artifact-staging.md` — D1 (lines 72-93), Refactoring
  impact (lines 220-234: `planner.md`/`investigator.md` **BREAKING**, `phase-implement.md`/
  `implementer.md` **BREAKING** but out of scope here), Sequencing (lines 278-289: D1/D2/D4 land
  together per #443, ahead of D3)
- Issue #443 (epic) — D1/D2/D4 scope; issue #465 (this plan) — D1 leg only
- `src/agents/planner.md` lines 273-333 — Design Track § "8. Gate" (both branches)
- `src/agents/investigator.md` lines 58-79 — `analyze` sub-mode, Promotion target paragraph
- `src/references/artifact-contract.md` lines 1-37 — existing delivery-mechanism text, kill
  switch phrasing ("absent or false ⇒ inert"), and working-copy/durable-record split (preserved,
  not edited)
- `src/references/phase-implement.md` lines 21-31 — absolute repo-root path convention being
  mirrored
- `scripts/checks/design-track.check.ts`, `scripts/checks/agents.check.ts`,
  `scripts/checks/links.check.ts` — structural checks whose required markers this diff must not
  break

## Open question investigated (ADR-021 blind spot)

Per spawn instructions, investigated whether a Phase-2 agent has ever actually written into
`documentation/` on a live campaign (recorded as a `◐` blind spot at
`documentation/decisions/ADR-021-durable-artifact-staging.md:247`). Findings, evidence-based:

- `documentation/investigations/` **does not exist** — `ls documentation/investigations/` fails
  (`No such file or directory`), and `git log --diff-filter=A -- 'documentation/investigations/*.md'`
  returns nothing across all refs. The `investigate` sub-mode's promotion path has never fired.
- `documentation/audits/` contains **no** `analysis-issue-*.md` file — the `analyze` sub-mode's
  declared promotion target (`documentation/audits/analysis-issue-N.md`) has never been produced.
- Every `documentation/decisions/ADR-*.md` file's first-add commit (`git log --diff-filter=A
  --name-only -- 'documentation/decisions/ADR-*.md'`) is authored by `CorentinLumineau` /
  `Corentin Lumineau` (the repo owner) via ordinary `feat(...)`/`docs(...)` commit messages — the
  pattern of manual/mercure-workflow authorship, not an autonomous blackhole design-track
  `planner` committing inside a campaign PR.
- `documentation/brainstorms/` contains exactly 2 files (`implement-side-quality-parity.md`,
  `mercure-parity-program.md`), both first-added by `Corentin Lumineau` via `docs(initiative):`
  commits — again manual/mercure-authored initiative tracking, not blackhole campaign brainstorm
  output.

Conclusion: no evidence found, across full git history, of a blackhole Phase-2 agent
(`planner` design track or `investigator` analyze/investigate) ever having written into
`documentation/` on a live campaign. This corroborates, but does not merely repeat, the ADR's
"working tree was clean at audit time" observation — the git-history check is a stronger signal
than a clean working tree, since it rules out the write-then-revert case the ADR's own hedge
("absence of evidence is not proof") left open. Recorded as a `new_finding` below rather than
asserted as settled fact, per the instruction not to over-claim.
