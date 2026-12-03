---
type: plan
summary: "Plan for the root PHILOSOPHY.md plugin philosophy sheet (epic #1518 step 0), owner-gated"
status: archived
outcome: implemented
review_trigger: "on issue-close #1857"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan - Issue #1857

## Objective

Write a short, versioned `PHILOSOPHY.md` at the repo root (epic #1518, step 0): a concrete sheet, not a slogan. Pareto: gain 6, effort 3, priority 48 (>= 30, plan proceeds). It is aligned with the generic Mercure contract in AI/mercure#1088 but is a different file; Blackhole may cite #1088, never the reverse (one-way pro/perso link). The PR is held open (`merge_mode: leave-open`) until the owner approves; it blocks the auditor runner child of #1518.

## Touch-Paths
- `PHILOSOPHY.md` (new, repo root)
- `README.md` (one row in "Start here" linking PHILOSOPHY.md; only if it stays a one-line addition)
- `documentation/**` (only if a check requires an index row; a root-level file is not under `documentation/`, so none is expected)

No `src/**` or `scripts/**` change, so no dist-tree regeneration.

## Documentation Impact
README "Start here" table gains a PHILOSOPHY.md row. `documentation/INDEX.md` is generated from `documentation/**` frontmatter and PHILOSOPHY.md lives outside that tree, so no index row and no lifecycle frontmatter; the version marker is an in-body line instead (`Version: 1.0.0 (2026-12-03)`, with a short change-log line).

## Task Steps
1. Read-only grounding before writing: `README.md`, `AGENTS.md`, `ARCHITECTURE.md`, `documentation/reference/product-principles.md` (do not contradict an `active` ruling), the feature inventory from `src/agents/` and `src/references/` names, and the epic #1518 body (section 0 is the content spec). Every feature named in the inventory must exist on `origin/main` (V-DOCFACT-01).
2. Write `PHILOSOPHY.md` with these sections, in order: version marker; key role; why it exists; inventory of main features; what it concretely does for coding procedures (quality, review, security, workflow discipline: campaigns, autonomy, traces) with a concrete mechanism per claim (V-code, gate, script); goals, scope, non-goals; boundary with Mercure; boundary with consumer repos (personal: monorepo; pro: via the Mercure contract only).
3. Pin the split verbatim in the Mercure-boundary section: Mercure = Pro, HITL, knowledge packs, shared audit contract, no `--auto`/`AUTO_MODE`; Blackhole = autonomous/headless execution, campaigns, unsupervised audits, reuses the contract without depending on any Mercure auto mode, personal and marketplace-ready. Mercure auto mode appears only as a stated non-dependency. Mercure marketplace presence is undecided and out of scope (state it as such).
4. One-way link rule: cite AI/mercure#1088 as a reference only; add nothing that makes Mercure point to Blackhole.
5. Add the README "Start here" row. Keep it one line.
6. PR body: `Closes #1857`, state that the PR is leave-open and awaits owner approval; do not merge or enable auto-merge.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `test -f PHILOSOPHY.md` and `grep -c '^## ' PHILOSOPHY.md` >= 7, with headings matching each of: role, why, features, coding procedures, goals/scope/non-goals, Mercure boundary, consumer boundary; and `grep -nE '^Version: [0-9]+\.[0-9]+\.[0-9]+' PHILOSOPHY.md` returns a line.
- **AC2**: `grep -nEi 'AUTO_MODE|--auto' PHILOSOPHY.md` matches only lines that also say non-dependency / no / never / without (sweep scope: `PHILOSOPHY.md` only; exemptions: the stated-non-dependency sentences).
- **AC3**: the PR is open, unmerged, carries the leave-open hold, and its body states owner approval is required.
- **AC4**: CI `bun run verify` green on the PR head, including `V-DOCHEALTH-01/02/04` (the generated index is unchanged) and `V-CONTENTGATE-*` for any touched file; the CI run is the evidence (no local suite).
- **AC5**: `grep -n 'git.dev.e-xpertsolutions.lan' PHILOSOPHY.md` shows at most the single #1088 citation, and no file under `documentation/` is changed to point Mercure-ward in reverse.

## Codebase Conventions
- Root companion docs (`README.md`, `AGENTS.md`, `ARCHITECTURE.md`) are hand-authored markdown; `documentation/INDEX.md` is generated (`doc-governance.md` § INDEX.md Maintenance) and only covers `documentation/**`.
- Comment/prose discipline: no issue-number archaeology beyond the one epic and #1088 citations the issue requires.
- English prose; the epic body is French but repo docs are English.

## Open Points
No product doubt remains below the confidence threshold: the issue fixes the location, sections and split. Merge hold and "leave-open" are orchestrator-side (`merge-gate.md` § leave-open); the plan only requires the PR to say so.
