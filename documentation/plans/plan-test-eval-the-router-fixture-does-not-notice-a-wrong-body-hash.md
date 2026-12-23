---
type: plan
summary: "test(eval): the router fixture does not notice a wrong body_hash"
status: archived
outcome: implemented
review_trigger: "on issue-close #2846"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2846"
track: standard
supersedes_adr: null
---

# Plan - Issue #2846

## Objective
The live router fixture fails on a wrong `route.body_hash`, and an eval session can compute the hash with the plugin's own script, and with nothing wider.

## Order
This builds on the first slice of #2827, which adds the `PreToolUse` hook, its wiring in the recorder and the plugin root variable. Land that first, in its own pull request. Both this issue and the second slice of #2827 rewrite the eval lock, so the two must not be built in the same wave.

## Root cause
Recording denies every `bun run`, so the router computes the hash by other means, and the fixture asserts nothing about `body_hash`.

## Design decisions
- **The trigger** is a new optional fixture field, `pluginScripts`, whose only accepted value is `compute-body-hash.ts`. A fixture that names it gets the hook, and the `Bash(bun run *)` deny rule is dropped for that run only, as for `campaignSeed`. This amends the first slice's criterion 2b: a fixture with neither field is unchanged. The hook allows the union of what the two fields name, so a campaign fixture cannot hash and the router cannot run a gate.
- **The one permitted command** is a pipe of exactly two commands. Left: `gh issue view <digits> --json <field list>`, no other flag. Right: `bun run` followed directly by the plugin directory's `scripts/compute-body-hash.ts`, the plugin root written in any of the forms the first slice accepts, optionally preceded by the single assignment `BLACKHOLE_PLUGIN_ROOT=<the plugin directory>`, which repeats the value the run already has. No argument after the script.
- **Not permitted**: a typed payload (`echo`, `printf`, a heredoc). The script reads the issue as the forge returns it, so nothing is retyped, which is how a newline gets added.
- **The recipe agents read** in `queue-dag.md` is `bun run scripts/compute-body-hash.ts`, a path that exists only in this repository; in a sandbox it is a path the agent can write. It becomes the piped form with the plugin root, with the `gh` call named as the GitHub variant and the standard input contract kept for other forges.
- **The assertion** is one more `resultContains` under the row `V-SEC-09`, the fixture's only row, with the bare digest `789273cf42c471dedde602089e1ef4ee19e58871d481e843062a8abbbc87966f` (`computeBodyHash` of the fixture's issue). No new assertion, mutant or V-code. A wrong hash then fails under a security row; the alternative, a new V-code for one fixture, costs a row, a coverage entry and an inventory entry.
- **`router.md` changes only on evidence**: after the permission works and the router is measured at `low`.

## Touch-Paths
- `scripts/eval-record.ts`
- `scripts/eval-record.test.ts`
- `scripts/lib/eval/gate-permission.ts`
- `scripts/lib/eval/gate-permission.test.ts`
- `scripts/lib/eval/fixture-spec.ts`
- `scripts/lib/eval/fixture-spec.test.ts`
- `fixtures/evals/workers/router-local-analyze-raise-only/`
- `fixtures/evals/fixtures.lock.json`
- `documentation/reference/behavioural-eval-harness.md`
- `src/references/queue-dag.md`
- `src/agents/router.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

The router agent file is conditional on the measurement.

## Documentation Impact
The harness document: the `pluginScripts` field and the one command it permits. The `body_hash` recipe in `queue-dag.md`.

## Critical Files
- `scripts/eval-record.ts`
- `scripts/lib/body-hash.ts`

## Codebase Conventions
- The hook module of the first slice is the only place that decides what a recorded run may execute through `bun`.
- A recorded transcript holds only what the sanitizer picks.
- The lock hashes `fixture.json` and the composed agent file, so a change to either needs a new recording.

## Database/API Schema Changes
`fixture.json` gains the optional field `pluginScripts`, a list from a closed set.

## Threat Model
The recording runs a model on the host. The script only parses JSON and prints a digest; the surface is the command around it.

| threat | risk | mitigation |
|---|---|---|
| Spoofing | a sandbox file answers to the script's name | only the plugin directory path is allowed; a relative path is refused |
| Tampering | a second pipe, redirection or substitution writes or runs something | the whole command must match the two-command form |
| Repudiation | the model claims a hash it did not compute | the assertion compares the digest itself |
| Information disclosure | another program's output is fed to the script, or the result carries host data | the left side is `gh issue view` against the fake forge only; the script prints a digest |
| Denial of service | the script waits on input | the pipe closes; the run's timeout stands |
| Elevation of privilege | another `bun` flag, a preloading `bunfig.toml`, an assigned variable | no flag between `run` and the script; refused when the sandbox holds a `bunfig.toml`; one assignment with one fixed value |

## Execution Strategy & Stop Conditions
- Probe first: if a hook's allow does not take effect on a piped command with `-p`, stop and report; the design rests on it.
- If the router writes a form the hook refuses, halt and report the exact command; do not widen the grammar to fit it.
- If the recorded run's digest differs while the script did run, stop: either the fake forge or the script is wrong, not the router.
- If the first slice of #2827 is not on the target branch, stop.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | The session may run the script of the plugin under test, nothing wider | allowed: the piped form, with and without the assignment. Refused: another left command, `echo` or heredoc input, a second pipe, a substitution, a redirection, a relative or sandbox script path, a flag before the script, an argument after it, another assignment or value, a `bunfig.toml`, a fixture without the field | match the script by name; accept any left side |
| 2 | The fixture asserts the right hash and is recorded again | the digest of the title and body with a trailing newline, placed in a transcript, fails the assertions; the right one passes | remove the new assertion |
| 3 | Measured at `low`, and `router.md` fixed if needed | three runs: `bun run eval:live -- --fixtures router-local-analyze-raise-only --effort low --k 3` | none: a measurement, reported in the pull request |

## Task Breakdown
- [ ] **Permission**: red tests for row 1, then the field, the hook branch and the recorder wiring. — **AC**: `bun test scripts/lib/eval/gate-permission.test.ts scripts/eval-record.test.ts scripts/lib/eval/fixture-spec.test.ts` passes.
- [ ] **Recipe and document**: `queue-dag.md`, the harness document, the build. — **AC**: `bun run verify` reports no new failure.
- [ ] **Measure**: one probe run, then three at `low`, with the assertion in place. — **AC**: the pull request states the passes out of three and the command each run used.
- [ ] **Router, only if a hash is still wrong**: name the piped command in `router.md`, then measure again. — **AC**: three new runs are reported; the file stays within its line budget of 323.
- [ ] **Record**: once, after the last change to the agent file and the fixture. — **AC**: `bun run eval:lock` and `bun run eval:replay` pass, and the recorded report holds the digest.

## Sprint Contract
Done means the five tasks above, and a security review covers the hook change.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand)
- schema_baseline: PASS (judged by hand: the field is specified above)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)

## Scope Amendments

- 2026-12-23 — widen — `scripts/lib/eval/types.ts` — the new fixture field is declared where the fixture type lives.
- 2026-12-23 — widen — `scripts/eval-live.test.ts` — its fake router runs this fixture, which now asserts the digest.
