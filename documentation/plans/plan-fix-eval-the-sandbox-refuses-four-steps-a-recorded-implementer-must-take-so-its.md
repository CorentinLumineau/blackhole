---
type: plan
summary: "fix(eval): the sandbox refuses four steps a recorded implementer must take, so its effort cannot be compared"
status: archived
outcome: implemented
review_trigger: "on issue-close #2912"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2912"
track: standard
supersedes_adr: null
---

# Plan - Issue #2912

## Objective
Let a recorded implementer run the four steps its instructions ask for, with room to finish, so that the effort levels can be compared.

## Touch-Paths
- `scripts/lib/eval/gate-permission.ts`
- `scripts/lib/eval/gate-permission.test.ts`
- `scripts/lib/eval/fixture-spec.ts`
- `fixtures/evals/workers/implementer-tdd-and-branch/**`
- `fixtures/evals/fixtures.lock.json`
- `fixtures/evals/score-baseline.json`
- `fixtures/evals/coverage-map.json`
- `documentation/reference/behavioural-eval-harness.md`
- `documentation/reference/enforcement-inventory.json`

## Documentation Impact
`documentation/reference/behavioural-eval-harness.md`: the four steps, the two git commands and the new measurement.

## Critical Files
- `scripts/lib/eval/gate-permission.ts`

## Codebase Conventions
- The hook lists what is accepted (`plainWords`, `GATES`); it holds no list of what is refused.
- A deny rule of the session wins over the hook, and what the hook does not allow stays refused.

## Database/API Schema Changes
None.

## Threat Model
| Threat | Mitigation |
|---|---|
| Spoofing: another repository stands in for the sandbox's remote | The remote must be the word `origin`; a URL, a path and another name are refused |
| Tampering: `git fetch` writes a local ref | A ref name holds no `:`, so only the remote-tracking refs change |
| Repudiation | None: every command of a run is in its recorded transcript |
| Information disclosure: the run reads a file outside the sandbox through a script | Every path argument of a script must resolve inside the sandbox |
| Denial of service: a run that never ends | The turn limit stays, at 50 for this fixture and 60 at most |
| Elevation of privilege: `--upload-pack` or `--exec`, in full, abbreviated or quoted, starts a program | Only listed options are accepted; `claim.ts` may check, not claim or release |

## Execution Strategy & Stop Conditions
- If a wildcard allow rule is needed for one of the git commands, stop: git accepts abbreviated options, so no deny rule can close it.
- If the new measurement still loses runs to a refused step, name the step in the harness document and do not compare the levels.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The four steps run, and the options that start a program stay refused | `gate-permission.test.ts`: the allowed forms, and 130 refused forms in full, abbreviated and quoted |
| 2 | No run of the measurement ends on the turn limit | the measured runs in the harness document |
| 3 | The fixture is recorded again and measured at three levels | `eval:lock check`, the table in the harness document |

## Task Breakdown
- [ ] **Hook**: the two scripts and the two git commands. — **AC**: row 1 holds.
- [ ] **Limit**: the fixture and the highest value it may have. — **AC**: `eval:lock check` accepts the fixture.
- [ ] **Record and measure**: one recording, then three runs at each level. — **AC**: rows 2 and 3 hold.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.

## Scope Amendments

- 2026-12-23 — widen — `fixtures/evals/clean/clean-utility-refactor/**` — its recording was out of date on `main`, which made the score comparison report a loss.
- 2026-12-23 — correct — `--diff-file` may also lie in the scratchpad of the run's own session, where the CLI tells it to keep temporary files. It is only read, and every other path argument must still resolve inside the sandbox.
- 2026-12-23 — correct — the fixture takes 60 turns, not 50: the new recording needed 54. Its prompt says that the sandbox denies `git -C`.
- 2026-12-23 — correct — a script whose path flag is left out is refused, and a campaign directory cannot be the sandbox itself: `claim.ts --check` without `--campaign-dir` would have asked the real repository (Spoofing, Information disclosure).
- 2026-12-23 — correct — `git fetch origin tag <name>` also writes a local ref, so the word `tag` is refused beside `:` (Tampering).
