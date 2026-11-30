---
issue: "#564, #587, #588"
plan_base_commit: 63d170f
track: quick
task_type: docs
threat_screen_passed: null
ui_gate: null
---

# Plan - Issues #564, #587, #588

## Objective

Batch fix for one defect class: three `blackhole-vcodes.md` rows whose `Primary enforcement
site` citation does not actually bind the row's code at the cited site — the exact drift
`scripts/checks/vcode-citation.check.ts`'s `V-CITE-02` check (PR #591) was built to catch, and
which currently ships with all three as named, individually-cited exemptions
(`KNOWN_CITATION_EXEMPTIONS`) rather than a real pass.

- **#564** — `V-SEC-10`'s cited section (`router.md § Local-analyze confidence-boost
  mechanism`) resolves, but the literal string `V-SEC-10` never appears in `router.md`. Fix:
  add the label in place, mirroring how `V-SEC-09` is already labelled at `router.md:169`.
- **#587** — `V-TEST-09`'s citation points at `implementer.md § Verification Evidence Gate`,
  which resolves to a real heading, but that section's body never mentions `V-TEST-09` — the
  real mention lives at `implementer.md:81`, under a different, earlier heading. Fix: correct
  the citation cell to name the heading that actually encloses `implementer.md:81`.
- **#588** — `V-AUTO-01`'s citation (`scripts/design-aggregate.ts + planner.md §4.8`) resolves
  both files (the `§4.8` ref falls to the whole-file fallback since it's a two-level prose
  subsection number, not a literal heading), but `V-AUTO-01` appears in neither file. Fix: add
  the label in place inside `planner.md`'s Design Track Gate subsection (item 8).

All three share the same shape (label the code at its real enforcement site) and the same
remediation mechanic (delete the resolved issue's entry from `KNOWN_CITATION_EXEMPTIONS`), so
they land as **one branch, one PR**: `blackhole/issue-564-587-588`, with `Closes #564`,
`Closes #587`, `Closes #588` in the PR body — not three separate PRs.

