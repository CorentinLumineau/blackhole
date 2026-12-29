---
type: plan
summary: "A run pinned to a checkout keeps its pin across a resume, and a script missing from the plugin root is reported with that root"
status: archived
outcome: implemented
review_trigger: "on issue-close #3968"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3968"
track: standard
supersedes_adr: null
related:
  - documentation/decisions/ADR-149-a-pinned-plugin-root-survives-a-resume.md
adopted_pr: null
---

# Plan - Issue #3968

## Objective
A sub-agent of a run that is pinned to a checkout runs that checkout's scripts. When the root lacks a script, the error names the root and the script.

## Root cause
- The SessionStart hook writes no export when `BLACKHOLE_PLUGIN_ROOT` is set. An export that an earlier start left in the session's env file then wins over the pin.
- 30 calls in the compiled `.claude` playbooks give Bun a relative script path, and Bun prints the path as written.

## Touch-Paths
- `scripts/lib/build/claude-plugin-runtime.ts`
- `scripts/lib/build/claude-plugin-runtime.test.ts`
- `scripts/lib/build/session-start-export.test.ts`
- `scripts/lib/build/plugin-runtime.ts`
- `scripts/lib/build/targets.ts`
- `scripts/lib/script-invocations.ts`
- `scripts/lib/doctor/harness-checks.ts`
- `scripts/doctor.test.ts`
- `src/references/blackhole-protocol.md`
- `src/references/phase-catchup.md`
- `README.md`

The compiled copies of these files follow the build.

## Documentation Impact
- `README.md`: how to pin a checkout.
- `src/references/phase-catchup.md`: the same for a scheduled run.
- `src/references/blackhole-protocol.md`: what to do when a script is missing under the root.
- A decision record, ADR-149.

## Codebase Conventions
- `PLUGIN_ROOT_SHELL_EXPR` is the one text of the root and its failure message; the new rewrite uses it.
- A rewrite of a compiled tree goes through `rewritableFiles`; `rewriteDir` is the shared walk.
- The patterns of a script call are in `scripts/lib/script-invocations.ts`; the doctor reads them from there.

## Approach
Option A of the design note, approved in PD-10:
1. The hook writes the pin when there is one, else the installed root.
2. The build writes the root into the script path of the 30 calls of the `.claude` tree. The root stays in double quotes. `--cwd` stays too.
3. `D-SCRIPTS-01` counts the new form.
4. Three documents say how to pin and what a missing script means.

## Threat Model
| Category | Threat | Severity | Status |
|---|---|---|---|
| Spoofing | A look-alike repository or a pull request branch claims to be the pinned checkout | High | Mitigated: the hook and the build never derive the root from the working directory, the branch, the origin or the package name. A committed settings file is the row on elevation |
| Tampering | A root with quotes, `$` or backticks changes the shell line of the env file | Medium | Mitigated: the value is written in single quotes with the existing escape, and a test sources it |
| Repudiation | A run uses an old script and nobody can tell which root it had | Medium | Mitigated for a missing script: the error names the root. Accepted Risk for an old script that still exists |
| Information Disclosure | The error shows a local path | Low | Accepted Risk: it is printed on the same machine, and a comment on the forge already has to leave out local paths |
| Denial of Service | A pin to a directory that does not exist stops every call | Low | Mitigated: each call fails with the path it tried |
| Elevation of Privilege | A committed `.claude/settings.json` sets the root to a hostile directory | Low | Accepted Risk. Low because it gives an attacker nothing new: in a folder the user has trusted, the same file can declare a hook that runs any command. One thing changes: a root that such a file sets after an earlier start now wins over the older export, as a pin does. The README says that the file wins and that a pin runs the code of the directory it names |

## Acceptance Criteria
- #3968.1: a sub-agent in a pinned slot runs the pinned checkout's scripts, not the installed cache's - test: `scripts/lib/build/session-start-export.test.ts::a pinned root is exported in silence and wins over the export of an earlier start`
- #3968.2: when the root lacks a script, the message names the root and the script - test: `scripts/lib/build/claude-plugin-runtime.test.ts::a script that the root lacks fails with the root in the message, and no copy of the working directory runs`
- #3968.3 (condition of the approval): the root stays quoted in the rewritten calls and a root with a space works - test: the same test, whose root is `old root`

## Execution Strategy
- Stop when the build changes a tree of another tool: only `.claude` gets the new form.
- Stop when a check no longer sees a script that it saw before; compare the list of scripts before and after.

## Task Breakdown
- [ ] **T1 Failing tests** - **AC**: the pin test and the missing-script test fail on the base commit.
- [ ] **T2 Hook** - **AC**: #3968.1.
- [ ] **T3 Build and doctor** - **AC**: #3968.2 and #3968.3; the doctor counts the same scripts as before.
- [ ] **T4 Documents** - **AC**: README, `phase-catchup.md`, `blackhole-protocol.md` and ADR-149 say the same thing.

## Rollback
Revert the pull request. It adds no state.

## Sprint Contract
Done when CI is green on the head and an independent security-mode review found no open blocker. zsh and macOS stay unproven until the first pinned run on the Mac mini.
