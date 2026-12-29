---
type: plan
summary: "fix(hygiene): a fork pull request by an untrusted account keeps a stale claim from being released"
status: archived
outcome: implemented
review_trigger: "on issue-close #3920"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3920"
track: standard
supersedes_adr: null
related: []
adopted_pr: 3966
---

# Plan - Issue #3920

Retroactive plan: it describes the diff of pull request #3966, which was open before this plan was written. The threat screen answers yes to its first question (the rights of a pull request's author decide whether it holds a claim), so the plan is on the standard track. Forge sync and the claim already ignore an outside pull request (#3259); backlog hygiene is the caller that was left.

## Objective
An open fork pull request by an account without access no longer keeps an expired claim held in backlog hygiene, and one by a trusted fork author still does.

## Touch-Paths
- `scripts/backlog-hygiene.ts`
- `scripts/backlog-hygiene.test.ts`
- `scripts/lib/backlog-hygiene.ts`
- `scripts/lib/backlog-hygiene.test.ts`
- `scripts/lib/forge-adapter/types.ts`
- `src/references/trusted-authors.md`
- `src/references/forge-sync.md`

The generated copies follow from `bun run build` and are committed with it.

## Documentation Impact
- `src/references/forge-sync.md`: the release rule of backlog hygiene says that an outside pull request does not count.
- `src/references/trusted-authors.md`: its last sentence names the callers that ignore an outside pull request; hygiene joins them.

## Critical Files
- `scripts/lib/backlog-hygiene.ts`

## Codebase Conventions
- `isOutsidePr` in `scripts/lib/author-trust.ts` is the one test for an outside pull request; `withAssociations` is the one reader of an author's rights where the forge row leaves them out.
- A list that may be cut off changes no label (`prLimit`), so the count is taken before any row is dropped.

## Database/API Schema Changes
- None. `FindStaleClaimsInput` and `PlanStateLabelsInput` get one optional field, `trusted`.

## Threat Model
| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | An account without access opens a fork pull request that says `Closes #N` and is taken for the worker of issue N | Medium | `isOutsidePr` drops it before the link check and the activity check | Mitigated |
| Tampering | Pull request text reaches a command or a prompt | Low | Hygiene matches issue numbers in the body and prints none of it | Mitigated |
| Repudiation | A claim is released and nobody sees why | Low | The release goes through the same report as every expired claim | Mitigated |
| Information disclosure | None: one more read of public author rights | Low | The answer is used in memory only | Mitigated |
| Denial of service | One outside pull request keeps an issue out of work for as long as it stays open | Medium | This change | Mitigated |
| Denial of service | The rights of a trusted fork author cannot be read, so the pull request counts as outside and its expired claim is released | Low | Read twice; a pull request whose author stays unread keeps the claim (`mayHoldClaim`) | Mitigated |
| Elevation of privilege | A fork author gains trust by what the pull request says | Low | Trust comes from the forge's association or the campaign config, never from the text | Mitigated |

## Design Decisions
- **Drop the rows before the checks**, as forge sync does, instead of testing inside each check.
- **The truncation count keeps all open rows**, so outside pull requests cannot hide that the list was cut off.
- **A failed read keeps the claim.** Releasing is the step that loses work, so it needs a known author.
- **Read the missing associations for open fork pull requests only**; the others are never judged.

## Acceptance Criteria
- [ ] AC1: a fork pull request by an account without access that says `Closes #N` does not hold an expired claim on issue N - test: `scripts/lib/backlog-hygiene.test.ts`
- [ ] AC2: one by a trusted fork author still holds it - test: `scripts/lib/backlog-hygiene.test.ts`

## Execution Strategy & Stop Conditions
- One worktree, one implementer. `scripts/lib/author-trust.ts` does not change; a change that needs it stops here, because the claim and forge sync read it too.
- A campaign without fork pull requests must see the same report as before.

## Task Breakdown
- [ ] **T1 Filter** - `findStaleOwnClaims` and `planStateLabels` drop outside pull requests. - **AC**: AC1, AC2.
- [ ] **T2 Rights** - read the missing associations of open fork pull requests in both runs. - **AC**: AC2.
- [ ] **T3 Build** - the generated copies. - **AC**: no drift.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI and an independent security review found no open blocker.
