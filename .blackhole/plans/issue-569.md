---
issue: 569
plan_base_commit: 63d170f
track: quick
task_type: docs
ui_gate: null
rulings_checked_at: 4
---

# Issue #569 — investigator.md: dedup the "Companion INDEX row" subsection (analyze vs investigate, #480 fast-follow)

## Objective

Collapse the `analyze` sub-mode's "Companion INDEX row" subsection in `src/agents/investigator.md`
into a pointer back to the `investigate` sub-mode's already-canonical statement of the same
manifest-entry mechanism, matching the pointer shape PR #572 (issue #480) already established one
section up in this same file for the "Promotion target" paragraph. Keep every named obligation
(manifest field list, the `type: analysis` frontmatter mapping, the target file) discoverable from
the `analyze` section by pointer, per `V-DOC-05` — never delete the load-bearing explanation, only
the duplicate copy.

Pareto (from the issue): Gain 4 (closes a second independently-driftable copy of a manifest-entry
contract with three live consumers — `implementer.md` § Carry Staged Artifacts D2/#467, the
reviewer audit tracked in #468, and the schema in `blackhole-state.md` § Staging) × (11 − Effort 2)
= **36** ≥ 30 — proceeds.

## Claims Verified

| Claim | Status | Evidence |
|---|---|---|
| `src/agents/investigator.md` carries a "Companion INDEX row" subsection in both `investigate` and `analyze` sub-modes | CONFIRMED | `src/agents/investigator.md:74` (`investigate`), `src/agents/investigator.md:125` (`analyze`) — grepped `Companion INDEX row`, exactly 2 matches |
| Issue's cited line ranges (74-88 investigate / 130-144 analyze, "as of `ac80755`") | STALE, corrected | Current HEAD is `63d170f`, not `ac80755`. PR #572 (`f9b9900`, merged, closes #480) shortened the `analyze` sub-mode's preceding "Promotion target" paragraph by 5 net lines (+5/-10), shifting everything below it up by 5 lines. **Current ranges: `investigate` 74-88, `analyze` 125-139** (130−5=125, 144−5=139 — consistent with the shift) |
| The two blocks are identical except two token substitutions (`sub_mode`/`route` values) | CONFIRMED — genuinely verbatim, not drifted | Read both blocks in full (`investigator.md:74-88` vs `:125-139`) and diffed line-by-line. Every sentence, every phrase, every V-code citation (`V-DRY-01`), and the parenthetical rationale `(issue #490, ADR-021 D2 — makes R-001's INDEX-maintenance axis true for the carry-step)` are byte-identical. The **only** differences: `sub_mode: investigate` → `sub_mode: analyze` in the frontmatter-mapping-key mention (line 81 vs 132), and `route: investigate`, `sub_mode: investigate` → `route: analyze`, `sub_mode: analyze` in the manifest-entry field list (line 84-85 vs 135). No legitimate per-sub-mode difference was collapsed away — both target the same `documentation/INDEX.md` file, the same `target_kind: append_row`, the same staged filename pattern. This differs from the Promotion-target paragraph PR #572 fixed, where the target path/filename genuinely differ per sub-mode (`documentation/investigations/{concern-slug}.md` vs `documentation/audits/analysis-issue-N.md`) — no genuine delta exists here beyond the two tokens, so this is a pure dedup, not a trim-and-keep |
| PR #572 (issue #480) establishes a matching precedent for this exact fix shape | CONFIRMED | `git show f9b9900 -- src/agents/investigator.md`: replaced the `analyze` Promotion-target paragraph with `"same staging mechanism (...) as \`investigate\` sub-mode's Promotion target above; only the target path and staged filename differ."` — a compressed parenthetical-list-plus-pointer pattern, 15 lines → 10 lines (5 net line reduction) |
| `scripts/lib/build/targets.ts` exists (Touch-Paths dist-tree citation) | CONFIRMED | `ls scripts/lib/build/targets.ts` — present (0-byte placeholder is normal; it's a TS module, not a data file, checked via `ls` not content) |
| `docs_governance.enabled` is `true` on this repo | CONFIRMED | `.blackhole/config.json` → `docs_governance.enabled: true`, `write_governance: true` |
| No active `product-principles.md` ruling conflicts with this change | CONFIRMED — no conflict | Read `documentation/reference/product-principles.md` in full, `rulings_revision: 4`. R-001 (documentation floor), R-002 (merge_mode), R-003 (AskQuestion executive summary) — none govern agent-prompt source-file prose dedup; this diff touches no `documentation/` file and no `AskQuestion` interaction |
| `src/agents/investigator.md` carries no `CONTENT_GATE_BUDGETS` line-ceiling entry | CONFIRMED (reused from #480's plan, still true) | `scripts/lib/build/facts.ts` — only `orchestrator.md`, `planner.md`, `worker-schemas.md`, `hook-schemas.md` carry an explicit ceiling; this edit is a net line-count reduction regardless |

## Touch-Paths

- `src/agents/investigator.md` (source)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact (`docs_governance.enabled: true`)

None — `src/agents/investigator.md` is agent-prompt source, not a file under `documentation/`.
This is a textual DRY restructuring of one `analyze` sub-mode subsection with no behavioral change
and no consumer doc describing this subsection's specific wording.

## Task Breakdown

- [ ] **Re-confirm line ranges against the current worktree HEAD** (not the issue's stale
  `ac80755` citation, and not this plan's `63d170f` citation if further drift landed since) —
  re-run `grep -n "Companion INDEX row" src/agents/investigator.md` immediately before editing. —
  **AC**: exactly 2 matches found; the `analyze` sub-mode's match location is confirmed before any
  edit; if it has moved from line 125, note the new number in the PR description.
- [ ] **Replace the `analyze` sub-mode's "Companion INDEX row" subsection** (lines 125-139 as of
  `63d170f`) with a pointer to `investigate`'s subsection (lines 74-88), retaining only the
  `analyze`-specific delta (the `sub_mode`/`route` token values). Suggested replacement text:

  ```
  **Companion INDEX row** (issue #490, ADR-021 D2): same mechanism (row fragment at
  `.blackhole/staged/<issue>/index-row.md`, the 5-column `documentation/INDEX.md` table row,
  `summary` authored by the investigator, `type`/`status`/`review_trigger` via the
  frontmatter-rewrite mapping table — `type: analysis`, `status: current`,
  `review_trigger: "on file change"` — second manifest entry in the same atomic update,
  `docs_governance` gate) as `investigate` sub-mode's Companion INDEX row above; only the
  `sub_mode`/`route` token values differ — `sub_mode: analyze` (frontmatter-rewrite mapping key)
  and `route: analyze`, `sub_mode: analyze` (manifest entry).
  ```

  This mirrors PR #572's exact compression shape ("same mechanism (...) as `investigate` sub-mode's
  [X] above; only [delta] differ") applied one subsection down. Do not edit `investigate`'s
  subsection (lines 74-88) — it is the canonical statement the new text points back to. Do not
  touch the "Promotion target" paragraphs (already deduped by #572) or any other subsection. —
  **AC**: `grep -c 'Companion INDEX row' src/agents/investigator.md` still returns `2` (the
  heading stays in both sub-modes — only `analyze`'s body compresses); `grep -c
  'makes R.001.s INDEX-maintenance axis true'` (or equivalent literal substring) drops from `2` to
  `1`; the `analyze` section still contains, verbatim or via explicit pointer, the target file
  (`documentation/INDEX.md`), the `type: analysis` mapping, and the manifest-entry obligation
  (discoverability preserved per issue AC #3 / `V-DOC-05`); `investigate`'s subsection (lines
  74-88) is byte-identical to its pre-edit content.
- [ ] **Rebuild the dist trees**: `bun run build` to regenerate every target
  `scripts/lib/build/targets.ts` lists from the edited `src/agents/investigator.md`, and commit the
  regenerated mirrors alongside the `src/` diff. — **AC**: `git status` shows only
  `src/agents/investigator.md` plus generated-tree files changed; no other `src/` file touched.
- [ ] **Verify no regression**, through `with-test-lock` (mandatory on this workstation):
  `bun run verify` and `bun test`. Capture the baseline count from this same worktree at
  `63d170f` before editing (this plan does not have a fresh baseline number to cite — capture it
  live, do not assume #480's `52/52` / `1107 pass` figures still hold; other waves may have
  changed check/test counts since). — **AC**: post-edit `bun run verify` and `bun test` report the
  identical pass/fail counts as the freshly-captured pre-edit baseline in this same worktree. Any
  change to either count is a regression, not an improvement, for a pure-text dedup and must be
  investigated before merge.

## Sprint Contract

Every task above carries its own machine-verifiable AC (line re-confirmation, grep-count deltas,
git-status scope check, verify/test count parity against a freshly-captured baseline). No task
relies on the blanket "all tests and linters pass" fallback.

## Verification limitation (state, don't imply coverage)

Same limitation #480's plan already stated for the adjacent paragraph, restated here rather than
by pointer since this is the plan's own prose, not the agent file's: no test in this repo can
catch a *locality* regression in agent-prompt prose — whether the `analyze` sub-mode stays fully
actionable to an LLM reading only that section in isolation. `bun run verify`'s content-gate
checks confirm structural budgets; `bun test` confirms harness/script behavior; neither exercises
prompt comprehension. Mitigation: the replacement text carries zero sub-mode-specific judgment
(confirmed in Claims Verified above — the only difference between the two original blocks was two
tokens), plus the diff-level grep/discoverability ACs above. Stated, not papered over — matches
the issue's own "Note on the verification limit" section.

## Rollback

Single-file, single-subsection text edit plus a `bun run build` regeneration. Revert via `git
revert` of the resulting commit; no schema, data, or state migration involved.
