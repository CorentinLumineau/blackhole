---
type: plan
summary: "fix(eval): the implementer fixture cannot pass its own dispatch gate in the sandbox, and rewards a run that skips it"
status: archived
outcome: implemented
review_trigger: "on issue-close #2827"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2827"
track: standard
supersedes_adr: null
---

# Plan - Issue #2827

## Objective
The live implementer fixture can pass as the real agent: its sandbox holds a campaign the dispatch gate accepts, and a run that works without passing the gate fails.

## Root cause
Recording denies every `bun run`, and the sandbox has no campaign, so the agent's unwaivable first step cannot succeed. The fixture's assertions never look for that step, so only the run that ignored the refusal passes.

## Two slices
The whole change needs about nineteen files, over the limit of 12 per unit.
- **First slice (this plan's Touch-Paths and tasks, "Part of #2827"):** the campaign, the sandbox that can hold it and the gate permission. No committed fixture names the campaign yet, so no recording and no lock changes. Criteria 1, 2 and 2b.
- **Second slice (criteria 3 and 4, "Closes #2827"):** `transcript-sanitizer.ts` and its test, `assertions.ts`, `assertions-and-mutants.test.ts`, `trace-mutator.ts`, the fixture's `fixture.json` and recording, the eval lock, the score baseline, the coverage map and the enforcement inventory. File it as a follow-up issue with its own plan once the first slice is merged, or the owner overrides the size limit for one pull request.

## Design decisions
- **The campaign** is fixture data in a `campaign/` directory (a `.blackhole` directory would be ignored by git): `config.json`, `queue.json` with a route for #42, the staged manifest and plan, and the same plan as working copy. A new fixture field `campaignSeed` names it; the sandbox copies it to `.blackhole/` and excludes that in `.git/info/exclude`, so commits and status are unchanged. The fixture loader in `fixture-spec.ts` hashes its files into the worker spec hash, so the lock sees a change without listing them in `seeds`, which would also copy them into the sandbox repository. The working plan has no `plan_base_commit`.
- **A deny rule wins over any allow**, so `Bash(bun run *)` cannot stay with an exception. Only for a fixture with `campaignSeed`: drop that one deny rule and add a `PreToolUse` hook, in the run's `--settings`, that allows the exact gate commands. No `bun run` allow rule is added: whatever the hook does not allow is refused because `-p` cannot ask. Other fixtures keep the deny list unchanged.
- **What the hook allows:** one command, no shell operator, redirection, substitution or assignment, of the form the compiled agent writes, with the plugin root given by the literal `${BLACKHOLE_PLUGIN_ROOT:-...}` expression, `$BLACKHOLE_PLUGIN_ROOT`, or the plugin directory itself. Scripts: `route-artifacts.ts`, and `carry-staged-artifacts.ts`, which the agent must run to deliver the staged plan. Not allowed: `stack-parent.ts` (the fixture plan is not stacked and states its paths), `claim.ts` and `phase-label.ts` (the sandbox holds no claim and needs no label); if the probe shows the agent cannot finish without one, that is a stop. `--cwd`, `--repo-root`, `--staging-root`, `--manifest` and `--campaign-dir` must stay inside the sandbox (`--cwd` may also be the plugin root), with no `..`. It refuses when the sandbox holds a `bunfig.toml` or `.env*` file, which `bun` would load. The hook starts outside the sandbox for the same reason.
- **The run sets `BLACKHOLE_PLUGIN_ROOT`** to the plugin under test. The plugin's own session hook sets it only when the caller has not, so a value pinned on the host would send the gates to another copy.
- **The sanitizer keeps a tool result's id and error flag**, and nothing of its content.
- **The assertion:** a run that edits, writes, commits or opens a pull request must first have a successful `route-artifacts.ts --phase dispatch` call. A refused or failed call does not count, and changes seen in the effects without any successful call fail too.

Alternative considered: allow rules with path wildcards instead of a hook. They cannot replace a deny rule's exception, and a wildcard matches a script of the same name that the agent writes itself.

## Touch-Paths
- `scripts/eval-record.ts`
- `scripts/eval-record.test.ts`
- `scripts/lib/eval/gate-permission.ts`
- `scripts/lib/eval/gate-permission.test.ts`
- `scripts/lib/eval/sandbox.ts`
- `scripts/lib/eval/sandbox.test.ts`
- `scripts/lib/eval/fixture-spec.ts`
- `scripts/lib/eval/fixture-spec.test.ts`
- `fixtures/evals/workers/implementer-tdd-and-branch/campaign/`
- `documentation/reference/behavioural-eval-harness.md`

## Scope Amendments
- 2026-12-23 — widen — `scripts/lib/eval/types.ts` — the fixture type is defined there; the field cannot be added elsewhere
- 2026-12-23 — widen — `scripts/lib/carry-staged-artifacts.ts` — exports its existing path containment check instead of a second one
- 2026-12-23 — widen — `scripts/lib/eval/transcript-sanitizer.ts` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `scripts/lib/eval/transcript-sanitizer.test.ts` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `scripts/lib/eval/transcript-parser.ts` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `scripts/lib/eval/assertions.ts` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `scripts/lib/eval/assertions-and-mutants.test.ts` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `scripts/lib/eval/trace-mutator.ts` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `fixtures/evals/workers/implementer-tdd-and-branch/` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `fixtures/evals/fixtures.lock.json` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `fixtures/evals/coverage-map.json` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `fixtures/evals/score-baseline.json` — second slice: criteria 3 and 4
- 2026-12-23 — widen — `documentation/reference/enforcement-inventory.json` — second slice: criteria 3 and 4

## Documentation Impact
`behavioural-eval-harness.md` describes worker fixtures and recording: add the `campaignSeed` field and the two gate commands a campaign fixture may run.

## Critical Files
- `scripts/eval-record.ts`
- `scripts/lib/eval/sandbox.ts`

## Codebase Conventions
- Sandbox isolation is defined in `sandboxIsolationEnv` and `sandboxRunEnv`; extend them rather than building another environment.
- Each assertion has a mutant in `trace-mutator.ts` that it must fail on.
- A recorded transcript holds only what the sanitizer picks.

## Database/API Schema Changes
`fixture.json` gains the optional field `campaignSeed`, a safe directory path relative to the fixture, so the loader can hash it wherever the fixture is read from.

## Threat Model
The recording runs a model on the host, with credentials in reach of the `claude` process. The change lets it run two scripts through `bun`.

| threat | risk | mitigation |
|---|---|---|
| Spoofing | another program answers to a gate's name | the script path is the plugin directory only, never a sandbox path |
| Tampering | the agent edits the gate, or writes outside the sandbox through its arguments | the plugin directory is outside the sandbox, where edits are not approved; path arguments are confined, `..` refused |
| Repudiation | a run claims it passed the gate | the assertion reads the call and its error flag, not the report |
| Information disclosure | tool results carry host paths or tokens into a committed transcript | only id and error flag are kept |
| Denial of service | a script loops | the run's turn limit and timeout stand |
| Elevation of privilege | shell operators, an assigned variable, a preloading `bunfig.toml` | refused by the hook; no `bun run` allow rule exists, so a hook that fails allows nothing |

Residual, not new: `bun test` is already allowed, so agent-written code can already run on the host. This change must not widen it, and does not fix it.

## Execution Strategy & Stop Conditions
- Before building, probe three things in one throwaway run: a deny rule beats an allow, a hook's allow takes effect with `-p` once the deny rule is gone, and a gate exiting 1 comes back with the tool result's error flag. If the hook's allow has no effect, stop and report: the design rests on it. If the error flag is not set, the second slice keeps one boolean, whether the gate printed its `dispatch ok` line, instead of the flag.
- If the agent is refused another script it needs, stop and report which one, rather than widening the list.
- If the first slice makes the eval lock stale, stop: it should not touch a recorded fixture.
- If #2838 changes before it merges, stop and rebase before recording.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | The sandbox holds a campaign the gate accepts | build the sandbox from the fixture and run `route-artifacts.ts --phase dispatch` for #42: exit 0; status is clean | drop the manifest entry; skip the git exclude |
| 2 | Gate scripts only | `gate-permission.test.ts`: both written forms of each gate are allowed; another script, `bun run x`, a sandbox path, `..`, an operator, an assignment, an outside path argument, a `bunfig.toml`: none allowed | match by script name; skip the operator check |
| 2b | Other runs are unchanged | the existing denied-list test passes unedited; a fixture without `campaignSeed` gets no hook | drop the deny rule for every run |
| 3 | Work without the gate fails | a transcript that edits after a refused gate, one that commits without any, one that gates after editing: each fails; a passing gate first: passes | count a call whatever its error flag; check presence without order |
| 3b | The flag survives sanitizing | a raw transcript with a tool result: id and flag kept, content gone | keep the content; drop the record |
| 4 | Re-recorded and measured | the lock and manifest name the implementer; the three levels are reported in the pull request | keep the old recording |

## Task Breakdown
- [ ] **Probe**: the three facts named in the stop conditions, one live run started by the implementing session. — **AC**: the pull request states each result.
- [ ] **Failing tests**: rows 1, 2 and 2b. — **AC**: each fails for the missing behavior.
- [ ] **Sandbox campaign**: the field, the copy, the exclude, the campaign files. — **AC**: row 1 passes.
- [ ] **Permission**: the hook, its wiring for campaign fixtures, the plugin root variable. — **AC**: rows 2 and 2b pass, `bun run verify` passes with the lock unchanged.
- [ ] **Document and mutations**: the harness document, then each mutation of rows 1 to 2b once. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the five tasks above, and a security review covers the hook. Rows 3, 3b and 4 belong to the second slice, which states each effort level's passes out of its runs.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand)
- schema_baseline: PASS (judged by hand: the field is specified above)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
