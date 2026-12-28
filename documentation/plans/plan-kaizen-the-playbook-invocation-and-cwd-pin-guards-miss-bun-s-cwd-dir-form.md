---
type: plan
summary: "The guards that read documented script calls accept Bun's --cwd=<dir> form through one shared clause, and the checks count lines with one shared helper"
status: archived
outcome: implemented
review_trigger: "on issue-close #3903"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3903"
track: standard
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3903

One pull request for two issues of one initiative milestone (M6 of `ready-backlog`): #3903 (lead) and #3906. The third issue of the milestone, #3907, ships alone: the three together need 14 files where a milestone may have 12, and #3907 shares no file with these two.

## Objective
A documented script call written with `--cwd=<dir>` is judged by every guard as the same call with `--cwd <dir>`, from one definition of that clause. Every check that turns a match offset into a line number does it with one helper.

## Root cause
- #3903: `INVOCATION_RE` in `scripts/lib/script-invocations.ts` learned the `=` form, so the build bundles and rewrites such a call. The guards each carry their own copy of the clause, which still wants white space after `--cwd`. The copies also differ in the values they take: two lack the double-quoted form, two lack the backticked form.
- #3906: no shared helper existed, so each check wrote `content.slice(0, offset).split('\n').length` again, and `test-hygiene.check.ts` wrote a private loop.

## Touch-Paths
- `scripts/lib/script-invocations.ts`
- `scripts/lib/script-usage-parse.ts`
- `scripts/lib/check-common.ts`
- `scripts/lib/check-common.test.ts`
- `scripts/checks/playbook-invocation.check.ts`
- `scripts/checks/cwd-pin-guard.check.ts`
- `scripts/checks/consumer-release-imposition.check.ts`
- `scripts/checks/gate-resolution-citation.check.ts`
- `scripts/checks/git-network-guard.check.ts`
- `scripts/checks/read-json-file.check.ts`
- `scripts/checks/test-hygiene.check.ts`
- `scripts/verify.cwd-clause.test.ts`

The shipped copies of the first and the third file (Cursor tree and the two plugin trees) follow from the build and are committed with it.

Not touched: `scripts/lib/cited-paths.ts` (it reads both forms already; it scans a command word by word with the quotes taken off, so a value there never starts with a dash, and a second use of the separator in the same pattern excludes `--cwd` from the other flags. It keeps its own text), `scripts/lib/eval/gate-permission.ts` and `scripts/lib/eval/shell-command-analysis.ts` (they judge a command an eval session runs, not a documented call, and refuse the `=` form, which is the safe side), `scripts/checks/control-char.check.ts` (it counts lines while it scans bytes and has no offset to convert), `scripts/lib/improvement-loop/ledger.ts` (it numbers appended lines).

## Documentation Impact
None: no documented command, option or rule changes. The V-code rows of these checks describe what they forbid and stay true.

## Critical Files
- `scripts/lib/script-invocations.ts`
- `scripts/lib/check-common.ts`

## Codebase Conventions
- Shared helpers of the checks live in `scripts/lib/check-common.ts`, which imports no `*.check.ts` module.
- A pattern built from parts uses `String.raw` and `new RegExp`, as `aliasRegex` and `invocationRegex` do.
- A shipped script has byte-identical copies in `.cursor/scripts/`, `plugins/blackhole/scripts/` and `plugins/blackhole-claude/scripts/`.

## Database/API Schema Changes
None.

## Design decisions
- **One clause, in `script-invocations.ts`**, beside `INVOCATION_RE`, which decides what a call is:
  - `CWD_FLAG`, the source text of the option name and its separator: `--cwd(?:=|\s+)`.
  - `CWD_CLAUSE`, `CWD_FLAG` and a value: `<...>`, a backticked text, a double-quoted text, or a run of non-space characters. It is a non-capturing source string with no white space around it, so each pattern keeps its own spacing and its own captures.
