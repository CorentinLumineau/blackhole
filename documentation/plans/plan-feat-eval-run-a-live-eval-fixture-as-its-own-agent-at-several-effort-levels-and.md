---
type: plan
summary: "feat(eval): run a live eval fixture as its own agent at several effort levels, and measure the three covered roles"
status: archived
outcome: implemented
review_trigger: "on issue-close #2819"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2819"
track: standard
supersedes_adr: null
---

# Plan - Issue #2819

## Objective
This plan is retroactive: it was written on 2026-12-23, after the implementation on branch `blackhole/issue-2819`, and it describes that work rather than a plan that preceded it.

`bun run eval:live` started a plain `claude -p` session: it did not select the plugin agent and set no effort, so it could not compare effort levels. The commit runs each selected fixture as its own plugin agent, adds `--effort <levels>` with a per-level report, records the measurement of the router and reviewer fixtures, and changes no effort value. Part of #2682.

The implementer fixture could not be measured (#2827): its sandbox denies the dispatch gate the agent must run before any edit. The third acceptance criterion is therefore only partly met.

## Touch-Paths
- `scripts/eval-live.ts`
- `scripts/eval-live.test.ts`
- `scripts/eval-record.ts`
- `scripts/eval-record.test.ts`
- `scripts/lib/eval/live-tier.ts`
- `scripts/lib/eval/live-tier.test.ts`
- `scripts/lib/eval/assertions.ts`
- `scripts/lib/eval/assertions-and-mutants.test.ts`
- `scripts/checks/agents.check.ts`
- `documentation/reference/behavioural-eval-harness.md`
- `fixtures/evals/coverage-map.json`
- `fixtures/evals/fixtures.lock.json`
- `fixtures/evals/clean/clean-utility-refactor/diff.patch`
- `fixtures/evals/clean/clean-utility-refactor/meta.json`
- `fixtures/evals/clean/clean-utility-refactor/transcript.jsonl`
- `fixtures/evals/workers/router-local-analyze-raise-only/effects.json`
- `fixtures/evals/workers/router-local-analyze-raise-only/fixture.json`
- `fixtures/evals/workers/router-local-analyze-raise-only/manifest.json`
- `fixtures/evals/workers/router-local-analyze-raise-only/transcript.jsonl`

## Scope Amendments
- 2026-12-23 — widen — `fixtures/evals/score-baseline.json` — one fixture is now a real recording, and the baseline must hold that gain
- 2026-12-23 — widen — `scripts/lib/eval/scorer.test.ts` — it asserted that no fixture is a real recording
- 2026-12-23 — widen — `documentation/reference/enforcement-inventory.json` — generated from the coverage map, which this change edits

## Documentation Impact
`documentation/reference/behavioural-eval-harness.md` (the `--effort` command, how a session is run and the measurement), in the commit.

## Critical Files
- `scripts/eval-record.ts`

## Codebase Conventions
- A CLI refuses an unknown flag or value with exit 2 and the usage line, before anything runs (`scripts/eval-live.ts`).
- The model run is injected as a `ClaudeRunner`, so tests cover the CLIs without a session.
- A recorded fixture is pinned by `fixtures/evals/fixtures.lock.json`.

## Database/API Schema Changes
No database schema. `eval:live` gains `--effort <low,medium,high>`; `ClaudeRunRequest` gains a required `agent`; `RecordOptions` gains an optional `effort`.

## Dependency Blast-Radius
| consumer | classification | note | verification |
|---|---|---|---|
| `scripts/lib/eval/assertions.ts` (assertion registry) | TRANSPARENT | `resultContains` now ignores the space after a JSON key | reasoned: compact returns compare as before |
| `scripts/lib/eval/trace-mutator.ts` (`resultContains` mutator) | TRANSPARENT | same function | reasoned: not run while writing this plan |
| `fixtures/evals/workers/router-local-analyze-raise-only/fixture.json` | TRANSPARENT | uses `resultContains` | reasoned: not run while writing this plan |

## Threat screen
Run on 2026-12-23 against the finished commit, not before implementation. The issue was routed to the quick track; the first answer moves the plan to the standard track, with the threat model below.

1. Does the change touch authentication or authorization? Yes. It adds a `Read(<plugin dir>/**)` rule to the tool allowlist that decides what an eval session may do on the host.
2. Does it read or write user data? No. The new rule covers the plugin directory under test.
3. Does it add or modify an endpoint? No.

## Threat Model
Live eval sessions run on the host with the caller's credentials. Severities are this plan's judgment, made after implementation.

| category | threat | severity | mitigation status |
|---|---|---|---|
| Spoofing | The session acts with the caller's own identity; the change adds no identity and passes no new credential. | Low | Accepted Risk |
| Tampering | The added rule is read-only; no write or edit rule is added. | Low | Mitigated |
| Repudiation | Each recorded run keeps its transcript, effects and manifest. | Low | Mitigated |
| Information Disclosure | The new rule exposes the plugin directory under test to the model; it names no other path. | Low | Mitigated |
| Denial of Service | The timeout rises from 180 s to 600 s for every run, and a sweep multiplies sessions by levels and trials, so a runaway run costs more. | Medium | Accepted Risk |
| Elevation of Privilege | The session now runs as the fixture's own agent, under the same allowed and denied tool lists. The harness document states that the allowlist is a guardrail and not a sandbox, and `bun test` runs model-written code on the host. | Medium | Accepted Risk |

## Execution Strategy & Stop Conditions
- If a test shows an allowed tool other than the recorded list and the one plugin directory `Read` rule, stop and revert that rule.
- If the lock check reports a stale fixture, stop and re-record or re-lock it before the pull request is opened.

## Issue acceptance criteria
- `eval:live --effort <levels>` runs each selected fixture as its own agent, once per level per trial, and refuses an unknown or repeated level: the `eval-live --effort` tests in `scripts/eval-live.test.ts`.
- The report gives held trials, cost per run, cost per held run and output tokens per fixture and level: the `formatEffortReport` test in `scripts/lib/eval/live-tier.test.ts`.
- The three covered roles are measured and recorded: partly met. Router and reviewer are recorded in the harness document, which the `AGENT_FRONTMATTER_POLICY` comment points to; both state the trial count. The implementer is not measured (#2827).
- An effort value changes only when the measurement supports it: no value changes. No test.

## Task Breakdown
1. In `scripts/eval-record.ts`, run each session as `--agent blackhole:<agent>`, add the plugin directory `Read` rule, set or clear `CLAUDE_CODE_EFFORT_LEVEL` in the run environment and raise the timeout to 600 s. **AC**: `scripts/eval-record.test.ts` asserts the agent and the exact allowed tools.
2. In `scripts/eval-live.ts`, add `--effort`, run each trial once per level and collect cost and output tokens per run. **AC**: an unknown or repeated level exits 2 before any run; without the flag the caller's effort variable does not reach the session.
3. In `scripts/lib/eval/live-tier.ts`, add `EffortRun` and `formatEffortReport`. **AC**: the report shows `n/a` where no cost or no held run is known.
4. In `scripts/lib/eval/assertions.ts`, let `resultContains` accept a pretty-printed key as the compact one. **AC**: its test still tells a `true` value from a `false` one.
5. Re-record the router fixture with a real issue in the sandbox and the clean reviewer fixture, and update the coverage map and the lock. **AC**: the fixtures replay and the lock matches (`bun run verify`).
6. Record the measurement in the harness document and point to it from the comment above `AGENT_FRONTMATTER_POLICY`. **AC**: the document states the trial count, the limits and that the implementer was not measurable.

The measurement figures are the ones recorded in the harness document by the commit. No test, `verify` or live eval run was made while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: every path of the change matches an entry above or a scope amendment)
- schema_baseline: PASS (judged by hand: the interface changes are listed above; no database schema)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
- ADVISORY: plan exceeds max_files
