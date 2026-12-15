---
type: plan
summary: "Plan for issue 2425: replay the 14 sensitive-file hook pattern verdicts at PR base and head against a scrubber-checked synthetic corpus, wire the hook coverage unit and a Hook-verdict PR-body gate, and record that the fuzz and bash-guard ACs target guards ADR-065 removed"
status: archived
outcome: implemented
review_trigger: "on issue-close #2425"
created: 2026-12-15
last_updated: 2026-12-15
related:
  - documentation/plans/plugin-e2e-behaviour-suite.md
  - documentation/decisions/ADR-053-behaviour-e2e-suite.md
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
---

# Plan - Issue #2425

## Objective

Slice S3 of #1244: put the surviving PreToolUse data, the 14 `sensitiveFiles[]` ids in
`templates/hooks/pretooluse/patterns/file-patterns.json`, under a replay that compares its verdicts at the
PR base and at head, backed by a small hand-authored, scrubber-checked corpus, and wire it into the
`hook` coverage unit so the V-E2E-01 baseline shrinks by 14 entries.

**Premise change (owner decision needed, see markers):** the issue and ADR-053 D4 were written against
guards that ADR-065 deleted (`#1647`, 2026-11-26). At `plan_base_commit` no hook evaluates a Bash command or
a `Write`/`Edit` target: `templates/hooks/pretooluse/` holds `patterns/file-patterns.json` and two policy
helpers, and `RETIRED_GUARD_SCRIPTS` (`scripts/checks/hooks.check.ts`) fails the build if a guard returns.
What remains is data read by the staging gate (`gates/07-sensitive-filename-staging-gate.md`: it builds
`new RegExp(entry.pattern, entry.flags)` per entry and tests each staged path). So:

