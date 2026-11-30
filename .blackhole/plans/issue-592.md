---
issue: #592
plan_base_commit: c26fa70
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #592

## Objective

Add `F-STALECITE-01`, a new read-only, report-only, advisory F-code to `campaign-audit`
mode (`src/SKILL.md` § Campaign audit mode) that detects prose in `src/**/*.md` citing an
issue number as still-open (via an open-framing marker word near the `#NNN` reference) after
that issue has actually closed on the forge. This is the detector only — the three sites
that motivated this issue were already fixed independently in PR #594 (`Closes #583`,
commit `a90ac60`). No code logic changes — this is an instruction-prose addition consumed by
whichever agent executes `campaign-audit` mode.

**Companion plan**: issue #585 (`.blackhole/plans/issue-585.md`) adds a sibling F-code to
the *same* table in the *same* file, for the same structural reason (needs live forge
state, can't live in offline `verify`). The "Placement decision" and "Touch-Path overlap &
sequencing" sections below are shared verbatim with that plan by design — see #585's plan
for the full reasoning; this plan restates it because both are self-contained artifacts.

## Placement decision

`campaign-audit` mode (not a new `kaizen` hunt kind, not a `scripts/checks/*.check.ts`
module) — identical reasoning to #585's plan, restated here:

- The issue body itself names this as one of exactly two acceptable homes ("the
  `campaign-audit` SKILL mode, as a new `F-` code alongside `F-PARITY-01` (#585) — both need
  forge state, so they share a home and probably a fetch; or a new `kaizen` hunt kind").
  Between those two, `campaign-audit` wins: it is Quick-track-proportionate (a table-row
  addition) versus a new hunt kind's Standard-track-shaped effort (vocabulary registration
  in `HUNT_KINDS`/`config-template.md`/`hunter.md`, plus an ~100+ line kind-reference file
  per the `parity.md`/`docs.md` precedent).
- A new `scripts/checks/*.check.ts` module is explicitly the wrong home: `scripts/verify.ts`
  glob-discovers every file matching that pattern and runs it inside the offline `bun run
  verify` gate (confirmed by reading `scripts/verify.ts`'s `discoverCheckModules`) — a
  forge-calling check there would violate the issue's explicit "must NOT be a
  `scripts/checks/*.check.ts` module in the `verify` set" constraint.
- Co-locating with `F-PARITY-01` (#585) lets both share the campaign-scoped-issue-state
  concept and, when both run in the same audit pass, the same `gh` fetch — see the row text
  below for the reuse note. This is `V-INT-02`/`V-DRY-01` compliance: two F-codes, one forge
  call, not two independent forge-calling mechanisms.
- No test infrastructure exists for any `campaign-audit` F-code today. `F-STALECITE-01`
  follows the same convention (`V-INT-01`): the "regression fixtures" the issue's AC
  requires are worked examples embedded in the F-code's prose (see Task 2 below), the same
  documentation-level convention `hunt/docs.md`'s and `hunt/parity.md`'s "Worked example"
  calibration-table columns already use — not a new automated-test harness invented for one
  advisory F-code.

## Touch-Paths
- `src/SKILL.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
  (`.claude/skills/blackhole/SKILL.md`, `.cursor/skills/blackhole/SKILL.md`,
  `skills/blackhole/SKILL.md`, `codex-skills/blackhole/SKILL.md`,
  `.agents/build/skills/blackhole/SKILL.md`, `plugins/*/skills/blackhole/SKILL.md`)

**Overlap with issue #585**: both issues add a new row to the same table (`src/SKILL.md` §
Campaign audit mode, the F-code table). This is a real, declared overlap in the same file —
see "Touch-Path overlap & sequencing" below.

## API/Schema Baseline

None. No code interfaces, `queue.json`/`findings-ledger.json` schema fields, or public API
surface change. This issue adds instruction prose (one F-code table row plus its worked
examples) to `src/SKILL.md`, consumed by the agent executing `campaign-audit` mode at
report-generation time. No `scripts/checks/*.check.ts` module is added, so
`scripts/verify.ts`'s auto-discovered check set (`EXPECTED_CHECK_COUNT`, currently 61 in
`scripts/lib/build/facts.ts`) is unaffected — verified in Task 4 below.

## Documentation Impact

None — this changes `src/SKILL.md` (a build source that compiles to skill/agent
distribution trees, not `documentation/`). No `ARCHITECTURE.md`, `DESIGN.md`, or
`documentation/decisions/INDEX.md` impact; no new file under `documentation/`.

## Touch-Path overlap & sequencing

Identical situation and identical decision to issue #585's plan (restated for
self-containedness): both issues edit the same F-code table in `src/SKILL.md`.
`blackhole-protocol.md` § Orchestrator discipline defaults to one PR per issue, and
`recovery-protocol.md` § 4 treats a file matching multiple issues as an escalation case
resolved by splitting per-issue, not by routinely combining scope. `queue.json`'s `pr`
field is singular per issue, so there is no schema support for one PR closing both.

**Decision: two separate PRs, serialized, not combined.** #585 carries `priority:P1`;
#592 carries `priority:P2` — #585 implements and merges first per the existing priority
ordering, and #592's worktree/branch is created from (or rebased onto) `main` after #585
merges, so its row insertion lands cleanly after `F-PARITY-01` with no conflict. No hard
`depends_on` edge is added between the two queue entries — priority ordering already
achieves the same sequencing, and adding a dependency edge would be redundant.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` before touching any file to confirm
  a clean baseline. — **AC**: exits 0; note the printed check count (expected 61, or 62 if
  #585 already merged and is confirmed to have added zero `scripts/checks/*.check.ts` files —
  either way the count must be unchanged before vs. after this issue's own change) for
  comparison in the post-change verification task below.
- [ ] **Extract fixture text from history**: Read the pre-fix content of the three sites
  from `git show a90ac60^:src/references/blackhole-state.md` (around the `## Ledger
  obligations` neighborhood, the two bullets preceding it) and
  `git show a90ac60^:src/agents/implementer.md` (the sentence ending "...has stable data to
  diff against"). These are the exact positive-fixture strings for Task 2 below — do not
  paraphrase them.
- [ ] **Add F-STALECITE-01 row**: Insert the following row into the F-code table in
  `src/SKILL.md` § Campaign audit mode, immediately after the `F-PARITY-01` row added by
  #585 (or, if #592 implements first, between `F-HUNT-01` and `F-STOP-01`, with #585
  instructed to insert after this row instead — whichever issue lands second adjusts its
  insertion point to keep the two rows adjacent):

  ```
  | F-STALECITE-01 | Stale-issue-citation scan (read-only, report only, advisory): grep `src/**/*.md` for lines carrying both an `#NNN` reference and an open-framing marker on the same line — `future`, `not implemented`, `tracked issue`, `residual gap`, `deferred to` (case-insensitive) — then resolve each candidate `#NNN`'s forge state (`gh issue view N --json state`; reuse `F-PARITY-01`'s fetch when both codes run in the same audit pass rather than a second `gh` call) and report every candidate whose issue is CLOSED. A bare `#NNN` with no marker on the same line never fires — e.g. a `(ADR-NNN, #NNN)`-style attribution, or `doc-governance.md`'s own still-open `#464` citation ("tracked separately (issue #464)" — contains the `tracked` marker but #464 is open, so it correctly does not fire). Worked positive fixtures (pre-#583-fix text, `git show a90ac60^`): `blackhole-state.md`'s "not implemented by this section... (D4, tracked issue #468)" and "issue #474 follow-up" residual-gap bullet, and `implementer.md`'s "a future reviewer audit (#468)" — all three closed by #468/#557 and correctly fire against the pre-fix text. |
  ```

  — **AC**: `grep -c "F-STALECITE-01" src/SKILL.md` returns exactly `1`, the row sits
  inside the `## Campaign audit mode` table immediately adjacent to `F-PARITY-01`, and the
  row text contains all five marker words plus both the positive-fixture citation (`#468`)
  and the negative-fixture citation (`#464`).
- [ ] **Rebuild distribution trees**: Run `bun run build`. — **AC**: `grep -rl
  "F-STALECITE-01" .claude/skills/blackhole/SKILL.md .cursor/skills/blackhole/SKILL.md
  skills/blackhole/SKILL.md codex-skills/blackhole/SKILL.md
  .agents/build/skills/blackhole/SKILL.md plugins/*/skills/blackhole/SKILL.md` matches
  every listed path.
- [ ] **Verify Integrity**: Run `bun run verify`. — **AC**: exits 0; printed check count is
  unchanged from the baseline task — confirms no `scripts/checks/*.check.ts` module was
  accidentally created and no offline check was added, satisfying the issue's explicit
  "must NOT be a `scripts/checks/*.check.ts` module in the verify set" constraint.
- [ ] **PR body**: Include `Closes #592`, and explicitly record the placement decision
  (`campaign-audit` F-code, not a new `kaizen` hunt kind, not a `scripts/checks/*.check.ts`
  module) — this is a literal acceptance criterion in the issue body ("Its placement
  decision is recorded in the PR body"), with a one-line cross-reference to #585's identical
  decision.

## Sprint Contract

Every task above carries its own machine-verifiable AC; there is no task whose completion
relies on the unscoped "tests and linters pass" fallback. Definition of done: the
`F-STALECITE-01` row (with its embedded worked fixtures) exists verbatim in `src/SKILL.md`
and all six generated dist trees, `bun run verify` passes with an unchanged check count, and
the PR links `Closes #592` and states the placement decision.
