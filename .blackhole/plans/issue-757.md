---
issue: #757
plan_base_commit: 50a85faf
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #757

## Objective

**Root-cause decision record (V-FIX-01, both legs).**

- **Symptom**: `renderReviewMarkdown()` in `scripts/lib/promote-review-artifact.ts` renders
  `**Verdict: CHANGES REQUESTED**` in the durable review artifact for a PR that carries one or
  more genuinely `open` WARN findings and zero BLOCK findings, even though the PR is mergeable
  and merges under the campaign's actual gate.
- **Root cause**: line 123's verdict expression —
  `blockers > 0 || warns > 0 ? 'CHANGES REQUESTED' : 'LGTM'` — ORs `warns` into the
  merge-blocking condition. `review-core.md` § LGTM definition and `blackhole-vcodes.md`'s
  BLOCK/WARN severity model both gate merge-readiness on BLOCK rows only
  (`blockers_count === 0`); WARN is fix-or-defer, never blocking. The generator's own verdict
  disjunct disagrees with the gate that actually governs the merge — a defect in the boolean
  expression itself, not in which rows feed it.
- **Distinct from #737, confirmed by reading `main` at `50a85faf`**: #737 (`45b24d9b`, merged)
  partitioned `findings` into `blocking` (status ≠ `deferred`) vs `deferred` *before* the
  `blockers`/`warns` counts are taken (lines 117-122), so a `deferred` WARN no longer reaches
  either count. That fix is correct and unrelated to this defect — an `open` WARN was in
  `blocking` before #737 and is still in `blocking` after it. Line 123's `warns > 0` disjunct
  is untouched by #737 and remains exactly as reported in #757. **Ruling: #757 is still fully
  live after #737 — not superseded, not partially fixed.** `children[]` is empty; no split, no
  recommendation to close.
- **Fix**: remove the `warns > 0` disjunct. `const verdict = blockers > 0 ? 'CHANGES REQUESTED' : 'LGTM'`.
  Nothing else in the render pipeline changes — see § Design Rulings below for why the findings
  table and deferred table need no structural change.

## Design Rulings