- AC1, AC2, AC5 are planned in full against that pattern data (S3a, this PR).
- AC3 (fuzz against the pre-fix hook of #1077 or #1027) and AC4 (`xargs -I{}` / `find -exec` fixtures) target
  the retired Bash guards and cannot run at head. They are not planned here; marker 1 below asks the owner.
- The 366 recorded events in the campaign's `hook-events/` were measured by shape only: all 366 name seven
  retired guard pattern ids, none of which is one of the 14 surviving ids, and every record carries a host
  worktree path. No mined record is replayable at head, so the corpus is synthetic (distilled from the
  pattern regexes), `corpus-mine.ts` is not built (V-YAGNI-01), and the data rule is met structurally
  rather than by filtering.

Pareto (Step 5), scored on the scope actually planned: S3a Gain 5 (14 hook units plus the new script
unit covered, sensitive-filename regex verdicts locked against silent flips), Effort 5, Priority
5 x (11 - 5) = 30, at the knee, passes. The issue's own `Pareto: gain=7 effort=7 priority=28` described
the retired-guard scope. S3b (fast-check fuzz over 14 regexes on relative paths): Gain 2, Effort 5,
Priority 12, below the knee; not planned and not recommended for filing.

Part of #1244. Use `Part of #2425` (not `Closes`) in the PR body: AC3 and AC4 remain open until the owner
rules on marker 1.

[NEEDS CLARIFICATION: AC3 and AC4 name guards ADR-065 removed. Proposed choice: record both as obsolete
under ADR-065 and close #2425 after S3a merges; the alternative is a new ADR that reintroduces a guard,
which this plan does not assume. Falsifiability of the replay (the role AC3 served) is covered here by a
mutant-pattern test, T3 case (b).]

[NEEDS CLARIFICATION: S3a touches paths the issue does not list: `scripts/lib/e2e/runner.ts` (+ test),
`e2e/scenarios/hook-sensitive-files/**`, `e2e/coverage-baseline.json`, `e2e/behaviours.md`, `scripts/pr-lint.sh`
(+ test) and one ADR-053 amendment line. Proposed choice: widen Touch-Paths; each is required by an AC
(hook units are tagged only on a scenario `assert[]`, which the runner does not evaluate; a new top-level
script is a `script:` unit that must be covered in the same PR; `Hook-verdict:` is a PR-body contract that
only `pr-lint.sh` can enforce).]

## Touch-Paths

- `scripts/e2e-hook-replay.ts`, `scripts/e2e-hook-replay.test.ts`
- `scripts/lib/e2e/hook-replay.ts`, `scripts/lib/e2e/hook-replay.test.ts`
- `scripts/lib/e2e/corpus-guard.ts`, `scripts/lib/e2e/corpus-guard.test.ts` (replaces the issue's
  `corpus-mine.ts`; there is no miner)
- `e2e/hook-corpus/records.json`
- `scripts/lib/e2e/runner.ts`, `scripts/lib/e2e/runner.test.ts` (`assert[]` evaluation)
- `e2e/scenarios/hook-sensitive-files/` (`scenario.json`, `seed/`, `golden/`)
- `e2e/coverage-baseline.json` (shrink only, written by `--write-baseline`)
- `e2e/behaviours.md` (the "Today the S1 runner ... has no `assert` array" paragraph)
- `scripts/pr-lint.sh`, `scripts/pr-lint.test.ts` (Hook-verdict step, mirrors the Golden step)
- `documentation/decisions/ADR-053-behaviour-e2e-suite.md` (one Post-acceptance amendment line)

Not touched: `package.json`, `bun.lock` (no new dependency in S3a), `templates/hooks/**` (no pattern edits),
`.github/workflows/**`. No generated dist tree is affected: none of these paths is a build source or a mirrored
script (`scripts/lib/build/targets.ts` is the SSOT; `bun run build` is not expected to change any tree, and CI's
V-BUILD gate confirms it).

## Documentation Impact

- `e2e/behaviours.md`: `assert[]` is now evaluated by the runner; the paragraph saying it is not is stale.
- `documentation/decisions/ADR-053-behaviour-e2e-suite.md`: Post-acceptance amendment: D4's Bash-command
  replay and fuzz are narrowed to the sensitive-file pattern data by ADR-065; fuzz and AC3/AC4 pending the
  owner's ruling.
- `documentation/plans/plugin-e2e-behaviour-suite.md` is left unchanged (it is the parent; this plan's
  staged copy records the narrowing). New file under `documentation/`: the staged durable plan only;
  search-before-write done: `plugin-e2e-behaviour-suite.md` covers the parent, no document covers S3a.

## Critical Files

- `templates/hooks/pretooluse/patterns/file-patterns.json`
- `scripts/lib/e2e/runner.ts`
- `scripts/lib/e2e/coverage.ts`
- `scripts/lib/e2e/golden.ts`
- `scripts/lib/eval/transcript-sanitizer.ts`
- `e2e/coverage-baseline.json`
- `scripts/pr-lint.sh`

## Codebase Conventions

- JSON reads go through `readJsonFile(filePath, label)` (`scripts/lib/fs.ts:53`); writes through
  `writeJsonAtomic`. No bare `JSON.parse(fs.readFileSync(...))`.
- The pattern data is read once through the same shape `coverage-inputs.ts` and `hooks.check.ts` use:
  `{ version: 1, sensitiveFiles: [{ id, pattern, flags?, reason }] }`, verdict by
  `new RegExp(entry.pattern, entry.flags ?? '')`. Never restate or copy the pattern list into the corpus or the
  test (V-DRY-01, V-INT-02); the corpus names ids only.
- CLI scripts follow `scripts/e2e-inventory.ts`: `parseFlags`/`unknownFlagKeys` from `./lib/argv-flags.ts`,
  an exported `runCli(argv, root)` returning the exit code, `if (import.meta.main) process.exit(...)`; exit
  1 = finding, 2 = usage.
- A new top-level `scripts/*.ts` becomes a `script:` unit (`scriptIds`, `scripts/lib/e2e/coverage.ts:70`) and
  must be covered in the same PR (a scenario step `"run": "e2e-hook-replay"`); the baseline never grows.
- Scenario coverage tags live on `assert[]` entries that carry `expect` or `golden`; tags on the scenario
  object are rejected (`coverage.ts:101`). Tag grammar and the `#deny`/`#allow` pairing: `e2e/behaviours.md`.
- Goldens are never hand-edited: `bun run e2e --update <id>` (`scripts/lib/e2e/golden.ts`); a golden holds no
  ISO timestamp, 40-hex SHA or host path (`findHostDependent`); the PR body carries `Golden: <id> - <reason>`.
- If a `.check.ts` were added it needs `export const checkXxx = (` and a bump of the consumer count in the
  `scripts/checks/check-utils.ts` header comment (V-BLASTRADIUS-01). This plan adds none: the scrubber is a
  `.test.ts` plus the replay CLI's own pre-flight, so no check-utils consumer is added.
- Do not bump a `facts.ts` value as a frozen number; none is expected to change here.
- Coverage baseline only shrinks: cover the units, then `bun run scripts/e2e-inventory.ts --write-baseline`;
  verify with `--baseline-growth <base copy>` exiting 0.
- `bun run build` mirrors: not expected to change anything; do not run it locally (CI verifies).
- Reuse for the leak check: `checkCanaries` and the `ScrubOptions` shape in
  `scripts/lib/eval/transcript-sanitizer.ts` (host user, home, hostname resolved at test time). If its
  signature does not fit a corpus check, write the small local equivalent and say why in the PR (V-INT-02).
- Comment discipline: one canonical rationale per concept, no issue numbers in source comments.
- Owner rules: workers run no tests, builds or `bun install` locally; CI is the verification. Running a
  generator (`--update`, `--write-baseline`) is allowed. Security review is required before merge
  (`security_review_required: true`).

## Database/API Schema Changes

No database. New file schemas and one runner schema extension (V-API-01):

1. `e2e/hook-corpus/records.json`:
   `{ "version": 1, "records": [ { "id": string, "pattern": <file-patterns id>, "path": string,
   "expect": "deny" | "allow" | "allow-knowingly", "origin": "synthetic" } ] }`. Exactly these five keys per
   record, exactly these two top-level keys. `id` matches `^[a-z0-9-]{3,60}$` and is unique. `path` is a
   repo-relative POSIX path, `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`, at most 120 characters, no `..` segment.
   `deny`: the pattern named by `pattern` matches the path. `allow`: no pattern matches (a near-miss of
   `pattern`). `allow-knowingly`: no pattern matches although the name is sensitive (accepted residual).
2. `scripts/e2e-hook-replay.ts` CLI: `--repo-root <dir>` (default: checkout), `--base-ref <git ref>` or
   `--base-patterns <file>` (mutually exclusive; absent means head-only checks), `--pr-body-file <file>`.
   Exit 0 clean; 1 on any failure (one line per failure, record id first); 2 usage. Stable one-line success
   summary on stdout (`hook replay: <n> records, <m> pattern ids, 0 verdict changes`) so a golden can hold it.
   A `Hook-verdict: <record-id> <old>-><new> - <reason>` line (the `->` may be the arrow character) in the PR
   body lists an intended change; the line must name a real changed record and a non-empty reason.
3. Runner `Scenario` gains optional `assert?: { expect: { step: string; exit: number }; covers?: string[] }[]`.
   Absent means unchanged behaviour. A scenario with no `assert` is untouched.

## Threat Model

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | A corpus record claims to be a real recorded call of this repo when it is not | Low | `origin` is the single literal `synthetic`; the scrubber rejects any other value | Mitigated |
| Tampering | A PR edits a record or a pattern so a deny becomes an allow and hides it | High | Replay compares base and head verdicts and fails any flip not listed as `Hook-verdict:` with a reason; `pr-lint.sh` runs it on every PR; mutant test T3(b) proves the flip is detected | Mitigated |
| Repudiation | A listed verdict change has no accountable reason | Low | A `Hook-verdict:` line with an empty reason is rejected (T3(d)); the line lives in the merged PR body | Mitigated |
| Information Disclosure | A corpus or fixture file commits a host path, username, e-mail, domain, other repo name or token | High | Allowlist scrubber (fixed field set, charset, relative paths, extension allowlist, no `@`), runtime canaries (host user, home, hostname, git e-mail read at test time, never committed), the floor grep over `e2e/hook-corpus`, CI gitleaks over the PR range; a failing record is deleted, never repaired into passing | Mitigated |
| Denial of Service | A pathological pattern or path makes replay hang | Low | Path length capped at 120 by the scrubber; patterns come from the shipped data already compiled by V-HOOKPAT-01 | Accepted Risk |
| Elevation of Privilege | `--base-ref` is passed to `git` and a crafted ref runs a command | Medium | Spawn `git` with an argument array, never a shell; reject a ref starting with `-` (T3(h)); the ref in CI is the PR base SHA | Mitigated |

## Dependency Blast-Radius

| Consumer | Classification | Note | Verification |
|---|---|---|---|
| `scripts/e2e.ts` (runner `Scenario` type, `runScenario`) | TRANSPARENT | `assert` optional; no existing scenario carries it | reasoned: additive optional field |
| `scripts/lib/e2e/runner.test.ts` | TRANSPARENT | existing cases build scenarios without `assert` | reasoned: same |
| `scripts/e2e.test.ts` | TRANSPARENT | runs the committed scenarios; the new one must pass in the same PR | reasoned: covered by T5 AC |
| `scripts/lib/e2e/coverage.ts` `scriptIds` | BREAKING (intended) | `e2e-hook-replay` becomes a `script:` unit | reasoned: T5 covers it via a scenario step in the same PR |

## Execution Strategy & Stop Conditions

Order: T1 (scrubber, red-first) -> T2 (corpus) -> T3 (replay) -> T4 (runner `assert[]`) -> T5 (scenario,
coverage, baseline) -> T6 (docs) -> T7 (pr-lint) -> T8 (CI evidence and security review). Test files are
committed before the code they cover; red proof by local run is not possible under the CI-only rule, so
falsifiability is shown by the red fixtures and the mutant test.

- If any record in `e2e/hook-corpus/records.json` fails `validateCorpus`, then delete that record from the
  working tree and do not commit it; never relax an allowlist rule to make it pass.
- If a reviewer or CI finds a corpus value naming a host path, user, e-mail, domain, other repo or token,
  then stop, remove the offending record and every copy in git history of the branch (rewrite the branch before
  any push if not yet pushed; otherwise report needs-owner), and halt the slice.
- If `bun run scripts/e2e-inventory.ts` shows any new uncovered entry or `--baseline-growth` exits 1, then
  abort the commit and cover the unit instead.
- If a `deny` record is not matched by its pattern on CI, then fix the record; if the only fix is a change to
  `file-patterns.json`, then stop: pattern edits are out of scope.
- If `runner.ts` already evaluates `assert[]` when the worker starts (another slice landed it), then skip T4
  and conform to that schema; if its schema differs from `{expect:{step,exit},covers}`, then stop and report.
- If the `pr-lint.test.ts` change would exceed 40 lines or needs a new network call, then drop T7, state the
  deferral in the PR body, and report that a follow-up issue is needed (the PR then lists AC2's CI half as open).
- If the diff outside `e2e/hook-corpus/` exceeds 800 changed lines, then stop and ask the orchestrator to cut T7.
- If a golden differs on CI, then regenerate it with `bun run e2e --update hook-sensitive-files`; never
  hand-edit it.
- If any change under `templates/hooks/`, `package.json`, `bun.lock` or `.github/workflows/` appears in
  `git diff --name-only`, then revert it and abort the task.

## Task Breakdown

- [ ] **T1 Scrubber, red-first** (`corpus-guard.test.ts`, then `corpus-guard.ts`): `validateCorpus(corpus,
  canaries)` returns a problem list. Test fixtures are built by string concatenation of generic placeholders
  (a home-path prefix plus `alice`, an `@` address on a placeholder domain, a placeholder `.lan` host, a
  `someone/other-repo` slug, an absolute path, a `..` segment, an unknown key, a secret-shaped token split
  across two literals) so the test file holds no identifying string. A second test walks every file under
  `e2e/hook-corpus/` and asserts none matches the floor `ghp_|AKIA|/home/[a-z]`, nor `@`, `\.lan\b`,
  `/Users/`, a 40-hex SHA, nor any runtime canary (host user, home, hostname, git e-mail local part and
  domain, read at test time). — **AC**: CI shows `corpus-guard.test.ts` green; each of the eight red fixtures
  yields at least one problem naming the record; the committed corpus yields zero problems and the floor grep
  scope `e2e/hook-corpus` (no exemptions) returns nothing.
- [ ] **T2 Corpus** (`e2e/hook-corpus/records.json`): for each of the 14 ids, one `deny` record (a path the
  regex matches, read from the live regex, not guessed) and one `allow` near-miss; plus at least three
  `allow-knowingly` records for sensitive names no pattern covers (candidates to verify against the live
  regexes before use: `.git-credentials`, `.pgpass`, `service-account.json`, `config/kubeconfig`); plus
  case-variant deny records for the `i`-flag entries (for example an upper-case `.ENV`) so a dropped `i` flag
  flips a verdict. Cite the production consumer, `gates/07-sensitive-filename-staging-gate.md` lines 10-20
  (`new RegExp(entry.pattern, entry.flags)` tested against the staged path), as the verdict definition;
  data-structure orientation: `sensitiveFiles[]` is a list of `{id, pattern, flags}`, the key is `id`, the
  tested value is the path. — **AC**: `validateCorpus` returns zero problems; every one of the 14 ids has at
  least one `deny` and one `allow` record (enforced by T3's coverage rule); at least three `allow-knowingly`
  records exist; no record uses a key outside the five-key set.
- [ ] **T3 Replay** (`hook-replay.test.ts`, then `hook-replay.ts` and `e2e-hook-replay.ts`): pure
  `verdict(path, patterns)`, `replay({records, basePatterns, headPatterns, prBody})`, CLI per Schema 2;
  `--base-ref` resolves via `git show <ref>:templates/hooks/pretooluse/patterns/file-patterns.json` with an
  argument array. — **AC**: unit cases pass on CI: (a) identical base and head exit 0; (b) a head fixture with
  one entry's flag `i` removed fails exit 1 naming the flipped record id (the mutant, standing in for the
  retired-guard falsifiability case); (c) the same change plus a PR body line `Hook-verdict: <that id>
  deny->allow - <reason>` exits 0; (d) a line with a wrong id, a missing reason or an unchanged record still
  exits 1; (e) a pattern id with no `allow` record exits 1; (f) a record whose expected verdict differs from
  head exits 1; (g) a corpus that fails `validateCorpus` exits 1 before any replay; (h) a `--base-ref`
  starting with `-` exits 2.
- [ ] **T4 Runner `assert[]`** (`runner.test.ts`, then `runner.ts`): after the steps, evaluate each `assert`
  entry against the trace; a mismatch fails the scenario with the assertion index. — **AC**: new runner tests
  green on CI: a matching assertion passes; an assertion expecting exit 1 on a step that exited 0 fails; an
  assertion naming a step absent from the scenario fails; every existing scenario still passes unchanged.
- [ ] **T5 Scenario and coverage** (`e2e/scenarios/hook-sensitive-files/`, `e2e-hook-replay.test.ts`,
  baseline): `scenario.json` with step `{"run":"e2e-hook-replay"}` and one `assert` entry
  `{expect:{step:"e2e-hook-replay",exit:0}, covers:[hook:<id>#deny, hook:<id>#allow for all 14 ids]}`; seed
  copied from `ingest-new-issue/seed`; golden by `bun run e2e --update hook-sensitive-files` (a generator run);
  then `bun run scripts/e2e-inventory.ts --write-baseline`. — **AC**: the inventory `hook` row reads
  `14/14` and the `script` row has no `e2e-hook-replay` entry; `e2e/coverage-baseline.json` has no `hook:`
  entry and no added entry (`--baseline-growth` against the base copy exits 0); the golden passes
  `findHostDependent` with zero hits; the PR body carries `Golden: hook-sensitive-files - <reason>`; CI
  `scripts/e2e.test.ts` and `scripts/verify.e2e-coverage.test.ts` green.
- [ ] **T6 Docs** (`e2e/behaviours.md`, ADR-053 amendment line). — **AC**: `grep -n "has no .assert. array"
  e2e/behaviours.md` returns nothing; ADR-053 `## Post-acceptance amendments` gains one dated line naming
  ADR-065 and the narrowing; `bun run verify` doc checks green on CI.
- [ ] **T7 pr-lint wiring** (`pr-lint.test.ts`, then `pr-lint.sh`): a step after the Golden step that runs
  `bun run scripts/e2e-hook-replay.ts --base-ref "origin/$base" --pr-body-file <tmp>` when the diff touches
  `templates/hooks/pretooluse/patterns/file-patterns.json` or `e2e/hook-corpus/`, reporting each failure with
  `err "Hook-verdict: ..."`. — **AC**: new `pr-lint.test.ts` cases (same shape as the Golden cases) green on
  CI: a diff touching the patterns file with a flipped verdict and no `Hook-verdict:` line exits non-zero and
  names the record; the same body with the line exits zero; a diff touching neither path skips the step.
- [ ] **T8 CI evidence and security review**: push once per round; read the CI run on the pushed head.
  — **AC**: completion evidence quotes the verify job names and their status; the reviewer's security-mode
  pass (V-SEC-11, data rule) returns no BLOCK; `git diff --name-only origin/main` lists only Touch-Paths.

## Sprint Contract

Each task's AC above; otherwise the CI `verify` run on the pushed head is green (no local test, build or
install run). Changed-line estimate: about 700 including tests, corpus excluded (split decision below).

## Split Decision

The issue as written (replay + corpus + miner + fast-check fuzz + dependency + fixtures) exceeds the
~600-line single-PR budget even before the scope widening. Decision: S3a (this plan, one PR: corpus, scrubber,
replay, runner `assert[]`, coverage, pr-lint) and S3b (fast-check fuzz, `package.json` + `bun.lock`). S3b is
**not planned**: its AC3 and AC4 name retired guards (marker 1) and the remaining fuzz domain, 14 regexes over
relative paths, scores Pareto 12. The orchestrator cannot file it from this plan; if the owner approves S3b,
file it as a new issue with these constraints: add the dependency with one `bun add --dev --exact fast-check`
(a resolver run, not a test), then verify `git diff --stat` touches only `package.json` and `bun.lock`, that
the lock diff adds only `fast-check` and `pure-rand`, and that the lock's `configVersion` line survives (the
precedent is a fix that restored it when `typescript` was added); CI installs with `--frozen-lockfile
--ignore-scripts`, so a lock that does not match fails CI; if the registry is unreachable or the lock diff
touches other entries, stop with needs-owner, never hand-edit the lock.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (three schemas specified above) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `touch_paths_ssot_gap` | PASS (no findings) |
| `plan_over_budget` | ADVISORY: plan exceeds max_files (24 files) and max_domains (10 domains); T7 and the docs tasks are the first cut if the PR must shrink |