- **Users of `CWD_CLAUSE`**: `INVOCATION_RE`; in `playbook-invocation.check.ts` the alias, script-call, script-span and hardcoded-root patterns; `FORBIDDEN_RELEASE_RE`; and `CALL` in `script-usage-parse.ts`, which the issue does not list but which V-SCRIPTCALL-01 reads calls with.
- **`PLACEHOLDER_CWD_RE` uses `CWD_FLAG` only**: it looks at the start of the value and not at the whole value.
- **Values become the union of the copies.** The added forms let a guard read a call that it skipped before; T2 shows on the tracked markdown that no present line is read in another way.
- **`findMissingCwdPin` looks for a call without a pin and needs no clause**: nothing stands between `bun run` and the script. Its local `CWD_CLAUSE` goes away. With a clause it read only the first call of a line, so a pinned call hid one without a pin after it.
- **`lineNumberAt(text, offset)` in `check-common.ts`**: 1-based, the loop over `charCodeAt` moved from `test-hygiene.check.ts`, because it copies no text. A CRLF ending counts once, since only `\n` is counted.

## Issues
### #3903
- #3903.1: the alias, unguarded-substitution, forge-text, hardcoded-root, plugin-root placeholder, release-imposition and script-usage guards give the same finding for `--cwd=<dir>` as for `--cwd <dir>`, with one case per guard, and `findMissingCwdPin` reads both as pinned - test: `scripts/verify.cwd-clause.test.ts::reads --cwd=<dir> as it reads --cwd <dir>`
- #3903.2: the guards share one clause: no pattern in `scripts/checks/*.check.ts` or in `scripts/lib/script-usage-parse.ts` spells it out (`scripts/lib/cited-paths.ts` is exempt, for the reason under Touch-Paths) - test: `scripts/verify.cwd-clause.test.ts::no guard spells the clause out`

### #3906
- #3906.1: one helper in `scripts/lib/check-common.ts` returns the line number of an offset, and no check counts the line breaks before an offset by hand; `scripts/checks/control-char.check.ts` is the one exempt counter, because it has no offset - test: `scripts/lib/check-common.test.ts::no check converts an offset by hand`
- #3906.2: the helper is right for an offset on the first line, on a later line and after a CRLF ending - test: `scripts/lib/check-common.test.ts::lineNumberAt`

## Group Size
- loc: 190
- files: 12
- domains: 1

## Task Breakdown
- [ ] **T1 Failing tests for #3903** - `verify.cwd-clause.test.ts`, three tables and one scan:
  - *Form*: one row per guard (alias, unguarded substitution, forge text, hardcoded root, plugin-root placeholder, release imposition, script usage), the same line once with `--cwd /r` and once with `--cwd=/r`; both give the same non-empty result. On the base commit each `=` line gives an empty result.
  - *Pinned*: a `scripts/plan-quality-gate.ts` call with `--cwd=/r` gives no `findMissingCwdPin` finding. This row is green on the base commit and stays green. A call without a pin after a pinned one on the same line gives one; it is red on the base commit for `--cwd /r`.
  - *Value*: the values the guards did not all read, with a space in them so that a run of non-space characters cannot stand in: `"a b"` through release imposition, and a backticked `git rev-parse --show-toplevel` through forge text and script usage, each with a white space and with `=`. On the base commit all fail. The double-quoted value through `findMissingCwdPin` gives no finding before and after, so it has no row.
  - *Scan*: the text of each `scripts/checks/*.check.ts` and of `scripts/lib/script-usage-parse.ts` has no match of `/--cwd(?:\\s| ?\(\?:)/`: the option name followed by the two characters `\s`, or by a group. Prose such as `--cwd <dir>` does not match. On the base commit it names the three checks and the parser.
  - **AC**: exactly the rows named above fail on the base commit.
- [ ] **T2 Clause** - add `CWD_FLAG` and `CWD_CLAUSE`, build the patterns from them. - **AC**: #3903.1 and #3903.2; the tracked markdown gives the same findings and the same script calls as before.
- [ ] **T3 Helper with its tests** - `lineNumberAt` in `check-common.ts`; one test for the three offsets; one scan of `scripts/checks/*.check.ts` for the two ways to count by hand that exist today, `.slice(0, <offset>).split('\n').length` and a comparison with the newline code (`=== 10` or `=== 0x0a`), with `control-char.check.ts` as the only exempt file. - **AC**: #3906.2; on the base commit the scan names the five checks of T4.
- [ ] **T4 Use the helper** - `gate-resolution-citation`, `git-network-guard`, `playbook-invocation` (two places), `read-json-file`, `test-hygiene` (its private function goes away). - **AC**: #3906.1; every check reports the same lines as before.
- [ ] **T5 Shipped copies** - copy the two changed library files to their three shipped places. - **AC**: the build check in CI reports no difference.

