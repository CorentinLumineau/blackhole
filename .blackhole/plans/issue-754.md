---
issue: #754
plan_base_commit: 50a85faf
track: standard
task_type: bugfix
ui_gate: null
---

# Plan - Issue #754

## Objective

**Root cause (V-FIX-01), leg 1 — `issue_ref` stored as a string (188/344 rows live, growing)**:
`scripts/review-aggregate.ts` declares `Finding.issue_ref?: string` and its CLI parses
`--issue-ref <N>` into a raw string that is never coerced (`out.issueRef = argv[++i]`, no
`Number(...)`). `stampIssueRef(findings, issueRef: string)` then stamps that raw string onto
every finding lacking its own `issue_ref`. `review-aggregate.ts`'s JSON output is what the
orchestrator copies (largely verbatim) into `findings-ledger.json` on every review append — this
is the aggregator that mediates the ledger's single highest-volume write path, and its own type
declaration is wrong at the exact hop where a numeric issue number first enters the pipeline. The
drift is not recent or occasional: `F-00001`'s `issue_ref` is already the string `"91"`, and the
live ledger — measured this turn at 344 rows (up from 286 at issue filing) — still gained 26 more
string-`issue_ref` rows in the last 58 appends. This is a deterministic, reproducible code defect,
not an ambient inconsistency; `promote-review-artifact.ts`'s `LedgerFinding.issue_ref: number`
was correct all along; `review-aggregate.ts`'s `Finding.issue_ref?: string` was the one wrong
declaration this whole time, propagated end-to-end.

**Root cause (V-FIX-01), leg 2 — `pr` key vs `pr_ref`, and `pr_ref` itself sometimes a string**:
`review-aggregate.ts`'s CLI already accepts `--pr-ref <P>` (`parseArgs` parses it into
`out.prRef`), and `review-core.md` § Aggregate invocation already documents the orchestrator
passing it on every call. But `prRef` is never destructured from `parseArgs`'s return in the
`if (import.meta.main)` block and never threaded into `aggregateReview()` or its output — the
flag is silently dropped. `Finding` carries no `pr_ref`/`pr` field at all in the aggregator's
output. This means the ledger's PR reference has **never** been part of the deterministic write
path — it is 100% orchestrator freehand construction at append time, guided only by
`findings-ledger.md` § Write protocol step 4's prose pseudocode ("orchestrator builds JSON patch,
writes via jq"), with no schema enforcement and no CLI coercion. That freehand path has produced
three distinct shapes live in the ledger today: `pr` instead of `pr_ref` (95 rows at filing), a
correctly-named `pr_ref` holding a **string** (e.g. `F-00335`: `"pr_ref": "768"` — discovered
during this planning pass, not named in the original issue body but the same class of defect),
and the correct `pr_ref: number | null`. `hook-event-triage.ts`'s independent ledger-append path
(V-HOOK-01/02/03 rows) is **not** implicated — it declares and uses `issue_ref: number | null` /
`pr_ref: number | null` correctly throughout (confirmed live: `F-00300`, `F-00318` both carry
`issue_ref: null` as a real `null`, never a string).

