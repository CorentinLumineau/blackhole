---
type: analysis
summary: "Evidence pass for issue #1626: stack API availability on both campaign repos, stack numbering and merge-path facts, the repo constraints a native-stack design must respect, and consumer blast radius"
status: current
review_trigger: "on slices 3 and 4 landing or on GitHub documenting stack permissions"
created: 2026-12-01
last_updated: 2026-12-03
related:
  - documentation/decisions/ADR-078-github-native-stacks-detected-never-configured.md
---

# Analysis: native stacked PRs for issue #1626

Read-only; no forge write was made to produce it. Facts E1-E7 were gathered on 2026-11-29 (design draft) and re-checked on 2026-12-01 where marked.

## Evidence

| # | Fact | Source |
|---|------|--------|
| E1 | `GET /repos/{o}/{r}/stacks` answers 200 on `CorentinLumineau/blackhole` (public) and `CorentinLumineau/monorepo` (private, Free personal account). Re-read 2026-12-01 on blackhole: one closed stack, number 1151, base `main`, PRs 1147 and 1150. | `gh api repos/.../stacks` |
| E2 | Stack numbers share the issue/PR number space, so stacks 6053 and 2742 were created explicitly. | `issues/6053` 404 while stack 6053 exists |
| E3 | Recorded stacks sit on `cursor/*`, `claude/ui-surface-*`, `fix/*`, `feat/*` branches, never `blackhole/issue-*`: other lanes already create them and Blackhole does not read them. | `/stacks` listings |
| E4 | Every merged stack member had `base: main` at merge and was merged by the owner token. | `gh pr view --json mergedBy,baseRefName` |
| E5 | No open PR has a non-`main` base now, so the behavior of an open stack (retarget of a member, sync merge of the bottom, `?pull_request=N`) could not be observed read-only. | `gh pr list --json baseRefName` |
| E6 | Documentation: the sync `PUT /pulls/{n}/merge` "does not support stacked PRs"; `PUT .../merge-async` merges every open PR below the target, and `merge_method`, `commit_title`, `commit_message` are only for direct merges. | docs.github.com/en/rest/pulls/pulls |
| E7 | The monorepo merges through its own wrapper with the sync endpoint and retargets children by hand. | `apps/invest/scripts/merge-pr.sh` |
| E8 | A `/stacks` row carries `open`, `base.ref` and `pull_requests[]` with `number`, `state`, `draft`, `merged_at`, `head.ref`, `head.sha`. | live read 2026-12-01 |

## Repo constraints

| # | Constraint | Where |
|---|------------|-------|
| C1 | Stacking has no toggle; a check bans `stack`-segment config keys. Any native/manual switch must be a probe. | `src/references/queue-dag.md`; `scripts/checks/stacking-only.check.ts` |
| C2 | ADR-051 D4: nothing rebases or force-pushes a stacked branch; GitHub's native restack is a server-side rewrite. | `ADR-051` |
| C3 | The V-STACK-02 predicate reads the edge from `baseRefName` vs `headRefName`; a native stack has the same shape. | `scripts/lib/open-pr-snapshot.ts:111` |
| C4 | Adapter interface is shared by three forges; a precedent exists for an optional native capability (`ForgeDependencies.native`). | `scripts/lib/forge-adapter/types.ts:148`, `dependencies.ts:124` |
| C5 | Run-context facts are probe-sourced and rewritten each bootstrap and resume. | `scripts/lib/run-context.ts:20`, `run-context.md` |
| C6 | The merge is per PR and gated per PR; a stack-level merge would bypass those gates. | `merge-gate.md` § 4; `phase-loop.md` Step 0.8 |

## Blast radius (slice 1)

Consumers of the open-PR snapshot: `stack-overlap.ts`, `stack-lifecycle.ts`, `stack-check.ts`, `stack-parent.ts` and four test files; the new field is optional so all are TRANSPARENT except `stack-check.ts`'s `defer` message (BREAKING until updated). Production callers of `changePrBase`: `stack-repair.ts:347`, `github.ts:171`.

## Unverified (settled by the live write probe, see `documentation/investigations/research-github-native-stacked-prs-rest-api.md`)

U1 automatic restack after a squash of the bottom; U2 whether the sync merge works on the bottom of an open stack (E4 suggests so, E6 says no); U3 the effect of `PATCH base` on a member and what `?pull_request=N` returns; U4 token permissions for the write endpoints.

Settled 2026-12-03: all four are answered in the research note section "Observed (live write probe)".
