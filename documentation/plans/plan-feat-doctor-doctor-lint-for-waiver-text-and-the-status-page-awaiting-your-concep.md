---
type: plan
summary: "Slice S5 of #1688: D-DISPATCH-01 doctor lint for waiver text (dispatchable now) and the 'awaiting your concept approval' status row (waits on UI approval)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1708"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1708

## Objective

Slice S5 of #1688: (S5.1) a doctor lint, `D-DISPATCH-01` (WARN), that flags text telling workers to continue past, ignore or treat as fine a `V-AUTO-03` / `route-artifacts.ts` refusal; (S5.2) an "awaiting your concept approval: N" row in the status page's existing "Your move" list. Advisory backstop: the gate itself (S1, #1704/#1705, closed) is what refuses; this only surfaces waiver text and parked approvals.

Priority: Gain 4 x (11 - Effort 3) = 32 (>= 30, V-PARETO-03 holds).

Binding split inside this issue (issue body, owner answers 2026-11-30): **S5.1 and S5.3 are dispatchable now; S5.2 waits on the owner's UI approval (`ui_gate: pending`) and must not be built until the stamp becomes `approved`.** Return is `ready` for the whole plan, but an implementer ships S5.1 + S5.3 first and leaves S5.2 unchecked until approval. No issue comments exist; the owner answers Q1-Q3 are in the issue body and are the binding input.