**Consequence, proven live**: `selectReviewFindings()` (`scripts/lib/promote-review-artifact.ts:71-72`)
filters with `f.issue_ref === issueNumber && (f.phase === 'review' || f.pr_ref === prNumber)` —
strict equality against numbers. A row with `issue_ref: "760"` and `pr_ref: "773"` (or `pr: 773`)
matches neither clause. This turn, `documentation/reviews/review-discovery-carry-staged-artifacts-resolves-staged-path-and-target-path-against-on.md`
merged onto `main` at `50a85faf` (issue #760 / PR #773) showing `0 BLOCK, 0 WARN` with no
`### Deferred` section, while four real `V-DOC-06` `WARN` findings for that issue/PR
(`F-00341`–`F-00344`, all `status: "deferred"`, `issue_ref: "760"`, `pr_ref: "773"`) sit in the
ledger unmatched. Precisely stated: the artifact's **verdict** (`LGTM`, 0 BLOCK/0 WARN) is not
factually wrong — all four rows are `status: deferred`, and per #737's rule a deferred finding
never counts toward the verdict — but its **disclosure** is false: it asserts
`_No BLOCK/WARN findings at merge-readiness._` with zero mention of four real, ledgered,
deferred-not-resolved findings that exist for that exact issue/PR. That is the falsification: not
a wrong number, a silently dropped section.

**Fix — writer, data, and regression gate, not any one alone (see Design Decisions)**:
1. Make `review-aggregate.ts` the strict, canonical writer of both fields: `issue_ref` becomes
   `number` end-to-end (type, CLI coercion, `stampIssueRef`, tests); a new `stampPrRef` mirrors it
   and is driven by the CLI's `--pr-ref` value (already documented, previously dropped) so the
   aggregator's JSON output already carries correctly-typed, correctly-named `pr_ref` on every
   finding before the orchestrator ever touches it.
2. One-shot migration (`scripts/migrate-ledger-schema.ts`) normalizes every existing row in the
   live `.blackhole/findings-ledger.json` through the archive-snapshot + `.tmp` +
   `state-write-guard.ts` + atomic-`mv` protocol (`blackhole-state.md` § Write protocol) — row
   count unchanged (344 → 344), no `--allow-shrink`.
3. New `bun run verify` check (`scripts/checks/ledger-schema.check.ts`, `V-LEDGER-01`, BLOCK)
   rejects any ledger row whose `issue_ref` is not `number | null`, whose `pr_ref` is not
   `number | null`, or that still carries a legacy `pr` key — so a future freehand append
   (kaizen/hunt findings, hand-authored jq, or any path this fix doesn't touch) cannot silently
   regress to the same drift undetected.
4. Repair the merged #773 artifact (regenerated from the migrated live ledger through the
   now-strict `renderReviewMarkdown`) in this same PR — see Design Decision 4.

No consumer-side coercion anywhere (`selectReviewFindings` stays strict `===`) — this is the
issue's own explicit ruling and this plan concurs: leniency in one consumer hides the defect for
every other reader, present and future, and removes the one signal (a false-clean artifact) that
made the drift visible at all.

## Design Decisions

**1. Coerce at read, normalize at write, migrate existing rows, or a combination?** —
**Normalize at write (fix `review-aggregate.ts`) + migrate existing rows + add a regression
check. No read-time coercion in any consumer.** `review-aggregate.ts` is not "a" writer among
many equally-weighted writers — it is the single highest-volume, deterministic channel (every
`reviewer` → ledger append for every reviewed PR since `F-00001`) and its type declaration is
where the numeric issue number is first minted into a string. Fixing it closes the dominant
channel at its source. The migration is necessary regardless — 344 already-drifted rows exist and
no amount of forward-fixing repairs them retroactively; `selectReviewFindings` must stay strict
for this to mean anything (a lenient consumer would make the fixed writer redundant and the drift
permanently invisible again). The check is necessary because `review-aggregate.ts` is **not** the
only append path — kaizen/hunt findings and `V-HOOK-*` ingestion (already correctly typed, see
Objective) both append independently, and nothing stops a future freehand jq append (an orchestrator
turn hand-constructing a ledger patch outside any script) from reintroducing the same class of
defect. A check that only ever inspects fixtures in CI (see Design Decision 5) plus a live-ledger
read when run in the main clone is the same defense-in-depth shape `jq-empty-guard.check.ts`
already established for a different write-protocol defect class (issue #558) — not a new pattern.

**2. Does `state-write-guard.ts` gain a schema-shape assertion?** — **No.** `state-write-guard.ts`
is deliberately entity-agnostic — the same guard protects `queue.json` (`entityKey: 'issues'`)
and `findings-ledger.json` (`entityKey: 'findings'`) with count-only logic, no knowledge of either
entity's row shape. Teaching it `LedgerFinding`'s field types would mean branching on `entityKey`
inside a utility whose entire value is being small, generic, and safe for both callers — a
Single-Responsibility violation for marginal gain, since the real write-time fix is one hop
earlier: `review-aggregate.ts` itself is where `issue_ref`/`pr_ref` values are first minted, and
fixing the value at the mint point is stronger than validating it again one step later at
install time. The natural home for row-shape enforcement is a domain check module — the same
`scripts/checks/*.check.ts` + `bun run verify` pattern already used uniformly for
`route-shape.check.ts`, `queue-coherence.check.ts`, `jq-empty-guard.check.ts`, and
`schema.check.ts` — not new logic folded into shared low-level infra. `scripts/checks/ledger-schema.check.ts`
(Task 3) is that home.

**3. Migration script shape: one-shot tool or recurring check?** — **One-shot tool, run once
against the live ledger, kept in `scripts/` as an idempotent utility (not wired into `bun run
verify`, not run on any cadence).** Idempotency (re-running it on an already-clean ledger is a
no-op) is a defensive property, not a signal that it belongs in the recurring gate — the
recurring gate is `ledger-schema.check.ts` (Task 3), a strictly cheaper read-only assertion. A
migration and a check are different shapes doing different jobs: the migration *transforms*
existing data once; the check *rejects* new drift forever. Conflating them (e.g., making
`bun run verify` auto-fix drift) would mean `bun run verify` — a read-only gate everywhere else in
this codebase — silently mutates campaign state, which is its own footgun class.

**4. Does the #773 artifact repair ride in this PR or ship separately?** — **Same PR.** The
repair is mechanical *only after* the live ledger is migrated and the generator is fixed — a
repair generated before either lands would either still miss the four rows (unmigrated ledger) or
require re-running by hand a second time once the fix lands (wasted motion, and a second
intermediate falsified-then-refixed state on `main`). Splitting would not reduce the time the
falsified record is live on `main` — it would extend it, since the smaller "repair-only" PR still
depends on the same migration this PR performs and gains nothing by going first. The steelman for
splitting — a falsified record has urgency independent of the code fix, so a tiny fast-moving PR
should not wait on a larger one — does not apply here: this PR's non-repair scope (Tasks 1–3) is
itself small (one script's type signature, one new check module, one migration script), so there
is no "larger, slower" fix to wait on. Repairing the artifact is Task 5, sequenced last, depending
on Tasks 2–4.

**5. Where does `ledger-schema.check.ts` actually get exercised?** — `.blackhole/` is
gitignored and main-clone-only (`blackhole-protocol.md` § Campaign state vs. agent handoff
dirs); a PR's own `bun run verify` run — in a worktree or CI — will not find
`.blackhole/findings-ledger.json` and the live-ledger leg of the check is a no-op
(`{ ok: true }`), matching the established file-absent-SKIP discipline
(`queue-coherence.check.ts`, `doc-health.check.ts`, `parity-matrix.check.ts`). Its real,
CI-enforced value is the fixture-driven unit tests (Task 3's AC — a fixture ledger with one
string-`issue_ref` row and one `pr`-keyed row must fail with both rows named), which run
identically in every context; the live-ledger read is additionally runnable on demand by the
orchestrator in the main clone as an ad hoc audit. `V-LEDGER-01` is set to `BLOCK` (not `WARN`
like `V-QUEUE-01..03`) precisely because this PR's own migration (Task 2) clears the live ledger
to zero drifted rows — unlike `queue-coherence.check.ts`'s permanent accumulated-drift problem,
there is no unfixable historical debt left for a `BLOCK` verdict to wedge the campaign against.

**6. Not attempted: centralizing every ledger-append path through one mandatory script.** Kaizen/
hunt findings and orchestrator hand-appends for `plan`/`handle`-phase findings are separate,
freehand paths this issue does not rewrite — doing so would mean redesigning the orchestrator's
turn-by-turn append behavior across every phase, well beyond one schema-drift bugfix (`V-SCOPE-01`/
`V-PARETO-01`). Task 1 closes the dominant channel; Task 3's check is the backstop for every
other channel, including freehand jq, without requiring them to change.

## Touch-Paths

- `scripts/review-aggregate.ts` — `Finding.issue_ref` type, new `Finding.pr_ref` field,
  `stampIssueRef` signature, new `stampPrRef`, `aggregateReview()` input/body, CLI arg coercion in
  `if (import.meta.main)`.
- `scripts/review-aggregate.test.ts` — every quoted-string `issue_ref` literal (`'46'`, `'47'`,
  …) becomes a bare number; new tests for CLI coercion failure and `stampPrRef`/`--pr-ref` wiring.
- `scripts/migrate-ledger-schema.ts` — new. One-shot ledger normalization tool.
- `scripts/migrate-ledger-schema.test.ts` — new. Fixture-driven, temp-dir isolated (never touches
  the live `.blackhole/findings-ledger.json`).
- `scripts/checks/ledger-schema.check.ts` — new. `V-LEDGER-01`.
- `scripts/verify.ledger-schema.test.ts` — new. Fixture-driven per Design Decision 5.
- `src/references/findings-ledger.md` — § Write protocol step 4: state that `issue_ref`/`pr_ref`
  are copied verbatim from `review-aggregate.ts`'s stamped output, never re-typed or re-derived by
  hand.
- `src/references/review-core.md` — § Aggregate invocation: one clause noting `--pr-ref`, when
  passed, is now stamped onto every finding lacking its own `pr_ref` (previously accepted and
  silently dropped).
- `src/references/worker-schemas.md` — § Review aggregate: one clause noting each `findings[]`
  entry additionally carries `issue_ref: number` and `pr_ref: number | null` stamped by the
  script (never present on the raw `reviewer` input's Finding shape).
- `src/references/blackhole-vcodes.md` — new `V-LEDGER-01` row.
- Generated distribution trees (`.claude/rules/blackhole-vcodes.md`, `.claude/rules/blackhole-state.md`
  equivalents are unaffected since `blackhole-state.md` itself is untouched; `.claude/agents/*`,
  `codex-*`, `plugins/*`, `.agents/build/*` copies of the four `src/` files above) — produced by
  `bun run build` (`scripts/build.ts`); never hand-edited (matches `.blackhole/plans/issue-761.md`'s
  established convention for this exact class of touch-path).
- **Live, gitignored, main-clone-only** (not part of the git diff, but a required operational
  effect of this PR): `.blackhole/findings-ledger.json` (migrated by Task 2's script, run once
  against the live file) and `documentation/reviews/review-discovery-carry-staged-artifacts-resolves-staged-path-and-target-path-against-on.md`
  (regenerated content, tracked and committed — Task 5).
- `documentation/INDEX.md` — no row change needed (the review artifact's row already exists and
  its target path/summary are unchanged by this repair — only the artifact's body content
  changes).

Not touched: `scripts/lib/promote-review-artifact.ts` (`selectReviewFindings` stays strict, per
Design Decision 1 and the issue's own explicit ruling), `scripts/lib/hook-event-triage.ts`
(already correctly typed, confirmed live), `scripts/lib/build/facts.ts` (no registry/count to
bump — `verify.ts` glob-discovers `scripts/checks/*.check.ts`; `EXPECTED_CHECK_COUNT` was already
retired), `scripts/lib/state-write-guard.ts` (Design Decision 2), `src/references/blackhole-state.md`
(its § Write protocol is entity-agnostic and unchanged; the ledger-specific rule belongs solely in
`findings-ledger.md`).

## Documentation Impact

`docs_governance.enabled: true` (live `.blackhole/config.json`). The four `src/references/*.md`
edits above are all updates to existing docs (no new file under `documentation/` or `src/references/`),
so `doc-governance.md` § Search-Before-Write does not apply — nothing to search for, the target
docs are already identified by name. `documentation/reviews/review-discovery-carry-staged-artifacts-resolves-staged-path-and-target-path-against-on.md`
(Task 5) is a content correction of the same review record, not a different-approach replacement,
so `doc-governance.md` § Supersede-on-Overwrite does not apply either — `status: current` and
`created` stay as-is; only `last_updated` moves to the repair date, matching normal doc-edit
frontmatter discipline, not a supersession.

## Codebase Conventions

- **Check module shape**: pure logic function (`findLedgerSchemaDrift` — takes an already-parsed
  findings array, returns a violation-description string array) separated from a thin I/O wrapper
  (`checkLedgerSchema` — file-absent-SKIP, then calls the pure function), mirroring
  `queue-coherence.check.ts`'s `findStaleBlockedIssues`/`checkQueueCoherence` split and
  `route-shape.check.ts`'s `findRouteShapeDrift`/`checkRouteShape` split. `runChecks(): CheckResult[]`
  is the module's sole export contract consumed by `verify.ts`'s glob-discovery (`scripts/verify.ts`
  header comment) — no registration elsewhere.
- **Check test naming and fixtures**: `scripts/verify.<domain>.test.ts` (not `scripts/checks/*.test.ts`)
  for a check module's tests, per every existing `scripts/verify.*.test.ts` file; inline snippet/fixture
  data in the test file itself when the shape under test is small (`route-shape.check.ts`'s own test
  file does this rather than reaching for a `fixtures/` directory — cite its own comment: "the repo's
  fixture convention lives at the repo-root `fixtures/` path... inlines snippet strings rather than
  reaching for a fixtures directory").
- **Standalone-script test naming**: `scripts/<script-name>.test.ts` (not `verify.*`) for a script
  that is not a `bun run verify` check — matches `scripts/carry-staged-artifacts.test.ts`,
  `scripts/review-aggregate.test.ts`, `scripts/decision-log-append.test.ts`.
- **Live-state read/write protocol**: any script touching `.blackhole/findings-ledger.json` for
  real (not a fixture) follows `blackhole-state.md` § Write protocol exactly — archive snapshot to
  `archive/findings-ledger-<timestamp>.json` before mutating, write to `.tmp`, validate via
  `validateStateWrite` (imported directly from `scripts/lib/state-write-guard.ts` — call the
  function, do not shell out to its own CLI from another TypeScript script, `V-INT-02`), atomic
  `mv` only after a passing validation.
- **Shared JSON I/O helpers**: use `readJsonFile`/`makeTempDir` from `scripts/lib/fs.ts` in the
  migration script and its test — do not hand-roll a try/catch JSON read or a temp-dir creator
  (`V-INT-02`, `fs.ts`'s own header comment: "the one shared tree-walker + fixture kit... instead
  of each defining its own").
- **`bun run verify` has no check registry to update**: `scripts/verify.ts`'s own header comment
  states it glob-discovers `scripts/checks/*.check.ts` (sorted) — adding `ledger-schema.check.ts`
  requires no companion edit anywhere else. `EXPECTED_CHECK_COUNT` (a prior registry mechanism)
  was already retired (`refactor(facts): retire EXPECTED_CHECK_COUNT derived counter...`, this
  branch's own recent history) — do not reintroduce anything resembling it.
- **V-code table row format**: match `blackhole-vcodes.md`'s existing row shape exactly — one
  table row, `Code | Rule | Severity | Primary enforcement site`, rule text stating the mechanical
  condition (not a restatement of this plan's prose), enforcement site pointing at
  `scripts/checks/ledger-schema.check.ts`.

## Database/API Schema Changes

Not a database/API change. This is the internal `Finding`/`LedgerFinding` JSON shape used between
`review-aggregate.ts`, the ledger, and `promote-review-artifact.ts` — already declared as
`number`/`number | null` at the `LedgerFinding` (consumer) end; this plan brings the
`review-aggregate.ts` (producer) end into agreement with that existing declaration, it does not
invent a new shape. `worker-schemas.md`'s public contract for the `reviewer` agent's own raw
output is unchanged — only the aggregator's *stamped* output gains the documented clause noted in
Touch-Paths.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/review-aggregate.test.ts` at
  `plan_base_commit` to confirm the existing suite passes before any edit.
  — **AC**: command output quoted showing every existing test passing, 0 failing.

- [ ] **Task 1 — Write failing tests for the `review-aggregate.ts` writer fix (V-TEST-01/02)**:
  In `scripts/review-aggregate.test.ts`:
  1. Convert every existing quoted-string `issue_ref` literal (e.g. `issue_ref: '46'`) to a bare
     number (`issue_ref: 46`) — these will fail to typecheck/compile once `Finding.issue_ref`
     becomes `number`, which is itself the first failing signal.
  2. Add: `aggregateReview` called with `issueRef: 46` (a number) on a finding with no own
     `issue_ref` stamps `issue_ref: 46` (number, not string) onto the output.
  3. Add: `aggregateReview` called with `prRef: 99` stamps `pr_ref: 99` (number) onto every
     finding lacking its own `pr_ref` — the regression test for the exact silent-drop bug (today,
     `prRef` is accepted by `parseArgs` but never reaches `aggregateReview`'s output at all).
  4. Add: `aggregateReview` called with `prRef: undefined` (flag absent) stamps `pr_ref: null`
     (never `undefined`, matching `LedgerFinding.pr_ref: number | null`'s declared shape).
  5. Add: a finding that already carries its own `pr_ref` is left unchanged by `stampPrRef` (same
     "own value wins" behavior `stampIssueRef` already has, tested symmetrically).
  6. Add (CLI-level, invoking `parseArgs`/`main` logic as the existing CLI tests in this file
     already do): `--issue-ref not-a-number` exits non-zero with a stated reason; `--issue-ref 46`
     coerces to the number `46`; `--pr-ref not-a-number` exits non-zero; `--pr-ref` omitted
     resolves to `null`, not `undefined`.
  — **AC**: `bun test scripts/review-aggregate.test.ts` run; new tests 2–6 present and **failing**
  (test 1's literal conversion causes a type error / assertion mismatch against the current
  `string`-typed code) for the documented reasons. Quote the failures.

- [ ] **Task 1 — Implement the writer fix**: In `scripts/review-aggregate.ts`:
  1. `Finding.issue_ref?: string` → `Finding.issue_ref?: number`. Add `Finding.pr_ref?: number | null;`
     immediately after it (mirrors `LedgerFinding`'s field order in
     `scripts/lib/promote-review-artifact.ts`, `V-INT-01`).
  2. `stampIssueRef(findings: Finding[], issueRef: string)` → `issueRef: number`. Add
     `stampPrRef(findings: Finding[], prRef: number | null): Finding[]` immediately below it,
     same shape: `{ ...finding, pr_ref: finding.pr_ref ?? prRef }`.
  3. `aggregateReview(input: { ...; issueRef: string; ... })` → `issueRef: number; prRef?: number | null;`.
     In the body, apply `stampPrRef(stamped, input.prRef ?? null)` immediately after the existing
     `stampIssueRef` call, before `applyVerificationDowngrades`/dedup.
  4. In the `if (import.meta.main)` block: destructure `prRef` from `parseArgs(process.argv)`
     (currently silently dropped — this is the literal fix for the `pr_ref`-never-reaches-output
     bug). Coerce `issueRef` to `Number(issueRef)`; if `!Number.isInteger(...)`, print a stated
     reason to stderr and `process.exit(1)` before calling `aggregateReview`. Coerce `prRef` the
     same way when present (`undefined` stays `undefined` → resolved to `null` inside
     `aggregateReview` per step 3); a present-but-non-numeric `--pr-ref` exits 1 the same way.
  5. Do not change `dedupKey`'s `finding.issue_ref ?? ''` line — template-literal concatenation is
     type-agnostic and needs no edit for a `number` value.
  — **AC**: every test from the previous task now passes; no existing assertion's expected value
  changes except the literal-to-number conversions from Task 1's first step. Quote the full
  `bun test scripts/review-aggregate.test.ts` pass count.

- [ ] **Task 2 — Migration script + test**: Create `scripts/migrate-ledger-schema.ts`:
  1. Pure function `migrateFindings(findings: unknown[]): { migrated: LedgerFinding[]; changed: number }`
     — for each row: `issue_ref` string matching `/^\d+$/` → `Number(...)`; `issue_ref` already
     `number` or `null` → unchanged; anything else (non-numeric string, boolean, object) → throw
     naming the row's `id` and the offending value (fail loud, abort the whole migration rather
     than silently dropping or guessing). Same three-way handling for `pr_ref`. A row carrying a
     legacy `pr` key: if `pr_ref` is also present on that row, throw (ambiguous — two conflicting
     values, needs manual review, never silently pick one); otherwise rename `pr` → `pr_ref`
     (applying the same string-to-number coercion above). `changed` counts rows actually mutated
     (idempotent: re-running against an already-clean ledger yields `changed: 0`).
  2. CLI entrypoint (`if (import.meta.main)`, no flags — operates on the canonical
     `.blackhole/findings-ledger.json` at the repo root): read via `readJsonFile`
     (`scripts/lib/fs.ts`), assert `findings.length` unchanged before/after `migrateFindings`
     (belt-and-suspenders alongside `state-write-guard.ts`'s own non-regression check), archive-snapshot
     the live file to `.blackhole/archive/findings-ledger-<ISO-timestamp>.json`, write the migrated
     JSON to `.blackhole/findings-ledger.json.tmp`, call `validateStateWrite` (imported function,
     per Codebase Conventions) with `entityKey: 'findings'` and **no** `allowShrink`, atomic `mv`
     only on a passing result, print `changed`/total counts to stdout.
  3. Test (`scripts/migrate-ledger-schema.test.ts`, `withTempDir`/`makeTempDir` isolation, never
     touches the live ledger): fixture with a string `issue_ref`, a `pr`-keyed row, a `pr_ref`-as-string
     row, a row already correct (left untouched, `changed` doesn't count it), a row with both `pr`
     and `pr_ref` present (asserts the function throws, names the row `id`), a row with a
     non-numeric `issue_ref` string (asserts throw). Assert row count identical before/after on
     the success path.
  — **AC**: `bun test scripts/migrate-ledger-schema.test.ts` output quoted, all cases passing,
  including both throw cases.

- [ ] **Task 3 — New `bun run verify` check (V-LEDGER-01) + test**: Create
  `scripts/checks/ledger-schema.check.ts`:
  1. Pure function `findLedgerSchemaDrift(findings: unknown[]): string[]` — returns one
     description string per violating row (`<id>: issue_ref is <value> (expected number|null)`,
     `<id>: pr_ref is <value> (expected number|null)`, `<id>: carries legacy "pr" key instead of
     "pr_ref"`) — a row can produce more than one string if it violates more than one rule.
  2. I/O wrapper `checkLedgerSchema(): CheckResult` — file-absent-SKIP (`.blackhole/findings-ledger.json`
     missing → `{ id: 'V-LEDGER-01', ok: true }`, matching `queue-coherence.check.ts`'s SKIP
     discipline, Design Decision 5), else read + `findLedgerSchemaDrift`, `ok: false` with every
     violation joined in `detail` when non-empty.
  3. `export const runChecks = (): CheckResult[] => [checkLedgerSchema()];`
  4. Test `scripts/verify.ledger-schema.test.ts`: the AC's own named fixture — one row with
     `issue_ref: "715"` (string) and one row with a `pr` key instead of `pr_ref` — asserts
     `findLedgerSchemaDrift` reports both rows by `id`, and a clean fixture (all rows already
     `number`/`null`, `pr_ref` named correctly) reports `[]`. Add a live-`.blackhole/`-absent case
     for `checkLedgerSchema` returning `{ ok: true }` with no `detail` (temp-dir cwd with no
     `.blackhole/` present, mirroring `queue-coherence`'s own absent-file test shape).
  — **AC**: `bun test scripts/verify.ledger-schema.test.ts` output quoted, all cases passing,
  including the two AC-named rows both appearing in the failure detail.

- [ ] **Task 4 — Docs**: Apply the four `src/references/*.md` edits and the new `V-LEDGER-01` row
  listed under Touch-Paths, then run `bun run build`.
  — **AC**: `git diff --stat` shows the four `src/` edits plus their generated-copy mirrors
  changed identically (same convention as `.blackhole/plans/issue-761.md`'s Regenerate Distribution
  Copies task); `bun run verify`'s dist-parity check(s) pass.

- [ ] **Task 5 — Migrate the live ledger and repair the #773 artifact**: Run in the **main clone**
  (not the implementation worktree — `.blackhole/` is main-clone-only per
  `blackhole-protocol.md` § Campaign state vs. agent handoff dirs; if the worktree cannot resolve
  the main clone's absolute `.blackhole/` path, stop and hand this task to the orchestrator per
  Execution Strategy below rather than skipping it):
  1. `bun run scripts/migrate-ledger-schema.ts` against the live
     `.blackhole/findings-ledger.json`. Confirm printed `changed`/total counts (expect roughly
     188 `issue_ref` + a smaller but nonzero `pr_ref`/`pr`-key count — the exact figures depend on
     the ledger's state at execution time, since it grows every orchestrator turn; the invariant
     to verify is row count identical before/after and `V-LEDGER-01`'s check passing against the
     post-migration file with zero drift reported).
  2. Regenerate the #773 artifact: run `promote-review-artifact.ts` (the plugin-repo CLI,
     `scripts/promote-review-artifact.ts`) against the now-migrated live ledger for issue 760 /
     PR 773, confirm the regenerated markdown's `### Deferred (not counted toward verdict)` table
     now lists `F-00341`–`F-00344` (or their post-migration IDs, if renumbered — they should not
     be, migration only edits `issue_ref`/`pr_ref` fields in place) with `Deferred to #736`, and
     the `Findings ledger` gate row reads `0 BLOCK/WARN row(s) for issue #760, 4 deferred`
     (verdict itself unchanged: still `LGTM`, `0 BLOCK, 0 WARN` — see Objective's precise framing
     of what was actually false).
  3. Overwrite `documentation/reviews/review-discovery-carry-staged-artifacts-resolves-staged-path-and-target-path-against-on.md`
     with the regenerated content; bump `last_updated` in its frontmatter to the repair date;
     leave `status: current` and `created` unchanged (Documentation Impact, Design Decision 4 —
     this is a content correction, not a supersession).
  4. Commit the corrected artifact as part of this PR alongside Tasks 1–4's diff.
  — **AC**: the committed artifact's `### Deferred` table lists all four rows by `id`, V-code
  (`V-DOC-06`), and `Deferred to #736`; `V-LEDGER-01` (Task 3's check) reports `ok: true` when run
  against the post-migration live ledger; `git diff --stat` shows the one artifact file changed
  (content only, same path).

- [ ] **Verify Integrity**: Run `bun test` (full suite — this PR touches a shared script consumed
  elsewhere, so a scoped-only run is insufficient here, unlike `.blackhole/plans/issue-761.md`'s
  single-file case) and `bun run verify`, both from the implementation worktree. Apply the
  resource-frugal gates (`free -m` `MemAvailable` ≥ 3500 MB before a full suite; single test
  process tree at a time) before running either.
  — **AC**: both commands' output quoted, 0 failing / all checks `ok: true` (or documented
  pre-existing `WARN`s unrelated to this diff).

## Sprint Contract
- TDD Baseline Verification — AC: existing `review-aggregate.test.ts` suite passes pre-change.
- Task 1 (tests) — AC: new tests 2–6 present and failing for the documented reasons before the
  fix lands.
- Task 1 (implement) — AC: all Task 1 tests pass; no unrelated assertion changes.
- Task 2 — AC: migration test suite passes, including both throw cases; row-count invariant held.
- Task 3 — AC: check test suite passes; the AC-named two-row fixture fails with both rows named.
- Task 4 — AC: doc edits + `bun run build` parity confirmed.
- Task 5 — AC: live ledger migrated (zero `V-LEDGER-01` drift post-migration); #773 artifact
  repaired with all four deferred rows visible; verdict unchanged (still accurately `LGTM`).
- Verify Integrity — AC: full `bun test` + `bun run verify`, 0 failing.

Every task above carries a machine-verifiable AC; no task is judged by prose alone.

## Execution Strategy & Stop Conditions

- If any of Task 1's new tests **passes without modification** against `plan_base_commit`'s
  current code (e.g. `stampPrRef`'s behavior already exists under a different name) — halt, do
  not proceed to the "implement" step, and report the exact existing behavior observed, quoted
  from the live file, before assuming the described bug reproduces as stated.
- If Task 1's implementation causes any pre-existing `review-aggregate.test.ts` assertion (beyond
  the literal string→number conversions) to fail — abort and re-inspect: `dedupeFindings`,
  `applyConfidenceGate`, `resolveRecheckExclusions`, and `sortFindings` never read `issue_ref`/`pr_ref`
  for their own logic (confirmed during planning — only `dedupKey`'s string-concatenation line
  touches `issue_ref`, and it is explicitly left unchanged), so a failure elsewhere signals an
  unintended edit outside Touch-Paths and must be reverted, not worked around (`V-SCOPE-02`).
- If Task 2's migration, run against the live ledger, reports a thrown error (ambiguous `pr`+`pr_ref`
  row, or a non-numeric `issue_ref`/`pr_ref` string) — stop, do not force a coercion, and report
  the named row `id`(s) for manual triage; this plan's AC (row count identical, no forced
  coercion of an unrecognized value) explicitly forbids guessing past this case.
- If Task 5 step 1's post-migration row count differs from the pre-migration count by anything
  other than zero — stop immediately; `state-write-guard.ts`'s own zero-collapse and regression
  refusals should already prevent an install in this case, but if a bypass path is somehow taken,
  treat it as a live-data-loss incident per `blackhole-state.md` § Write protocol, not a defect to
  patch around.
- If the implementation worktree cannot resolve `.blackhole/findings-ledger.json`'s absolute
  main-clone path for Task 5 — stop, do not attempt Task 5 from the worktree by any other means
  (no assuming a relative path, no fabricating the effect), and hand the live-migration +
  artifact-regeneration step back to the orchestrator as a small follow-on before this PR is
  finalized, per `blackhole-state.md` § Single-writer invariant (the orchestrator is the sole
  writer of `findings-ledger.json`).
- Touch-Paths are exactly the files listed above — no edit to `selectReviewFindings`,
  `hook-event-triage.ts`, `state-write-guard.ts`, or `blackhole-state.md`'s generic write
  protocol under any circumstance (Design Decisions 1–2, 6). If the implementer finds a reason to
  touch any of them, stop and escalate rather than widening scope.

## Hot-File Warning

`src/references/blackhole-vcodes.md` is a high-churn, frequently-touched file (3 of the current
branch's last 5 commits add or modify rows there) but this PR only **appends one new row**
(`V-LEDGER-01`) — not a wave-lock in the `scripts/lib/build/facts.ts` sense (no
`EXPECTED_CHECK_COUNT`-style hard-coded counter to bump; that mechanism was already retired).
Confirmed no touch-path overlap with `plan-761`'s concurrently-running scope
(`templates/hooks/pretooluse/utils/worktree-removal-guard.js`,
`scripts/hooks-validate-bash.test.ts`). If a concurrent PR also appends a `blackhole-vcodes.md`
row before this one merges, rebase and re-append rather than resolving as a content conflict on
adjacent table rows — an append-only table has no semantic conflict, only a mechanical one.

## Quality Gate Results

Standard Track plan — `## Critical Files` is not emitted (no pre-existing sensitive touchpoint
beyond the Touch-Paths files themselves, which are the subject of this plan, per the same
"a file about to be edited, not a separate sensitive dependency" reasoning as prior plans).
`## Threat Model` is omitted per the route-first/content-fallback trigger: no `route` object
exists for issue #754 yet (unrouted Discovery filing), and a content scan of the Touch-Paths finds
no auth/credentials/session/token/injection-surface/network-boundary touchpoint — this is
internal, gitignored campaign-state tooling with no external attacker surface. `## UI Interpretation
Gate` is omitted — no UI touch-path. `## Performance Budget` and `## Dependency Blast-Radius` are
omitted — no `plans/issue-754-analysis.md` exists, and `aggregateReview`'s signature change has
exactly one real consumer (`review-aggregate.ts`'s own CLI `main()`; `design-aggregate.ts` only
mentions it in a comment and does not import it), under the 3-consumer Blast-Radius trigger.

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — `## Touch-Paths` present and file-scoped |
| `schema_baseline` | PASS — `## Database/API Schema Changes` present, states no external schema change |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries a machine-verifiable `— **AC**:` line |
| `critical_files_exist` | N/A — no `## Critical Files` section emitted |
| `mitigation_concrete` | PASS — every `## Execution Strategy & Stop Conditions` bullet pairs a named failure condition to a stated halt/report/revert action, no vague-mitigation wording |
| `clarification_limit` | PASS — 0 `[NEEDS CLARIFICATION]` markers |
| `base_commit` | PASS — `plan_base_commit: 50a85faf` stamped in frontmatter |
| `touch_paths_ssot_gap` (advisory) | None found |
