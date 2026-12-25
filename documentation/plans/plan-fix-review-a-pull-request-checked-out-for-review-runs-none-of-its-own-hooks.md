---
type: plan
summary: "A pull request checked out for review runs none of its own hooks"
status: archived
outcome: implemented
review_trigger: "on issue-close #3215"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3215"
track: standard
supersedes_adr: null
---

# Plan - Issue #3215

## Objective
Checking out the head of a pull request to read or repair it runs no hook file of that pull request.

## Touch-Paths
- `scripts/review-worktree.ts`, `scripts/review-worktree.test.ts` (new)
- `src/agents/reviewer.md`, `src/references/phase-review.md`, `src/references/merge-conflict-protocol.md`, `src/references/gate-modules/11-promote-review-artifact.md`
- `scripts/checks/worker-git-safety.check.ts`, `scripts/verify.worker-git-safety.test.ts`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The four texts that open such a checkout name the one command that does it.

## Root cause
Git resolves a relative `core.hooksPath` against the checkout it runs in. A plain `git worktree add` of a pull request therefore finds the hooks that the pull request brings, and runs them during the checkout itself.

- **Chosen**: one script that creates the checkout with hooks off and writes the same setting into the config of that worktree only.
- **Rejected**: tell the agent to pass `-c core.hooksPath` to each command. One forgotten flag runs the hook.
- **Rejected**: a shared clone with its own config. It has no remote, credentials or branches of the project, which the conflict worker needs for its push.
- **Harder alternative**: read a pull request only through the forge, with no checkout. The conflict worker and the plan carry write commits, so they need one.

## Codebase Conventions
- Scripts take named flags through `parseFlags`, exit 0, 1 or 2, and run git through `defaultGit`, which clears inherited `GIT_*` variables.
- The implement checklist already turns on `extensions.worktreeConfig` and writes `push.default` at worktree scope.

## Threat Model
The attacker writes the branch of a pull request, hook files included. The reviewer's machine is the target.

| Category | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | none: no identity is read | - | - | Not applicable |
| Tampering | a hook of the branch changes files or refs of the clone | HIGH | hooks off at creation and in the worktree's config | Mitigated |
| Repudiation | none: nothing is logged or signed here | - | - | Not applicable |
| Information disclosure | a hook of the branch reads credentials | HIGH | same as tampering | Mitigated |
| Denial of service | a hook of the branch blocks the review | MEDIUM | same as tampering | Mitigated |
| Elevation of privilege | code of an outside author runs as the reviewer | HIGH | same as tampering; a checkout that could not be protected is removed | Mitigated |

## Task Breakdown
- [x] **Spec first**: a real repository with a relative `core.hooksPath` and a branch that brings hooks; a control shows that a plain checkout runs them. — **AC**: no hook runs during creation, `status`, `commit` and `checkout`; the person's checkout and a worker's worktree still run theirs.
- [x] **Script**: `review-worktree.ts`. — **AC**: a repository whose config git cannot scope per worktree is refused, and a checkout that could not be protected is removed.
- [x] **Texts and check**: the four texts name the script. — **AC**: the conformance check fails on a text that opens such a checkout by hand.

## Scope Amendments
- 2026-12-25 — widen — `scripts/stack-docs-contract.test.ts` — it runs the conflict worker commands of the protocol text, which now call the new script
- 2026-12-25 — widen — `scripts/lib/e2e/coverage.ts`, `scripts/lib/e2e/coverage.test.ts` — the coverage check asks every new script for a tier
- 2026-12-25 — widen — `fixtures/evals/fixtures.lock.json` — the lock holds the hash of `src/agents/reviewer.md`
