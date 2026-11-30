---
issue: #709
plan_base_commit: f28dcee5
track: quick
task_type: docs
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #709

## Objective

`review-core.md` § Reviewer prompt requirements currently states, unconditionally, that "every
`reviewer` delegation MUST include ... Full V-code audit checklist from `{{VCODES_PATH}}`" —
but `reviewer.md` §13 (Recheck mode) explicitly scopes the audit to fix-commit changed lines
only ("do not re-run the full §§1–10 checklist against the whole PR diff") and §24 (Independent
Security Verification mode) explicitly forbids it outright ("do not run §§1–23's full
checklist"). The requirements list is wrong for two of the four dispatch modes it claims to
govern universally. Fix: replace the flat "MUST include" list with a per-mode table (full /
security-mode / recheck / verification) stating which inputs each mode actually receives, and
point §13/§24 at that table instead of leaving the contradiction standing. Prose only — no new
V-code, no new check, no agent identity change (issue #439's "same agent identity" decision
stands, per R-06's own AC).

**Rulings ledger**: `documentation/reference/product-principles.md` read at `rulings_revision: 5`.
`rulings_checked_at: 5`, `ruling_conflicts: []` — none of R-001 (documentation floor, N/A — no
`documentation/` tree change), R-002 (merge-mode default), R-003 (executive-summary gate
content), or R-004 (campaign-implements-ActionMan-reviews) bear on a reviewer-prompt-contract
prose fix.

## Touch-Paths

- `src/references/review-core.md` — plus all generated dist trees per
  `scripts/lib/build/targets.ts`
- `src/agents/reviewer.md` §13, §24 — plus all generated dist trees per
  `scripts/lib/build/targets.ts`

Edit the two `src/` files only, then `bun run build`, and commit the regenerated trees in the
same PR (`V-BUILD-01`, ~8 mirrored files per touched `src/` file — `.claude/`, `.cursor/`,
`skills/`, `codex-*`, `.agents/build/`, `plugins/blackhole/`, `plugins/blackhole-claude/`,
`plugins/blackhole-agent-plugins/`). Do not hand-edit any compiled tree.

## Documentation Impact

None — both Touch-Paths are compiled prompt sources under `src/`, not `documentation/` tree
files; no `ARCHITECTURE.md`, `DESIGN.md`, or `documentation/decisions/INDEX.md` entry is
affected by this prose reconciliation, and no new V-code is added (Ground rule 6's "docs in the
same PR" obligation is inert here — nothing outside `src/` changes).

## Codebase Conventions

- **Pointer, not restatement** (`V-DOC-05`): the new per-mode table lives in exactly one place —
  `review-core.md` § Reviewer prompt requirements. `reviewer.md` §13/§24 gain a one-line citation
  into that table, not a copy of its rows — matches this repo's existing discipline (e.g.
  `blackhole-vcodes.md`'s "Primary enforcement site" column citing a single canonical site per
  V-code, never duplicating the check logic inline).
- **Citation resolvability** (`V-CITE-01`): a citation of the form `` `file.md` § Heading Name ``
  must resolve to a literal `## `/`###` heading whose text equals or starts with `Heading Name`
  (`scripts/checks/vcode-citation.check.ts:` `resolveSection`). Do not rename the
  `## Reviewer prompt requirements`, `### 13. Recheck-Mode Compliance`, or
  `### 24. Independent Security Verification Mode (...)` headings — nothing in this repo cites
  them by number today (verified: no `review-core.md § Reviewer prompt requirements`,
  `reviewer.md §13`, or `reviewer.md §24` numeric/named citation exists elsewhere in
  `src/references/*.md` or `src/agents/*.md` or `blackhole-vcodes.md`), but a rename would still
  needlessly widen this PR's blast radius against `phase-review.md`'s own prose reference to
  "§ Reviewer prompt requirements"-adjacent content.
- **Content-gate budget is not a constraint here** (Ground rule 4): `review-core.md` is **not**
  a `CONTENT_GATE_BUDGETS` key (`scripts/lib/build/facts.ts:108-117` lists only
  `orchestrator.md`, `planner.md`, `reviewer.md`, `implementer.md`, `worker-schemas.md`,
  `hook-schemas.md`, and the two glob classes) — it has no size ceiling. `reviewer.md` does:
  measured at this plan's base commit, its sole `## ` section ("## Audit Checklist", lines
  17-713) is 697 LOC against a 804-LOC section budget (107 lines of headroom), and the whole
  file is 778 LOC against a 902-LOC file budget (124 lines of headroom). The two one-line
  citation additions to §13/§24 (well under 10 LOC combined) fit with wide margin — do not use
  this headroom as license to restate the table's content inline in either subsection.

## Task Steps

- [ ] **Task 1 — Replace the flat "MUST include" list in `review-core.md` § Reviewer prompt
      requirements with the per-mode table.** Replace the current numbered list (items 1-5,
      ending "... cite by path; do not restate patterns inline.") with:

  ```markdown
  ## Reviewer prompt requirements

  Every `reviewer` delegation MUST include a dispatch mode (`full` / `security-mode` /
  `recheck` / `verification`) and output format per `worker-schemas.md` reviewer contract. The
  remaining inputs are dispatch-mode-dependent, not universal — `reviewer.md` §13 (Recheck) and
  §24 (Verification) narrow the checklist and diff scope by design; this table is their
  citation target, not a restatement each mode must independently reconcile against.

  | Mode | PR diff scope | Touch-Paths + schema baseline | Full V-code checklist (`{{VCODES_PATH}}`, §§1–23) | Findings input | Attack-signature scan |
  |------|----------------|-------------------------------|------------------------------------------------------|------------------|-------------------------|
  | Full (ordinary dispatch) | Whole PR diff | Yes | Yes | — | — |
  | Security-mode (§ Security-mode review, `route.security_review_required` resolved `true`) | Whole PR diff | Yes | Yes | — | Yes — diff-scoped, `src/references/security-attack-signatures.md` (cite by path; do not restate patterns inline) |
  | Recheck (§ Recheck mode, `reviewer.md` §13) | Fix commits only, plus one full-diff Objective Fulfillment comparison (GAP-2 remedy) | Yes | No — scoped to fix commits' changed lines; §§1–10 not re-run against the whole diff | Prior findings `{finding_id, summary}[]` | — |
  | Verification (§ Independent security verification, `reviewer.md` §24) | Never the full PR diff | — | No — §§1–23 not run | Stamped findings `{finding_id, vcode, severity, file, line, summary}[]` | — |

  Full and security-mode differ only in the attack-signature-scan column — security-mode is the
  primary full-audit dispatch with that one addition, not a fifth independent mode.
  ```

  **AC**: `git diff src/references/review-core.md` shows the old 5-item numbered list under
  `## Reviewer prompt requirements` fully removed and replaced by the table above (or a
  content-equivalent revision); `grep -c '^## Reviewer prompt requirements$' src/references/review-core.md`
  still returns `1` (heading text unchanged, `V-CITE-01` resolvability preserved); the table's
  four mode rows are individually greppable (`grep -E '^\| (Full|Security-mode|Recheck|Verification)' src/references/review-core.md` returns 4 lines).

- [ ] **Task 2 — Point `reviewer.md` §13 at the table instead of leaving its scoping rule to
      silently diverge from the (old) universal claim.** Immediately after the
      `### 13. Recheck-Mode Compliance` heading, before its existing bullet list, insert one
      line:

  ```markdown
  Inputs for this mode: `review-core.md` § Reviewer prompt requirements (per-mode table,
  "Recheck" row) — the bullets below are this mode's *procedure*, not a restatement of its
  *input contract*.
  ```

  **AC**: `grep -A1 '^### 13\. Recheck-Mode Compliance' src/agents/reviewer.md` shows the new
  citation line before the first `*   **Detection**` bullet; `bun run scripts/checks/vcode-citation.check.ts`-covered
  citation (`review-core.md § Reviewer prompt requirements`) resolves (verified via Task 4's
  `bun run verify` — `V-CITE-01` reports `ok: true`).

- [ ] **Task 3 — Same citation for `reviewer.md` §24.** Immediately after the
      `### 24. Independent Security Verification Mode (`V-SEC-07`, issue #439)` heading, before
      its existing bullet list, insert one line:

  ```markdown
  Inputs for this mode: `review-core.md` § Reviewer prompt requirements (per-mode table,
  "Verification" row) — the bullets below are this mode's *procedure*, not a restatement of its
  *input contract*.
  ```

  **AC**: `grep -A1 '^### 24\. Independent Security Verification Mode' src/agents/reviewer.md`
  shows the new citation line before the first `*   **Detection**` bullet.

- [ ] **Task 4 — Build, verify, and confirm the content-gate/citation checks pass without any
      `CONTENT_GATE_BUDGETS` value having been raised.** Run:

  ```bash
  bun run build
  bun run verify
  bun test scripts/verify.content-gates.test.ts scripts/verify.vcode-citation.test.ts
  ```

  **AC**: `bun run build` exits 0 and regenerates the mirrored trees (confirm via
  `git status --porcelain` showing changes under `.claude/`, `.cursor/`, `skills/`, `codex-*`,
  `.agents/build/`, `plugins/*` alongside the two `src/` files — commit all of it together);
  `bun run verify` exits 0 with `V-CONTENTGATE-01: ok: true` and `V-CITE-01: ok: true` in its
  output (grep the run's JSON/text output for both ids); the two targeted test files pass;
  `git diff scripts/lib/build/facts.ts` is empty (no `CONTENT_GATE_BUDGETS` entry touched,
  confirming the budget was not raised to make this land).

## Sprint Contract

- **What "done" looks like**: `review-core.md` § Reviewer prompt requirements states which
  inputs each of the four dispatch modes receives via one table; `reviewer.md` §13 and §24 each
  cite that table instead of independently (and, for §24, contradictorily) restating or omitting
  the checklist scope; `bun run build && bun run verify` is green; no `CONTENT_GATE_BUDGETS`
  value changed.
- **Out of scope**: any new compiled agent variant, any change to `phase-review.md`'s own
  "Reviewer prompt must include" section (a distinct, out-of-Touch-Paths sibling list at
  `src/references/phase-review.md:41` that shares the same unconditional-"Full V-code audit
  checklist" phrasing — flagged here for a possible follow-up issue, not touched by this plan
  per its Scope's explicit `Out:` line and `V-SCOPE-02`), and any renumbering of `blackhole-vcodes.md`
  V-code rows (none apply to this change).