## Execution Strategy & Stop Conditions
- One worktree, one implementer; one commit per issue with its number in the subject, shipped copies in the commit of the file they copy.
- No test runs on the workstation: CI runs them. A read-only comparison of old and new patterns over the tracked markdown is allowed.
- Stop and report when a pattern reads a tracked line differently than before, or when a guard needs a change to its finding text.

## Rollback
Revert the pull request. No state or configuration depends on it.

## Sprint Contract
Done when CI is green on the head and an independent review found no open blocker.

## Plan Critic Results

- Audit 1: completed, 3 findings
- Audit 2: completed, 1 finding

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | comprehension | major | Issues, #3903.2 / Touch-Paths, Not touched | The criterion cannot hold as written. The reason given (a narrower value pattern) justifies not using CWD_CLAUSE, but not spelling out the separator that CWD_FLAG exists to hold. The issue AC says "the clause is written once and shared by the patterns". Either use CWD_FLAG there (a 13th file, over the 12-file milestone limit the plan cites) or state the exemption in #3903.2 and in the scan scope. | Plan: "the clause is written once; no file under `scripts/checks/` and no other pattern of a documented call spells it out". `scripts/lib/cited-paths.ts:55` (RUN_SCRIPT_RE, which reads backticked documented commands) spells `--cwd(?:=\|\s+)(?:<[^>]+>\|[^\s<-]\S*)` and `-cwd[=\s]`. The plan lists that file as not touched. | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Task Breakdown, T1 and T3 | Neither scan has a match rule. The implementer must decide how to tell a pattern from a comment or message, and which forms count as counting by hand. A rule that only matches slice plus split would miss the loop form at `test-hygiene.check.ts:54-61`. #3906.1 also narrows the issue's "no check counts line breaks by hand" to offsets, so the exempt counters should be named. | T1: "a scan ... for a `--cwd` followed by white space or `=` syntax inside a pattern". T3: "and the scan of `scripts/checks/*.check.ts`". Prose such as `scripts/checks/cwd-pin-guard.check.ts:11`, `scripts/checks/playbook-invocation.check.ts:29` and `scripts/lib/script-usage-parse.ts:224` keeps `--cwd` text after the fix, while `script-usage-parse.ts:133` uses a literal space inside the regex. `scripts/checks/control-char.check.ts:98` and `write-json-atomic.check.ts:54` count lines legitimately. | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Task Breakdown, T1 | Those rows are green on base, so the AC cannot be met. They also leave the planned behaviour change untested: the value union adds the quoted form to `consumer-release-imposition.check.ts:14`, and the backticked form to `playbook-invocation.check.ts:101` and `script-usage-parse.ts:133`. The value rows should run through those guards (and through cwd-pin for the quoted form). | T1 runs "the values `<dir with spaces>`, `"quoted text"` and a backticked text in both forms through `INVOCATION_RE`", and its AC says "on the base commit every row but the one of `findMissingCwdPin` fails". `scripts/lib/script-invocations.ts:9` already accepts `=` and all of these value forms on the base commit. | resolved: the plan was revised for it, and audit 2 read the new version |
| 2 | comprehension | nit | Root cause | Only the count in the description is wrong. T1's Value rows already test the backticked value through both forge text and script usage, so the build is unaffected. | The plan says "two lack the double-quoted form, one lacks the backticked form". Two patterns lack the backticked form: SCRIPT_SPAN_RE (scripts/checks/playbook-invocation.check.ts:101) and CALL (scripts/lib/script-usage-parse.ts:133). Two lack the double-quoted form: scripts/checks/cwd-pin-guard.check.ts:25 and scripts/checks/consumer-release-imposition.check.ts:14. | not-worth: nit: never holds a plan |
