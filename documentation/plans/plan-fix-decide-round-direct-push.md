---
type: plan
summary: "Plan for issue 2348: stop the decide-round publish from pushing tracked state to the target branch by default; opt-in decide_publish direct, refusing when HEAD has unpushed commits"
status: archived
outcome: implemented
review_trigger: "on issue-close #2348"
created: 2026-12-14
last_updated: 2026-12-14
related: []
---

# Plan - Issue #2348

## Objective
On a tracked-state repo, `campaign-record.ts decision|park|resolve` must not push to the target branch by default, and when a repo opts in it must push only the decision commit, never other unpushed local commits. Root cause: `systemPublishDeps.commitAndPush` (`scripts/lib/campaign-status/decide-round.ts:173-178`) runs `git push origin HEAD:<branch>`, which sends every commit on HEAD not yet on origin, and `publishDecideState` (`:189`) publishes unconditionally. `checkStateWrite` only checks "behind", never "ahead". Harder alternative considered and rejected: a three-valued `state_publish: pr|direct|none` key (issue option 1); a single opt-in value is enough (V-KISS-01/V-YAGNI-01), `pr` has no consumer.

Decision: default = stay local (decision files written and left in the working tree for the consumer's checkpoint flow). Opt-in `"decide_publish": "direct"` in `.blackhole/config.json` restores today's push, guarded by a new "no unpushed commits on HEAD" refusal.

Pareto: Gain 7, Effort 3, Priority 56 (>= 30).

## Touch-Paths
- `scripts/lib/campaign-status/decide-round.ts`
- `scripts/lib/campaign-status/decide-round.test.ts`
- `scripts/campaign-record.ts` (read the opt-in key next to `target_branch` in `systemPublisher`, `:239-248`)
- `src/references/decision-parking.md` (the "State:" paragraph, lines ~145-154)
- `src/references/config-template.md` (document the new key, next to `target_branch` row `:35`)

all plus all generated dist trees per `scripts/lib/build/targets.ts`

Note: the queue entry declares only `decide-round.ts`; the orchestrator must widen Touch-Paths (Scope Amendment, `orchestrator-dispatch.md` § Spawn-Time Touch-Paths Amendment) to the list above before spawning the implementer.

## Documentation Impact
- `src/references/decision-parking.md`: replace the "pushed fast-forward to the target branch" description with: default leaves the files uncommitted and prints a `local` status line; `decide_publish: "direct"` opts into the push; new refusal reason (unpushed commits on HEAD).
- `src/references/config-template.md`: add a `decide_publish` row (optional, default absent = local).
- No new `documentation/` file (search-before-write: `decision-parking.md` already owns this behaviour).

## Task Steps
1. RED tests first in `decide-round.test.ts` (injectable `PublishDeps` seam, `:409`; tracked-repo fixture `trackedRepo()` with bare origin):
   - **AC1**: with no opt-in, `decision`, `park` and `resolve` on a tracked repo leave `origin/main` unchanged (`git rev-parse` of origin main equals the pre-run SHA), HEAD is unchanged, the two decision files are modified in the working tree, and output contains `State: local target-branch`. Test: rewrite the existing test at `:410-421` for the default path.
   - **AC2**: with `decide_publish: "direct"` the existing push behaviour holds: `State: pushed target-branch`, origin holds the decision text, tracked state clean (the current assertions at `:411-420`, moved under the opt-in).
   - **AC3**: with opt-in and one extra unpushed local commit on `main` (touching an unrelated file), nothing is committed or pushed: status `refused`, reason names the unpushed count, `origin/main` and local HEAD both unchanged, unrelated commit not on origin.
   - **AC4**: `branch` store and `local` kind behaviour unchanged (existing tests at `:424+` and the `unreachable` deps case stay green; the default tracked path must also not call `commitAndPush`, asserted with `unreachable`).
2. In `decide-round.ts`: add `'local'` to `PublishStatus`; add `direct: boolean` to `PublishInput`; in the tracked branch, return `{ status: 'local', target }` before any git call other than the existing file filtering when `!input.direct`. When `direct`, after the HEAD/`checkStateWrite` checks, count `git rev-list --count origin/<target>..HEAD` (checkStateWrite has just fetched) and return `refused` with reason `HEAD has N unpushed commit(s) ahead of origin/<target>; push or rebase them first` when N > 0. Reuse the existing `git()` helper and `checkStateWrite`; add no new helper module (V-INT-02). Update `publishLine` (`:223-224`) to print a `local` line: `State: local target-branch: left uncommitted; land it with your checkpoint PR`. Update the `commitAndPush` doc comment and the `publishDecideState` JSDoc to state the opt-in.
3. In `campaign-record.ts` `systemPublisher`: read `decide_publish` from the already-parsed `config.json` (extend the existing cast at `:241`), pass `direct: configured === 'direct'`. No new reader.
4. Docs: update `decision-parking.md` and `config-template.md` as listed; run `bun run build` to regenerate dist trees.
5. Local verification (CI-first, through `with-test-lock`, one core): `bun test scripts/lib/campaign-status/decide-round.test.ts`, typecheck of the touched files; push and read CI for the rest.

## Codebase Conventions
- Injectable `PublishDeps` seam for git calls; temp repo + bare origin for real-git tests (`decide-round.test.ts:395-420`).
- Config keys read as optional JSON fields with a typed guard (`campaign-record.ts:241-244`); optional keys documented in `config-template.md`.
- Guard order in `publishDecideState`: never throws, returns a `PublishResult` (`refused`/`failed`), never rolls back the decision.
- Explicit-commit push precedent exists (`state-branch.ts:472`, `stack-merge.ts:216`); not used here because pushing a commit still pushes its ancestors, so the guard (refuse when ahead) is the real fix.
- Governance: the prose rule in `.claude/rules/blackhole-protocol.md` is the objection basis; V-BRANCH-01 covers force-push only and is not cited as enforcing here (analysis note).

## Scout / Risks
- Behaviour change: default tracked-state flow no longer reaches origin; fresh worktrees will not see decisions until the checkpoint PR lands. Accepted per issue ("defaults to staying local"); consumers wanting the old behaviour set `decide_publish: "direct"`; `state_store: branch` remains the recommended path.
- Abort/stop: if `config-defaults.test.ts` or a config-schema check rejects the unknown `decide_publish` key, add it to that registry in the same PR; if it needs more than one extra file, stop and re-plan.

## Touch-Paths Completeness Advisory
- Config key add: `config-template.md` (listed) and any config key registry (`scripts/lib/config-defaults*.ts`) should be grepped for `target_branch`-style key lists; add only if a registry enumerates optional keys.