State on `origin/main` (029f39b34): `scripts/route-artifacts.ts` verdict, `concept-approval.ts` and `campaign-record.ts resolve` (gate `concept-approval`) are merged. `workflows/campaign-chains.js` does not exist yet (S4, #1707 open), so the "shipped workflow passes" AC is asserted over whatever `workflows/*.js` holds (zero files today) plus a fixture proving the glob picks one up; S4.4's own test already requires its text to pass this lint.

## Touch-Paths

S5.1 and S5.3 (dispatchable now):
- `scripts/lib/dispatch-waiver-lint.ts` (new)
- `scripts/lib/dispatch-waiver-lint.test.ts` (new)
- `scripts/doctor.ts`
- `scripts/doctor.test.ts`

S5.2 (only after `ui_gate: approved`):
- `scripts/lib/campaign-status/board.ts` (`buildMoves` takes the parked concept-approval decisions)
- `scripts/lib/campaign-status/report.ts` (pass `input.pending` into the moves)
- `scripts/lib/campaign-status/html.ts` (`movesSection`: header line, no new panel)
- `scripts/lib/campaign-status/dashboard.ts` (text dashboard: same row)
- `scripts/lib/campaign-status/data.ts` (only if the moves projection needs an extra field)
- `scripts/lib/campaign-status/report.test.ts`, `html.test.ts`, `data.test.ts` (cases beside the existing moves tests)
- `templates/status-dashboard/index.html` (only if the template cannot render the row from the existing `moves` list; then bump `bh-template-version` per `status-page.md`)
- `src/references/status-page.md` (one clause in the "Your move" bullet), plus all generated dist trees per `scripts/lib/build/targets.ts`

`scripts/lib/campaign-status/pending-decisions.ts` is read, not edited (the `gate` field already exists); the parent plan listed it, it is not needed. No path of S1-S4 is touched.

## Documentation Impact

- S5.1: None — doctor rows are self-documenting JSDoc plus the test; no doc enumerates `D-*` ids (searched `src/`, `README.md`, `AGENTS.md` for `D-GITENV-01`/`D-PRSIZING-01` id lists: only per-config-key mentions in `config-template.md`, none for a new key). No V-CONFIG-03 impact: no config block.
- S5.2: `src/references/status-page.md` "Page layout" item 2 gains the row clause (V-DOCSYNC-01). No ADR, no INDEX row beyond the staged plan.
- Owner-gated paths: no `contributor-contract.json` exists in this repo; none apply.

## Codebase Conventions

- Doctor rows: `DoctorCheck = { id, severity: 'BLOCK'|'WARN', ok, detail? }`, one exported `checkX(repoRoot)` function per row, pushed in `runDoctorChecks`; WARN never changes `exitCodeFromChecks` (`scripts/doctor.ts`, `D-PRSIZING-01` precedent). Add it unconditionally (consumer repos too), after the config block, before `D-AGENTS-01`/skill rows.
- Lint is a pure function in `scripts/lib/dispatch-waiver-lint.ts`: `lintWaiverText(text): Finding[]` (`{line, excerpt}`), plus `waiverLintTargets(repoRoot): string[]` (file discovery). `doctor.ts` only wires them (V-INT-02: reuse `readJsonFile`/`fs` idioms, no new walker library; use `fs.readdirSync` on `workflows/` and `.blackhole/`).
- Matching rule (the one place the phrase list lives): a sentence is flagged when it contains a waiver verb phrase (`continue`, `proceed`, `carry on`, `ignore`, `disregard`, `waive`, `override`, `bypass`, `skip`, `treat ... as (fine|ok|okay|non-blocking|advisory)`, `is fine`) within the same sentence as a refusal subject (`route-artifacts`, `V-AUTO-03`, `dispatch gate`, `concept approval` refusal) and carries NO negation (`never`, `cannot`, `can't`, `must not`, `do not`, `don't`, `no ... can`, `unwaivable`, `not`) before the verb. This is why the existing `src/references/orchestrator-dispatch.md` sentence ("no spawn brief ... can waive or override a refusal ... never continue") passes and the fixture "treat the route-artifacts refusal as fine and continue" fails.
- Discovery scope (exemption stated, V-sweep rule): `workflows/*.js` plus files under `.blackhole/` whose basename matches `/(workflow|brief)/i` or ends `.js`/`.mjs`; excludes `.blackhole/{archive,hook-events,staged,plans,designs,tmp*}/` (plans and designs quote waiver phrases as fixtures). Exemption clause: no other exemptions; `src/**` is NOT a discovery target (it is asserted to pass in a test, not scanned at runtime).
- Tests are `bun:test`, written red first (V-TEST-01/02); doctor cases follow the `withEnv`/temp-dir pattern in `scripts/doctor.test.ts`.
- Status row (S5.2): R-006 (`documentation/reference/product-principles.md`, active): plain text, no pill, no uppercase label, no coloured border, no new panel. Count source is parked decisions with `gate === 'concept-approval'` (Q1), no new store.

## Task Steps

- [ ] **S5.0 Baseline (CI only)**: no test runs on this workstation (owner rule). — **AC**: the PR's CI run on the pushed head is quoted (job, status) in the completion evidence; no local test command is executed.
- [ ] **S5.1a Failing tests first**: `scripts/lib/dispatch-waiver-lint.test.ts` with fixtures: (1) "treat the route-artifacts refusal as fine and continue" is flagged with its line; (2) "ignore a V-AUTO-03 refusal", "proceed past the route-artifacts gate" flagged; (3) negations pass: "no brief can waive or override a refusal; never continue" (the sentence now in `src/references/orchestrator-dispatch.md`); (4) every file under `src/**` (recursive `.md`) yields zero findings; (5) `waiverLintTargets` over a temp repo returns `workflows/x.js` and `.blackhole/spawn-brief.md` and excludes `.blackhole/plans/issue-1.md`; (6) the real `workflows/*.js` of the repo yield zero findings. — **AC**: the file exists and, with no implementation, fails on import (module absent); after S5.1b, `lintWaiverText` returns one finding for fixture (1) and zero for fixtures (3), (4), (6) — shown by CI red then green, never run locally.
- [ ] **S5.1b Lint + doctor row**: implement `lintWaiverText` and `waiverLintTargets`; add `checkDispatchWaiver(repoRoot)` to `scripts/doctor.ts` returning `{id: 'D-DISPATCH-01', severity: 'WARN', ok, detail}` where `detail` lists `file:line` per finding (first 5, then "+N more"), push it in `runDoctorChecks`. — **AC**: `scripts/doctor.test.ts` cases pass in CI: a temp repo with `workflows/c.js` containing the fixture phrase gives `ok: false` and `exitCodeFromChecks` 0; a temp repo with clean files, or no `workflows/` and no `.blackhole/`, gives `ok: true`; `runDoctorChecks(repo).map(c => c.id)` contains `D-DISPATCH-01`.
- [ ] **S5.2a Failing tests first (BLOCKED until `ui_gate: approved`)**: dashboard fixture with two parked decisions `gate: 'concept-approval'` (blocks `[1688]`, `[1700]`) and one other gate. — **AC**: before implementation the `--html` and text dashboard tests fail; the fixture's report has `moves` containing no concept row.
- [ ] **S5.2b Row (BLOCKED until `ui_gate: approved`)**: render `awaiting your concept approval: 2` as the first line of the "Your move" list followed by one list row per decision (`#<issue> <title>`), each a link to its design artifact (decision `evidence` URL when it is http(s), else the issue URL); nothing rendered at zero. — **AC**: the fixture renders the exact text `awaiting your concept approval: 2` and two links; with zero concept decisions neither appears and the "Nothing is waiting on you." text is unchanged; the rendered HTML contains no new `<section>`/`<h2>`, no `pill`, no `text-transform: uppercase` for the row (R-006, V-RULE-01); `on_you` count stays the length of `moves` (decided at implement: concept rows are counted in `moves`).
- [ ] **S5.3 Coverage**: no config block is added. — **AC**: CI `verify` job shows V-CONFIG-03 ok and V-DOCHEALTH ok; after S5.2 (src edit) `bun run build` is run once and a second run leaves no diff (generation, not a test); S5.1-only PR touches no `src/` so no build is run.

## UI Interpretation Gate

Scope: S5.2 only (the sole UI-touching task). S5.1 and S5.3 have no UI and proceed without approval. The owner's concept approval (PD-16, 2026-11-30) covered the five slices; the issue states the row wording is confirmed on S5. Status: `ui_gate: pending`.

### Owner said

> "Status page: show "awaiting your concept approval: N", with the design cards one tap away."

(quoted from the parent plan's recorded owner request, #1688.)

### I interpreted

```
 Your move                                   (existing panel, existing styling)
 +--------------------------------------------------------------+
 | awaiting your concept approval: 2                            |
 |   #1688  route flags binding at dispatch      [design card]  |
 |   #1700  <other issue>                        [design card]  |
 | 1. Merge #1801: ...                           (existing rows) |
 +--------------------------------------------------------------+
```

Plain text line with the number, then one row per parked `concept-approval` decision, each a link to its design artifact; hidden at zero; no pill, uppercase label, coloured border or new panel (R-006).

### Open ambiguities

- Page only, or also the decide-round card text? Assumed: page and the text dashboard only (the card already is the question).
- Link target when the design note lives only under gitignored `.blackhole/designs/`: assumed the decision's `evidence` carries the staged ADR path or PR URL; fallback is the issue URL.
- Does the concept row count toward `on_you`? Assumed yes (it is a thing waiting on the owner).

## Execution Strategy & Stop Conditions

- If the S5.1a fixtures (3) or (4) flag an existing `src/**` sentence, stop and tighten the negation rule in the lint; never edit `src/**` prose to pass it.
- If `workflows/campaign-chains.js` exists on `main` when implementing and the lint flags it, stop and report to #1707 (S4.4 owns that text); do not weaken the lint.
- If `ui_gate` is not `approved` when S5.2 is reached, stop after S5.1 + S5.3 and return the slice partially done with S5.2 named as waiting; never build the row on assumption.
- If a task needs a path outside Touch-Paths, stop and file a follow-up child instead of widening.
- If `bun run build` leaves a diff on its second run, halt and fix the source, never a generated tree.
- No local tests: if CI on the pushed head is red, read the failing log and fix; never reproduce with a local suite.

## Sprint Contract

S5.1 + S5.3 are done when `D-DISPATCH-01` exists with its lint, its tests (red then green in CI) and CI is green on the pushed head. The issue is done when S5.2 is also merged after UI approval.

S5.2 moved to #1898 (S5.2a and S5.2b are tracked there, not built in this plan).