1. **Should open WARNs get a dedicated `### Open WARNs (not counted toward verdict)` section,
   mirroring the deferred table?** — **No.** The deferred table exists because `deferred` rows
   are *removed* from `blocking` (line 119) and would otherwise vanish from the artifact
   entirely; the dedicated table is what keeps them visible. An `open` WARN is never removed
   from `blocking` — it already renders in the main `## Findings` table today, before and after
   this fix, at the same row as any BLOCK (lines 125-135 map `blocking`, not a
   verdict-filtered subset). Adding a mirroring section would duplicate a row already shown and
   invite the two tables to drift. The only defect is the verdict *computation*; the artifact's
   *disclosure* of open WARNs was never broken. This also satisfies the issue's AC bullets 2-3
   ("Open WARN rows remain fully visible... this changes what the verdict counts, never what
   the artifact shows" / "the verdict line's counts stay accurate") without any new code —
   `warns` is still computed and still printed in the `**Verdict: ...** — N BLOCK, M WARN`
   line (line 165), unchanged.
2. **Is "CHANGES REQUESTED" the wrong word for a record of an already-merged PR?** — **Out of
   scope for this fix; not ruled here.** The issue's own AC bullet 1 pins the exact replacement
   expression (`blockers > 0 ? 'CHANGES REQUESTED' : 'LGTM'`), keeping both vocabulary strings.
   After this fix, `blockers > 0` is not reachable on a real promoted artifact — promotion only
   runs after `review-aggregate.ts` returns `lgtm: true` (`blockers_count === 0`), per
   `review-core.md` § LGTM definition — so the `CHANGES REQUESTED` branch exists for defensive/
   test-fixture coverage (the AC's own "one open BLOCK still renders CHANGES REQUESTED" case),
   not for any live artifact. Renaming it would be an unrequested vocabulary change to a branch
   that never fires in practice; deferred to a future issue if the owner wants it.
3. **Does anything else consume the rendered verdict string programmatically?** — **No.**
   Grepped the full tree (excluding `node_modules`, `.git`, build-output trees under
   `.agents/build/`, `plugins/*/`, `.cursor/`, `.claude/`, `codex-*`, `skills/`) for
   `CHANGES REQUESTED` and for `renderReviewMarkdown`/`ReviewPromotionOutput`/`.verdict`
   references. Hits: `scripts/promote-review-artifact.test.ts` (the suite this plan extends),
   `scripts/lib/promote-review-artifact.ts` (the module itself), and one committed artifact
   (`documentation/reviews/review-campaign-config-confirmation-gate.md`, a past rendering, not a
   consumer). `scripts/check-review-artifact.ts` (the only other `check-review-artifact*` file
   in the tree) does not reference `verdict`, `LGTM`, or `CHANGES REQUESTED` at all.
   `src/references/review-core.md` § LGTM definition and § Aggregate invocation govern the
   merge gate directly from `review-aggregate.ts`'s `lgtm`/`blockers_count` output — they never
   read this generator's rendered string. Other `verdict` hits in the tree
   (`scripts/review-aggregate.ts`, `scripts/lib/worker-json/shared-validators.ts`,
   `scripts/validate-worker-json.test.ts`) are an unrelated field on a different type
   (`recheck.verdict: 'fixed'|'not_fixed'`, `AC_VERDICTS: 'PASS'|'FAIL'|'MAYBE'`,
   `verification.verdict: 'confirmed'|'refuted'`) — same field name, disjoint domain, no
   collision. **This is a single-file logic fix with no machine consumer to update.**

## Touch-Paths

- `scripts/lib/promote-review-artifact.ts` — the one-line verdict fix (line 123).
- `scripts/promote-review-artifact.test.ts` — new test cases (existing file; matches the
  live convention #737 already established — tests for `scripts/lib/promote-review-artifact.ts`
  live in this sibling of the CLI wrapper, not under `scripts/lib/`).
- `fixtures/promote-review-artifact/open-warn-ledger.json` (new fixture file — one `deferred`
  WARN + one `open` WARN, zero BLOCK, numeric `issue_ref`/`pr_ref`, the #753/#747 shape the
  issue names).

Also read, not modified: `fixtures/promote-review-artifact/multi-iteration-ledger.json` (existing
fixture — its `F-00002` row, `severity: "BLOCK"`, `status: "open"`, is the AC's "one open BLOCK
still renders CHANGES REQUESTED" regression case; the existing assertion at
`scripts/promote-review-artifact.test.ts:47` already covers it and is unaffected by this fix
since `blockers > 0` stays `true` either way).

Out of scope (do not touch): `scripts/review-aggregate.ts` and the ledger schema (owned by
PR #778, in flight); #737's deferred-row partition logic (already correct, verified live twice
this turn); any `CONTENT_GATE_BUDGETS` value.

## Documentation Impact

`documentation/reviews/*.md` — the artifact this module renders. No schema, naming, or
lifecycle-frontmatter change; this fix only corrects the boolean expression that decides the
`Verdict:` line's value before the existing markdown template renders. `ARCHITECTURE.md` /
`DESIGN.md` / `AGENTS.md`: not affected — pure-function bugfix inside one existing module, no
new component, no new public surface, no config key.

Durable plan promotion (ADR-021 D3, `docs_governance.write_governance: true` confirmed in
`.blackhole/config.json`): this plan is additionally staged — see § Staged Artifacts below.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run the existing promote-review-artifact suite before
  touching anything, to capture the true pre-change baseline. — **AC**:
  `bun test scripts/promote-review-artifact.test.ts scripts/verify.staging-promotion.test.ts`
  exits 0 and the run's output is quoted in the completion evidence (both files import
  `scripts/lib/promote-review-artifact.ts` directly — `verify.staging-promotion.test.ts` reuses
  the same `multi-iteration-ledger.json` fixture — so both are the relevant baseline).

- [ ] **Write a failing test for the open-WARN bug** (`V-TEST-01/02`): add one new fixture
  ledger and one new test case to `scripts/promote-review-artifact.test.ts`, which must fail
  against the current (unfixed) `scripts/lib/promote-review-artifact.ts`:
  1. `fixtures/promote-review-artifact/open-warn-ledger.json` — two findings, both
     `issue_ref: 747` (number), `pr_ref: 753` (number), `phase: "review"`: (a) `id: "F-00289"`,
     `vcode: "V-DOC-06"`, `severity: "WARN"`, `status: "deferred"`, `deferred_to_issue: 736`;
     (b) `id: "F-00290"`, `vcode: "V-DOC-01"`, `severity: "WARN"`, `status: "open"`. This is the
     issue's own named fixture shape (issue #747 / PR #753), with the schema-correct numeric
     `issue_ref`/`pr_ref` the issue's AC calls out (#754's string-`issue_ref` selection bug must
     not leak into this fixture).
  2. New test in the `renderReviewMarkdown` describe block: call `renderReviewMarkdown` with
     `issueNumber: 747, prNumber: 753` against this fixture. Assert `out.verdict === 'LGTM'`,
     `out.markdown` contains `'**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.'`,
     `out.markdown` contains `'V-DOC-01'` in the main `## Findings` table (open WARN stays
     visible), and `out.markdown` contains `'V-DOC-06'` under
     `'### Deferred (not counted toward verdict)'` (deferred WARN stays in its own table,
     unaffected by this fix).
  — **AC**: `bun test scripts/promote-review-artifact.test.ts` run against the pre-fix source
  shows this case failing (`out.verdict === 'CHANGES REQUESTED'` instead of the expected
  `'LGTM'`); the existing `multi-iteration-ledger.json` CHANGES-REQUESTED assertion
  (line 47, open BLOCK) still passes unchanged. Quote the red output in the completion evidence
  before touching `scripts/lib/promote-review-artifact.ts`.

