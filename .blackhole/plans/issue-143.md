---
issue: #143
plan_base_commit: b25c0c6
track: standard
---

# Plan - Issue #143

## Objective

`review-core.md` § "Docs-only PRs" lets the orchestrator perform **direct review** for
docs-only PRs instead of spawning `reviewer` — it only mandates that
`scripts/review-aggregate.ts` still runs on the resulting findings. When that bypass fires,
`reviewer.md` never executes, so `reviewer.md`'s `### 8. Docs-Only Execution Mode Compliance`
section (added in #114 / PR #140 — Drift-Check Table presence + accuracy spot-check, Example
verification confirmations presence + accuracy spot-check, all `BLOCK` severity) is silently
skipped. This was a known, explicitly flagged follow-up at #114 plan time (`.blackhole/plans/issue-114.md`
"Explicitly out of scope" § `src/references/review-core.md`, Decision Record 5) — not a new
discovery.

**Fix shape**: keep the direct-review bypass (it is a real, working detection mechanism per
#114 Decision Record 5 — reviewer.md § 8 self-detects docs-only PRs via diff path patterns, no
new plumbing needed). Close the coverage gap by making the bypass's obligation explicit and
`BLOCK`-severity in prose: when the orchestrator reviews a docs-only PR directly, it MUST apply
`reviewer.md` § 8's four checks itself before invoking `review-aggregate.ts`. Do not restate the
checklist text in a second location (`V-DRY-01` — `reviewer.md` § 8 stays the single source of
truth for the check definitions); reference it.

**Non-goals** (explicitly out of scope for this PR):
- Do not remove the direct-review bypass or force every docs-only PR through a `reviewer` spawn
  — that was considered and rejected by #114 Decision Record 5 for the same reasons (existing
  working detection signal, no new `execution_mode`-to-reviewer-spawn plumbing needed).
- Do not touch `src/references/phase-implement.md` or `src/references/phase-review.md` even
  though `phase-review.md` line 18 has the same terse "Docs-only PR → orchestrator direct
  review, still run review-aggregate.ts" phrasing — it is a compact checklist pointer (mirrors
  how it doesn't restate other `review-core.md` detail either), not a second source of the gap.
  If the reviewer of this PR judges it worth updating, log as a `V-PARETO-02` improvement
  discovery finding, do not edit it in this PR (declared Touch-Paths below are exhaustive).
- Do not touch `src/agents/reviewer.md` § 8 itself — it is correct and complete; this issue is
  about the path that skips it, not its content.
- Do not restructure `orchestrator.md` broadly. Issue #143 is queued directly ahead of #137
  (`blocks: [137]` in `queue.json`, artificial dependency because both touch
  `src/agents/orchestrator.md`) — #137 will branch from this issue's merged result. Keep the
  edit scoped to the existing "## Review pipeline" section only; do not touch "Route-derived
  dispatch," "HITL & Blocker Gating," or any other section.

## Touch-Paths

- `src/references/review-core.md` — amend § "Docs-only PRs" only
- `src/agents/orchestrator.md` — amend § "Review pipeline" only

**Generated build mirrors** (not hand-edited, but will show diffs after `bun run build`; part
of the same PR per #140's precedent): `references/review-core.md`, `skills/blackhole/references/review-core.md`,
`codex-skills/blackhole/references/review-core.md`, `.claude/skills/blackhole/references/review-core.md`,
`.cursor/skills/blackhole/references/review-core.md`, `.agents/build/skills/blackhole/references/review-core.md`,
`plugins/blackhole/skills/blackhole/references/review-core.md`, and the equivalent `orchestrator.md`
mirrors under `agents/`, `.claude/agents/`, `.cursor/agents/`, `codex-agents/`,
`.agents/build/agents/`, `plugins/blackhole/agents/`. `V-BUILD-01` (`scripts/verify.ts`) fails
the build if these are left dirty after `bun run build` — regenerate and commit them, do not
hand-edit.

## Critical Files

- `src/agents/orchestrator.md` — shared with the queued-next issue #137 (also touches this
  file). Keep the diff confined to the existing "## Review pipeline" heading block (currently
  lines 130–138) to minimize #137's merge/rebase surface. Do not reorder or rename the section.
- `src/references/review-core.md` — canonical definitions file referenced by `phase-review.md`
  and `reviewer.md`; other sections in this file (Severity mapping, LGTM definition, Pareto
  scoring, Security-mode review, Skip-PR compensating control, Reviewer prompt requirements,
  Aggregate invocation) must remain byte-for-byte unchanged (`V-SCOPE-01` — no refactoring of
  untouched sections).

## Codebase Conventions

- **Cross-reference over duplication**: this file already has a precedent for pointing at
  another file's content instead of restating it — see § "Security-mode review" step 4
  ("Exploitability gate (`V-SEC-06`): cross-reference only — see `blackhole-vcodes.md`'s
  existing row"). Apply the same pattern: the new "§8-equivalent gate" language in § "Docs-only
  PRs" must say "apply `reviewer.md` § 8" rather than re-listing the four check bullets.
- **"Per `review-core.md`" delegation style**: `orchestrator.md`'s existing sections (e.g.
  "## Review pipeline" line 132, "## Wave scheduling" line 144, "## Checkpoint protocol" line
  150) consistently open with "Per `<file>.md`:" and a short numbered/prose pointer rather than
  inlining the referenced file's detail. Match this style for the new bullet.
- **Additive-only diffs to agent markdown**: per #114's Critical Files note (`.blackhole/plans/issue-114.md`
  line 91-95), edits to read-only agent files (`reviewer.md`, and by the same logic
  `orchestrator.md`) must be pure additions that do not alter or weaken existing BLOCK/WARN
  severities elsewhere in the file.
