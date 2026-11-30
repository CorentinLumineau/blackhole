---
issue: #480
plan_base_commit: ac80755
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #480: investigator.md — dedup the `analyze` sub-mode's Promotion-target paragraph

## Objective

Collapse the `analyze` sub-mode's "Promotion target" paragraph in `src/agents/investigator.md`
into a pointer back to the `investigate` sub-mode's already-canonical statement of the same
staging mechanism, closing the deferred `V-DRY-02` WARN from PR #475's review (issue #465,
ADR-021 D1). Keep every load-bearing detail (the `docs_governance` gate, the `V-AUTO-02`
obligation, the carry-step handoff) discoverable from both sub-modes — per `V-DOC-05`, remove the
duplicate *copy*, never the canonical explanation.

Pareto check: Gain 4 (closes a real deferred WARN; the staging contract it describes is
consumed by #467's carry-step and #468's audit, so today's two independently-driftable copies
are a live risk to both) × (11 − Effort 2) = 36 ≥ 30 — proceeds.

## Line-range verification (superseding the issue's stale citation)

The issue cites lines 49-59 (`investigate`) and 89-99 (`analyze`) as of PR #475's merge.
`investigator.md` has since grown (issue #454 added the Escalation subsection, issue #490 added
the Companion INDEX row subsections to both sub-modes) — this repo has an open cluster of exactly
this failure mode (line citations into churning files going stale: #481, #564, #565). **Verified
against `plan_base_commit: ac80755`, current ranges are:**

- `investigate` sub-mode Promotion target paragraph: **lines 62-72**
- `analyze` sub-mode Promotion target paragraph: **lines 118-128**

Confirmed word-for-word duplicate content (the issue's claim holds): the "Stage a copy..."
sentence, the "Append the entry..." sentence, the "When `docs_governance.enabled`..." gate
sentence, the "This is staging, not a promotion commit..." sentence, and the "Missing promotion
is `V-AUTO-02`." sentence are identical in both paragraphs, differing only in the embedded target
path/filename token (`documentation/investigations/{concern-slug}.md` /
`.blackhole/staged/<issue>/{concern-slug}.md` vs. `documentation/audits/analysis-issue-N.md` /
`.blackhole/staged/<issue>/analysis-issue-N.md`).

## Design Decision — extract vs. trim vs. leave-as-is

Three options per the delegation brief:

- **Extract to a shared anchor** (chosen). The issue's own cited precedent —
  `planner.md`'s `resume_context: design_approved` branch pointing back to the `ready` branch
  ("via the same Bash heredoc + atomic `mv` write and manifest append as the `ready` branch
  above" instead of restating the mechanism) — is already the working convention inside this
  exact file: both sub-modes already say "via the same Bash heredoc + atomic `mv` pattern used
  for the note file itself (see § Tool policy above)" for an adjacent mechanism, and that
  in-file pointer has not caused a locality regression. The usual risk this delegation flagged —
  "an agent reading only its own sub-mode section has to resolve a pointer" — is real for a human
  skimming one section in isolation, but `investigator` (like every blackhole agent) receives its
  entire system prompt as one contiguous block; a same-file forward/backward pointer costs it
  nothing a cross-reference into `blackhole-state.md` doesn't already cost it today. The four
  identical sentences are pure mechanism (staging path pattern, manifest schema, gate condition,
  carry-step ownership, V-AUTO-02) with zero interpretive judgment attached — nothing about *how*
  to stage differs between `investigate` and `analyze`, only *where*.
- **Trim to genuine delta, keep both** (rejected). Would leave the same four sentences
  duplicated, just reworded slightly — does not close the finding, only cosmetically disguises
  it.
- **Leave as-is / won't-fix** (rejected). This is not a case of duplication-as-load-bearing-
  locality: the four sentences carry zero sub-mode-specific meaning. Closing this as won't-fix
  would be declining a real, low-cost DRY fix with no offsetting benefit.

`investigate`'s paragraph (lines 62-72) becomes the canonical statement and is **not edited**.
`analyze`'s paragraph (lines 118-128) is replaced with a pointer plus its own delta.

### Scope note — a newer, more severe duplicate exists one section down (not in this issue's AC)

The "Companion INDEX row" subsections added by issue #490 (lines 74-88 and 130-144) are an even
starker instance of the same pattern — identical in every word except two token substitutions
(`sub_mode: investigate`/`route: investigate` vs. `sub_mode: analyze`/`route: analyze`, both
resolving to the same `type: analysis` mapping). This issue's AC and Touch-Paths scope the fix to
the "Promotion target" paragraph only (matching the issue title and the reviewer's original
V-DRY-02 finding, filed before #490 landed). Fixing the newer block here would be scope creep
past this issue's stated AC (`V-SCOPE-01`). Recommend filing a fast-follow issue for the
Companion INDEX row duplication once this one merges — same fix shape, same justification, larger
absolute duplication (~13 lines vs. ~8).

## Touch-Paths

- `src/agents/investigator.md` (source)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact (`docs_governance.enabled: true`)

None — `src/agents/investigator.md` is agent-prompt source, not a file under `documentation/`.
This is a textual DRY restructuring of two sub-mode paragraphs with no behavioral change and no
consumer doc describing this paragraph's specific wording.

## Task Breakdown

- [ ] **Confirm line ranges against the current worktree HEAD** (not the stale issue citation) —
  re-run the Grep this plan used before editing, since another wave may have touched the file
  since `plan_base_commit`. — **AC**: the `analyze` sub-mode's "Promotion target:" line number is
  re-confirmed immediately before editing; if it has moved from 118, note the new number in the
  PR description.
- [ ] **Replace the `analyze` sub-mode's Promotion target paragraph** (lines 118-128 as of
  `ac80755`) with a pointer to `investigate`'s paragraph (lines 62-72), retaining only the
  `analyze`-specific delta (target path, staged filename). Suggested replacement text:

  ```
  Promotion target: the analysis note is promoted to `documentation/audits/analysis-issue-N.md`,
  staged at `.blackhole/staged/<issue>/analysis-issue-N.md` — same staging mechanism (Bash
  heredoc + atomic `mv`, absolute repo-root staging directory, manifest append,
  `docs_governance` gate, carry-step promotion, `V-AUTO-02` on a missed promotion) as
  `investigate` sub-mode's Promotion target above; only the target path and staged filename
  differ.
  ```

  Do not edit `investigate`'s paragraph (lines 62-72) — it is the canonical statement the new
  text points back to. Do not touch the Companion INDEX row subsections (lines 74-88, 130-144) —
  out of scope per the Scope note above. — **AC**: `grep -c 'This is staging, not a promotion
  commit' src/agents/investigator.md` returns `1` (was `2`); `grep -c 'Missing promotion is'`
  returns `1` (was `2`); the `analyze` section still contains its own target path
  (`documentation/audits/analysis-issue-N.md`) and staged filename
  (`.blackhole/staged/<issue>/analysis-issue-N.md`) verbatim, and still names `docs_governance`
  and `V-AUTO-02` (discoverability preserved per AC #2 of the issue).
- [ ] **Rebuild the dist trees**: `bun run build` to regenerate every target
  `scripts/lib/build/targets.ts` lists from the edited `src/agents/investigator.md`, and commit
  the regenerated mirrors alongside the `src/` diff. — **AC**: `git status` shows only
  `src/agents/investigator.md` plus generated-tree files changed; no other `src/` file touched.
- [ ] **Verify no regression**, through `with-test-lock` (mandatory on this workstation):
  `bun run verify` and `bun test`. — **AC**: `bun run verify` reports the same **52/52** checks
  green as the `ac80755` baseline; `bun test` reports the same **1107 pass / 0 fail** as the
  `ac80755` baseline. Any change to either count is a regression, not an improvement, for a
  pure-text dedup and must be investigated before merge.

## Verification limitation (state, don't imply coverage)

No test in this repo (or any repo) can catch a *locality* regression in agent-prompt prose — i.e.
whether the `analyze` sub-mode is still fully actionable to an LLM reading only that section in
isolation. `bun run verify`'s content-gate checks confirm structural budgets (line counts,
required subsections) and `bun test` confirms harness/script behavior; neither exercises prompt
comprehension. This plan's mitigation is the Design Decision above (mechanism-only extraction,
zero sub-mode-specific judgment lost) plus the diff-level AC checks (grep counts, docs_governance/
V-AUTO-02 discoverability) — not a substitute for prompt-comprehension coverage, which does not
exist as a category of test here.

Note: `src/agents/investigator.md` is **not** listed in `scripts/lib/build/facts.ts`'s
`CONTENT_GATE_BUDGETS` (only `orchestrator.md`, `planner.md`, `worker-schemas.md`, and
`hook-schemas.md` carry an explicit line-ceiling gate) — this edit has no ceiling to check either
way, and it is a net line-count *reduction* regardless.

## Rollback

Single-file, single-paragraph text edit plus a `bun run build` regeneration. Revert via
`git revert` of the resulting commit; no schema, data, or state migration involved.
