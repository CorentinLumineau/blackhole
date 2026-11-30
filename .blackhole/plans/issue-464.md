---
issue: #464
plan_base_commit: 4446419493e5e7a11edf5f111d1d19d18220383e
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #464

## Objective

Add ADR-021 D6 Scope-2's **judgment-side** doc-governance enforcement to `reviewer.md`: a new
`### 27. Doc-Governance Judgment Audit` section that audits per-PR `documentation/` changes for
supersession-chain coherence and related `V-DOC-GOV-01..04` violations, with diff-scoped
**trigger** but tree-wide **target resolution** for `supersedes:` and INDEX paths. Sync
enforcement-site citations in `blackhole-vcodes.md` and retire the "deferred to #464" prose in
`doc-governance.md`. Unblocks epic #442 leg 3.

## Touch-Paths

- `src/agents/reviewer.md`
- `src/references/blackhole-vcodes.md`
- `src/references/doc-governance.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/doc-governance.md` — replace Scope-2 "tracked separately (issue #464)" deferral
  with a live cross-reference to `reviewer.md` §27; keep Scope-1/Scope-2 split intact.
- `src/references/blackhole-vcodes.md` — retarget `V-DOC-GOV-01..04` `Primary enforcement site`
  cells from `doc-governance.md § …` rule-definition cites to `reviewer.md §27`; remove the
  stale "no reviewer audit site exists" parenthetical on `V-DOC-GOV-01` (that was the gap this
  issue closes).
- `src/references/hunt/docs.md` — optional one-line complementarity note only if §27 prose
  would otherwise duplicate hunt heuristics without citing them; prefer cite-not-restate
  (`V-INT-02`).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` (or at minimum `bun test scripts/verify.vcode-citation.test.ts`) before editing; quote pass/fail counts in completion evidence. — **AC**: baseline verify run recorded.
- [ ] **Draft §27 in `reviewer.md`**: Insert `### 27. Doc-Governance Judgment Audit` immediately
  before `## Output Format`, following the numbered-section shape of §25 (config gate, detection,
  vacuous gate, per-check bullets, UNTRUSTED note). Required content:
  - **Config gate** (inert when absent/false): skip entire §27 when `docs_governance.enabled` does
    not resolve `true` **or** `docs_governance.write_governance === false` — identical two-flag
    gate to §25 (`config-template.md` SSOT, issue #477).
  - **Detection** (diff-scoped trigger): fires when the PR diff adds, modifies, renames, or
    deletes any file under `documentation/` in the reviewed repo. No `documentation/` paths in
    the diff → vacuous gate, emit no §27 findings (same conditional-omission discipline as
    §§16/17/21/25).
  - **Tree-wide resolution** (binding AC): supersession and INDEX target checks **read the live
    repo tree**, not only diff hunks — an unresolved `supersedes:` target or a dangling INDEX row
    often sits in a file the diff never touched; cite that file's `file:line` anyway.
  - **Checks** — each finding uses an existing `V-DOC-GOV-01..04` code only (no new V-codes,
    no `V-DOC-04`; hunt/docs.md keeps tree-wide periodic `V-DOC-04`):
    | Check | V-code | Trigger | Tree-wide resolution |
    |-------|--------|---------|-------------------|
    | New `documentation/` file with no search-before-write evidence | `V-DOC-GOV-01` | diff adds file | grep consumer `documentation/` + INDEX for same concern |
    | Added/modified doc missing `type`/`status` frontmatter | `V-DOC-GOV-02` | diff touches doc | frontmatter block at `file:1` |
    | New doc filename with `-YYYY-MM-DD` suffix (ADR exempt) | `V-DOC-GOV-03` | diff adds file | path only |
    | Unresolved `supersedes:` — target missing or not `deprecated`/`superseded` | `V-DOC-GOV-04` | diff sets/changes `supersedes:` **or** diff substantively replaces content without deprecating prior doc | read target file anywhere in tree |
    | INDEX row `path` resolves to no file (moved/split/deleted without index update) | `V-DOC-GOV-01` | diff moves/renames/deletes under `documentation/` **or** diff adds INDEX row | read full `documentation/INDEX.md` (and per-folder indexes when present) |
    | Folder reorganized without index following | `V-DOC-GOV-01` | diff renames/moves paths across `documentation/<folder>/` boundaries | compare diff path renames against INDEX rows |
  - **Severity**: default `WARN` per `blackhole-vcodes.md`; honor
    `docs_governance.severity_overrides` when present.
  - **Reuse**: cite `doc-governance.md` rule sections and `hunt/docs.md` § Finding file/line
    convention — do not restate INDEX/`supersedes:` heuristics inline (`V-INT-02`/`V-DRY-01`).
  - **Explicit non-goal**: §27 does not duplicate §10 (`V-ADA-*` companion-file audit) or
    `doc-health.check.ts` Scope-1 mechanical checks.
  — **AC**: `rg '### 27\\. Doc-Governance Judgment Audit' src/agents/reviewer.md` returns one
  match; section contains literal tokens `docs_governance.enabled`, `docs_governance.write_governance`,
  `vacuous`, all four `V-DOC-GOV-0[1-4]` codes, and the phrase `tree-wide`.
- [ ] **Sync `blackhole-vcodes.md`**: For each `V-DOC-GOV-01..04` row, set `Primary enforcement
  site` to `reviewer.md §27 (Doc-Governance Judgment Audit)` while keeping the `doc-governance.md
  § …` rule definition as the description text (same split as `V-AUTO-02` / §25). Remove
  `V-DOC-GOV-01`'s "no reviewer audit site exists" parenthetical.
  — **AC**: `bun run scripts/checks/vcode-citation.check.ts` (via `bun run verify`) passes —
  each `V-DOC-GOV-0[1-4]` code string appears inside the resolved §27 body.
- [ ] **Update `doc-governance.md` deferral prose**: Replace "tracked separately (issue #464)"
  / "deferred" Scope-2 sentences with a forward cite to `reviewer.md` §27 as the live enforcement
  site; do not weaken Scope-1/Scope-2 boundary text.
  — **AC**: `rg 'issue #464' src/references/doc-governance.md` returns zero matches; `reviewer.md
  §27` is cited at least once.
- [ ] **Rebuild & verify**: `bun run build` then `bun run verify`; quote final pass counts.
  — **AC**: build and full verify green; no file outside Touch-Paths modified.

## Sprint Contract

| Criterion | Check | Expected |
|-----------|-------|----------|
| §27 exists with supersession-chain + INDEX coherence checks | `rg` + read §27 | Config gate, diff trigger, tree-wide resolution, four V-DOC-GOV codes |
| Findings map to `V-DOC-GOV-01..04` only | read §27 + vcodes table | No new V-codes; no `V-DOC-04` in §27 |
| Inert when governance off | read §27 config gate | Matches §25 two-flag gate |
| `src/` only + rebuild | `git diff --name-only` | Only Touch-Paths paths changed before dist regen |
| Epic #442 leg 3 closed | issue AC checklist | All five GitHub AC boxes satisfiable from above |