- **Build mirror regeneration**: `bun run build` regenerates all per-target copies
  (`.cursor/`, `.claude/`, `.claude-plugin/`/`.gemini-plugin/` config, `codex-agents/`,
  `codex-skills/`, `plugins/`, root-level `agents/`/`references/`/`skills/`, `.agents/build/`).
  `V-BUILD-01` in `scripts/verify.ts` fails the build if these are left dirty — always run
  `bun run build` after editing `src/` and commit the regenerated mirrors in the same PR
  (precedent: PR #140's own description, "Generated build mirrors regenerated via `bun run
  build` and committed alongside").
- **Decision Record convention**: per the Hard Choice Protocol, any deliberate choice under
  ambiguity in this PR gets a "## Decision Records (Hard Choice Protocol)" section in the PR
  description (5-field shape: Context / Alternatives / Choice / Rationale / Confidence) —
  precedent: PR #140's own description carries exactly this section for its Drift-Check
  artifact-shape choice.

## Database/API Schema Changes

None. This is a prose/process-gate change to two markdown agent-instruction files — no code,
schema, config key, or JSON worker-contract field is added or altered.

## Execution Strategy & Stop Conditions

1. Confirm working tree is on up-to-date `origin/main` (base commit `b25c0c6`, per plan
   frontmatter) before branching — this issue is planned in parallel with #141, which only
   touches `scripts/verify.ts` (no file overlap, no rebase risk expected).
2. Edit `src/references/review-core.md` § "Docs-only PRs" only: keep the existing sentence
   ("Orchestrator may perform direct review for docs-only PRs... must still run
   `review-aggregate.ts`...") and append the new "§8-equivalent gate" requirement referencing
   `reviewer.md` § 8 by name — do not inline its four bullets.
3. Edit `src/agents/orchestrator.md` § "Review pipeline" only (existing lines ~130–138): add one
   short paragraph/bullet stating that when the docs-only direct-review bypass (per
   `review-core.md` § "Docs-only PRs") applies, step 1 ("Spawn `reviewer`") is replaced by the
   orchestrator applying `reviewer.md` § 8 itself, before proceeding to steps 2–3 unchanged.
   Leave every other section of the file untouched — no reordering, no renaming, no scope creep
   into "Route-derived dispatch" or any other heading.
4. Run `bun run build` to regenerate all per-target mirror copies; verify `git status --short`
   shows only the two `src/` files plus their generated mirror counterparts (no unrelated
   drift).
5. Run `bun run verify` (and `bun run verify:codex` if the project convention runs both — check
   `package.json` scripts) and `bun test`; both must be green.
6. **Stop condition**: if `bun run build` produces changes outside the expected mirror set for
   `review-core.md`/`orchestrator.md` (i.e. touches any other generated file), stop and
   investigate before committing — that would indicate an unrelated `src/` drift being picked up
   by this PR, a `V-SCOPE-02` violation risk.
7. **Stop condition**: if closing this gap turns out to require touching a third file beyond the
   two declared Touch-Paths (e.g. if `review-aggregate.ts` itself needs a schema change to carry
   §8 findings) — stop and return `blocked`; that would be a scope change requiring
   re-clarification, not a same-plan extension.
8. Write the PR description with `Closes #143` (`V-GIT-01`) and a "## Decision Records (Hard
   Choice Protocol)" section documenting the cross-reference-vs-duplicate choice per Codebase
   Conventions above.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` and `bun run verify` on the unmodified tree
  first to confirm a green baseline before touching any file.
- [ ] **Write Failing Tests**: N/A for this PR — this is a prose-only change to agent
  instruction markdown with no new code logic, JSON schema field, or script behavior; there is
  no automatable assertion to add. (`bun run verify`'s existing `V-BUILD-01`/structural checks
  and `bun test`'s existing suite are the applicable regression gates — confirm they still pass
  after the edit rather than authoring new tests for prose content.)
- [ ] **Implement Minimal Logic**: Apply Execution Strategy steps 2–3 above — the two additive
  edits, strictly within Touch-Paths.
- [ ] **Verify Integrity**: `bun run build && bun run verify` green; `bun test` green; `git
  status --short` shows only the two source files + their generated mirrors.
- [ ] Edit `src/references/review-core.md` § "Docs-only PRs" to add the §8-equivalent gate
  requirement (cross-reference to `reviewer.md` § 8, `BLOCK` severity, no restated checklist
  text).
- [ ] Edit `src/agents/orchestrator.md` § "Review pipeline" to add the docs-only direct-review
  branch (orchestrator applies `reviewer.md` § 8 itself in place of spawning `reviewer`, before
  steps 2–3).
- [ ] Run `bun run build`; commit regenerated mirrors alongside the two source edits.
- [ ] Open PR with `Closes #143`, AC-mapping table, and Decision Records section.

## Sprint Contract

Done when:
- `src/references/review-core.md` § "Docs-only PRs" explicitly requires the orchestrator's
  direct-review path to apply `reviewer.md` § 8's four checks (by cross-reference, not
  duplication) before running `review-aggregate.ts`, with `BLOCK` severity stated.
- `src/agents/orchestrator.md` § "Review pipeline" explicitly documents the docs-only
  direct-review branch, confined to that section — no other section modified.
- No `src/` file outside the two declared Touch-Paths is edited.
- `bun run build && bun run verify` green; `bun test` green; regenerated mirrors committed.
- PR description contains `Closes #143` and a Decision Records section.
- All three issue AC boxes satisfied: (1) direct-review path requires §8-equivalent checks, (2)
  `orchestrator.md`'s direct-review dispatch logic touched, (3) build/verify green.