- [ ] **Fix `scripts/lib/promote-review-artifact.ts`**: change line 123 from
  `const verdict: 'LGTM' | 'CHANGES REQUESTED' = blockers > 0 || warns > 0 ? 'CHANGES REQUESTED' : 'LGTM';`
  to `const verdict: 'LGTM' | 'CHANGES REQUESTED' = blockers > 0 ? 'CHANGES REQUESTED' : 'LGTM';`.
  No other line changes — `blockers`/`warns` computation (lines 121-122), the findings table
  (lines 125-135), the deferred table (lines 137-147), and the `Verdict:` line's count display
  (line 165, `${blockers} BLOCK, ${warns} WARN`) are all already correct per § Design Rulings
  above and must not be touched. — **AC**: the new open-warn test case now passes; the existing
  open-BLOCK case (line 47) still passes;
  `bun test scripts/promote-review-artifact.test.ts scripts/verify.staging-promotion.test.ts`
  exits 0, full output quoted in the completion evidence.

- [ ] **Verify Integrity**:
  `bun test scripts/promote-review-artifact.test.ts scripts/verify.staging-promotion.test.ts`
  green; `bun run verify` green; confirm no other file changed
  (`git status --porcelain` limited to the three Touch-Paths files above, plus the staged plan
  artifacts under `.blackhole/staged/757/` and `.blackhole/`, which are gitignored). Do **not**
  run `bun run build` — `scripts/lib/promote-review-artifact.ts` matches no glob in
  `CONTENT_GATE_BUDGETS` (`scripts/lib/build/facts.ts`; the only `scripts/lib/*` budget entry
  is `scripts/lib/build/*.ts`, a disjoint subtree) and compiles to no generated distribution
  tree. — **AC**: both test files exit 0; `bun run verify` exits 0; `git status --porcelain`
  output quoted and shows only the three Touch-Paths files (plus gitignored `.blackhole/`
  staging).

## Sprint Contract