## Touch-Paths
- `src/references/blackhole-vcodes.md`
- `src/agents/router.md`
- `src/agents/implementer.md`
- `src/agents/planner.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- `scripts/design-aggregate.ts` (comment-only touch permitted; see Task Breakdown — no code
  change is required here per Claims Verified)
- `scripts/checks/vcode-citation.check.ts`
- `scripts/verify.vcode-citation.test.ts`

## Documentation Impact
`None — docs_governance` is not in scope here: every touched file is a build-source agent/
reference prompt under `src/` or a `scripts/` check/test, not a `documentation/` tree artifact.
No companion-doc obligation applies.

## Claims Verified

Every path, line number, and behavioral claim below was independently re-checked against
`main` @ `63d170f` (this plan's `plan_base_commit`) — none taken on the issue bodies' word alone,
per the turn-6 retrospective (#575) finding that untrusted-forge-data citations can be wrong.

| Claim | Evidence | Verdict |
|---|---|---|
| Base commit is `63d170f330261d21d23449ab9de29208a2cb1073` | `git rev-parse HEAD` output | Confirmed |
| `router.md:115` has heading `## Local-analyze confidence-boost mechanism (ADR-004 step 5b)` | Read `src/agents/router.md:115` | Confirmed |
| `V-SEC-10` does not appear anywhere in `router.md` | `grep -n "V-SEC-10" src/agents/router.md` → no matches (only hit repo-wide is `blackhole-vcodes.md:36`) | Confirmed |
| `V-SEC-09` is labelled in place at `router.md:169` (`` is a `V-SEC-09` BLOCK finding``) | Read `src/agents/router.md:167-170` | Confirmed |
| The false-positive classification steps 1-4 live at `router.md:145-153`, "Only `real` classifications count toward a raise." at `router.md:155` | Read `src/agents/router.md:141-156` | Confirmed |
| `router.md`'s enclosing section runs `115`-`182` (next `##`/`#` heading is `## Write protocol` at `183`) | `grep -nE "^#{1,2} " src/agents/router.md` | Confirmed |
| `implementer.md:383` has heading `### Verification Evidence Gate` | `grep -nE "^#{1,6} " src/agents/implementer.md` and direct read | Confirmed |
| That section's body (`383`-`442`, next heading `### Visual Evidence Capture` at `443`) never contains the string `V-TEST-09` | Read `src/agents/implementer.md:375-419` and `:419-443` in full | Confirmed |
| The real `V-TEST-09` mention is at `implementer.md:81`, under step 6 ("Verify & Open PR"), inside the `## Refactoring & Implementation Workflow` heading (line 40) | Read `src/agents/implementer.md:60-93`; `grep -nE "^#{1,6} " src/agents/implementer.md` | Confirmed |
| `## Refactoring & Implementation Workflow` (line 40) is the only level-2 heading enclosing line 81; next level-≤2 heading is `## Carry Staged Artifacts` at line 302 | `grep -nE "^#{1,2} " src/agents/implementer.md` | Confirmed |
| Only one `blackhole-vcodes.md` row cites `implementer.md` at all (the `V-TEST-09` row, line 28) — no sibling row shares the wrong-section shape | `grep -n "implementer.md" src/references/blackhole-vcodes.md` → 1 match | Confirmed (satisfies #587 AC bullet 4, sanity-check) |
| `blackhole-vcodes.md:28` cell reads `implementer.md § Verification Evidence Gate (Coverage-regression gate)` | Read `src/references/blackhole-vcodes.md:28` | Confirmed |
| `blackhole-vcodes.md:36` (`V-SEC-10` row) and `:76` (`V-AUTO-01` row) cell text | Read `src/references/blackhole-vcodes.md:36,76` | Confirmed, matches issue quotes verbatim |
| `V-AUTO-01` appears in neither `scripts/design-aggregate.ts` nor `src/agents/planner.md` | `grep -n "V-AUTO-01" scripts/design-aggregate.ts src/agents/planner.md` → no matches | Confirmed |
| `planner.md` Design Track Gate is numbered item "8." (not a markdown heading), so `§4.8` cannot resolve to a heading and legitimately falls to the whole-file fallback tier (not a `V-CITE-01` bug) | Read `src/agents/planner.md:223-237,294-303`; confirmed against `vcode-citation.check.ts`'s `multiLevel` branch (`parseCitationCell`, lines 47-48) and its own test (`verify.vcode-citation.test.ts:42-44`) | Confirmed |
| `KNOWN_CITATION_EXEMPTIONS` currently holds exactly `['V-SEC-10', 'V-AUTO-01', 'V-TEST-09']`, each individually commented | Read `scripts/checks/vcode-citation.check.ts:12-26` | Confirmed |
| The colocated test is `scripts/verify.vcode-citation.test.ts` (not under a top-level `tests/` dir — this repo colocates `scripts/**/*.test.ts`) | `find`/read at that exact path | Confirmed |
| Test asserts `KNOWN_CITATION_EXEMPTIONS` has length 3 and equals `['V-SEC-10', 'V-AUTO-01', 'V-TEST-09']` (`verify.vcode-citation.test.ts:188-196`); a fixture test at `:150-157` reads `KNOWN_CITATION_EXEMPTIONS[0]` to exercise the exemption mechanism generically | Read `scripts/verify.vcode-citation.test.ts:150-197` | Confirmed — both must be updated when the array empties, or the fixture test breaks on `undefined` |
| `vcode-severity-sync.check.ts` (`V-SEVSYNC-01/02`, also live at this base commit) skips table rows entirely (`findBulletBlocks` drops lines starting with `\|`), and its `SEVERITY_TOKEN` regex only fires on a backtick-quoted `` `BLOCK`/`WARN` `` or an em-dash immediately followed by `BLOCK`/`WARN` — the existing `V-SEC-09`/`V-INT-01` "is a `` `V-CODE` `` SEVERITY finding" prose idiom (bare severity word, em-dash elsewhere in the sentence) does not trip it | Read `scripts/checks/vcode-severity-sync.check.ts:13-19,45-46`; read the live `V-SEC-09` sentence at `router.md:167-170` and `V-INT-01` sentence at `planner.md:310-311` as precedent | Confirmed — new prose for #564/#588 must mirror this exact idiom to stay safe against `V-SEVSYNC-01`/`02` |

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/verify.vcode-citation.test.ts` before
  any edit to confirm the current three-exemption state passes as-is. — **AC**: baseline run
  quoted in completion evidence, all tests green including the two `runChecks` live-tree
  assertions.
- [ ] **#564 — Label `V-SEC-10` in `router.md`**: insert one sentence immediately after
  `router.md:155` ("Only `real` classifications count toward a raise.") and before the
  `**Monotonicity formula**` heading at `router.md:157`, mirroring the `V-SEC-09` idiom at
  `router.md:167-170`: *"A candidate match counted toward a raise without passing this
  one-line classification is a `` `V-SEC-10` `` WARN finding — record it against the ledger."*
  — **AC**: `grep -n "V-SEC-10" src/agents/router.md` finds a match outside the frontmatter/
  heading region, i.e. inside the `## Local-analyze confidence-boost mechanism` body
  (`router.md:115-182`).
- [ ] **#588 — Label `V-AUTO-01` in `planner.md`**: extend the existing sentence at
  `planner.md:302-303` ("**The planner MUST NOT substitute its own judgment**...never the
  planner's own read of the artifact's substance:") with one new sentence before the trailing
  colon, mirroring the `V-INT-01` idiom already used two paragraphs later in the same
  subsection (`planner.md:310-311`): *"Proceeding to `` `status: ready` `` without an actual
  `` `design-aggregate.ts` `` invocation and verdict — skipping the call, self-certifying, or
  overriding a `` `blocked` `` result — is a `` `V-AUTO-01` `` BLOCK finding:"* — **AC**:
  `grep -n "V-AUTO-01" src/agents/planner.md` finds a match inside Design Track subsection 8
  ("Gate").
- [ ] **#587 — Correct the `V-TEST-09` citation in `blackhole-vcodes.md`**: change row 28's
  enforcement-site cell from `implementer.md § Verification Evidence Gate (Coverage-regression
  gate)` to `implementer.md § Refactoring & Implementation Workflow (Coverage-regression gate,
  step 6)` — the heading that actually encloses `implementer.md:81`. Do **not** move or
  duplicate the `implementer.md:81` bullet (`V-DOC-05` forbids duplicating the rationale across
  sites; moving it would also disturb its placement inside step 6's ordering). — **AC**:
  `bun run scripts/checks/vcode-citation.check.ts`'s `V-CITE-02` result for `V-TEST-09` resolves
  the section to a body containing the literal string `V-TEST-09` (verify via the updated test
  in the next task, not a standalone script invocation).
- [ ] **Remove all three exemptions**: in `scripts/checks/vcode-citation.check.ts`, replace the
  `KNOWN_CITATION_EXEMPTIONS` array and its 3-bullet explanatory comment (lines 12-26) with an
  empty, explicitly-typed array (`export const KNOWN_CITATION_EXEMPTIONS: string[] = [];`) and a
  short comment noting #564/#587/#588 closed the three original near-misses, keeping the
  mechanism (not deleting it) for a future genuine exemption. — **AC**: `grep -c "V-SEC-10\|
  V-AUTO-01\|V-TEST-09" scripts/checks/vcode-citation.check.ts` after the edit shows 0 occurrences
  in the array/comment (the array literal itself is empty).
- [ ] **Update the colocated test**: in `scripts/verify.vcode-citation.test.ts`, (a) fix the
  `exemption:` fixture test (currently reads `KNOWN_CITATION_EXEMPTIONS[0]`, which becomes
  `undefined` once the array is empty) to `push` a throwaway fixture code (e.g.
  `'V-FAKE-EXEMPT'`) onto `KNOWN_CITATION_EXEMPTIONS` inside a `try`/`finally` that `pop`s it
  back off, so the exemption *mechanism* is still exercised without depending on production
  content; (b) replace the `V-CITE-02 has exactly the three named exemptions...` live-tree
  assertion (lines 188-196) with one asserting `KNOWN_CITATION_EXEMPTIONS` is `[]` and that the
  `V-CITE-02` result's `ok` is `true`. — **AC**: `bun test scripts/verify.vcode-citation.test.ts`
  passes in full, output quoted in completion evidence.
- [ ] **Full verification**: run `bun run scripts/checks/vcode-citation.check.ts` directly and
  confirm both `V-CITE-01` and `V-CITE-02` report `ok: true` with no `detail`, then run the full
  `bun test` suite and `bun run build` to regenerate dist trees for the four touched `src/`
  files. — **AC**: both check IDs `ok: true` in the script's stdout; full test suite green;
  `git status --porcelain` after `bun run build` shows only the expected dist-tree diffs (no
  unrelated drift).

## Sprint Contract

Every task above carries its own `— **AC**:` condition (Quick track — these are advisory, not
BLOCKING per Step 8, but are followed as the definition of done regardless). The overall
completion bar is: `bun test scripts/verify.vcode-citation.test.ts` green, `bun run scripts/
checks/vcode-citation.check.ts` reports `V-CITE-01: ok:true` and `V-CITE-02: ok:true` with an
empty `KNOWN_CITATION_EXEMPTIONS`, full `bun test` and lint clean, and `bun run build` produces
only the expected dist-tree updates for `blackhole-vcodes.md`, `router.md`, `implementer.md`,
`planner.md`.