Definition of done = every task's stated **AC** above satisfied, all quoted with fresh command
output in the completion evidence (`mercure-verification-evidence.md` 5-step gate: IDENTIFY the
two test files → RUN them before and after the fix → READ full output → VERIFY pass/fail counts
→ only then CLAIM done). No task in this plan falls back to the blanket "all tests and linters
pass" phrasing — every one carries its own narrower AC above.

## Execution Strategy & Stop Conditions

- If the pre-fix baseline (`TDD Baseline Verification` task) does not pass cleanly on `main` at
  `50a85faf`, halt and report the pre-existing failure rather than fixing it inline
  (`V-SCOPE-01`) — outside this issue's scope.
- If the new open-warn test does **not** fail against the unfixed source, stop: the bug
  reproduction is wrong, not the fix — do not proceed to the fix step until the fixture
  genuinely reproduces `CHANGES REQUESTED` on a zero-BLOCK, one-open-WARN ledger.
- If fixing line 123 causes the existing `multi-iteration-ledger.json` assertion
  (`CHANGES REQUESTED` for issue 445/PR 901, open BLOCK `F-00002`) to flip to `LGTM`, stop and
  revert — that would mean `blockers` itself is miscomputed, a different and unscoped defect;
  do not weaken or delete that assertion to make the suite pass.
- If `scripts/verify.staging-promotion.test.ts` fails after the fix, stop and inspect — it
  shares the `multi-iteration-ledger.json` fixture and its own frozen expectations may need
  re-reading, not a suppressed assertion.
- Resource policy (owner-granted `with-test-lock` carve-out for this repo, binding this turn):
  before any `bun test`/`bun run verify` invocation, read `free -m` and refuse below 2000MB
  `MemAvailable`; run at most one heavy process at a time — three other workers are running
  concurrently in this session.

## Staged Artifacts (ADR-021 D3)

Config: `docs_governance.enabled: true`, `docs_governance.write_governance: true`
(`.blackhole/config.json`, confirmed) → durable plan staging applies on this Quick-track plan
per `planner.md` Step 8.

- `scripts/detect-doc-schema.sh index documentation/INDEX.md` → `schema=blackhole` (5-column
  `path | summary | type | status | review_trigger`).
- Durable plan body staged at:
  `.blackhole/staged/757/plan-discovery-promote-review-artifact-ts-renders-changes-requested-on-any-open-warn.md`
  (campaign-only frontmatter keys `plan_base_commit`, `track`, `task_type`,
  `threat_screen_passed`, `ui_gate` stripped; lifecycle frontmatter added per
  `doc-governance.md` § Lifecycle Frontmatter), target path
  `documentation/plans/plan-discovery-promote-review-artifact-ts-renders-changes-requested-on-any-open-warn.md`
  (`deriveConcernSlug`/`planTargetPath`, verified via `bun -e` against
  `scripts/lib/concern-slug.ts` this turn).
- INDEX row fragment staged at `.blackhole/staged/757/plan-index-row.md`.
- Manifest entries appended to `.blackhole/staged/757/manifest.json`
  (`route: "plan"`, `produced_by: "planner"`, `sub_mode: null`; `target_kind: "new_file"` for
  the plan body, `target_kind: "append_row"` for the INDEX row).
- Carry-step (`implementer.md` § Carry Staged Artifacts) copies both into `documentation/` and
  commits them inside this issue's own PR — not done by this planner spawn.

## Ruling Check (ADR issue #422)

Read `documentation/reference/product-principles.md` at `rulings_revision: 5`. Active rulings on
file: R-001 (documentation-integration-floor) and R-002 (merge-mode-no-default), plus two
further active rulings not relevant here. None govern review-artifact verdict-computation
logic; this fix strengthens the artifact's alignment with the campaign's actual (BLOCK-only)
merge gate, which is consonant with, not in tension with, R-001's documentation-floor spirit
(the artifact becomes a *more* faithful durable record, not a less-integrated one). No
conflicts.
