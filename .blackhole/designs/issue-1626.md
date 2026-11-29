---
type: design
status: proposed
issue: 1626
created: 2026-11-29
---

# Design: GitHub native stacked PRs with per-repo feature detection (#1626)

## Concept card

1. Every campaign, on every GitHub repo, probes the stack API at bootstrap and resume, records `stack_api` in the run context, and reads every open native stack in the repo (any lane, any session) into the per-turn open-PR snapshot.
2. When the probe passes and the chain is linear, dispatch creates or extends a native stack. The merge stays one PR at a time: always the bottom PR, through `merge-async`, polled to a verified landing, so the per-PR merge gate is unchanged. GitHub does the retarget and restack.
3. The manual path (`parent_tip_sha`, replay merge, PATCH retarget) remains the automatic fallback, with no config key (V-STACK-03). This is an ADR-051 amendment, not a new ADR. The open decision is whether a GitHub server-side rebase of a child is acceptable under ADR-051 D4 ("nothing rebases").

## Problem and owner intent

The owner's issue text is binding; the issue has no comments.

> Blackhole builds PR stacks entirely by hand. [...] Squash-merging a parent left every stacked child CONFLICTING (#1567, #1568, #1569, monorepo #5889). [...] Children created outside `queue.json` have no `parent_tip_sha`, so the replay path cannot recover them.

> **Feature-detect per repo.** One REST probe tells whether the stack API is available on the consumer repo [...] Record the result in the run context. Never assume a feature the repo lacks.

> **Fallback path.** When the probe fails, keep the current scripts, with the improved replay base from the companion issue.

The owner's relayed request in this run widens the scope:

> more globally, it should be about all campaign, not only this one, that's weird how you miss it, maybe blackhole plugin should be better aware

I read this as two requirements. (a) The behavior is plugin-wide: it is driven by detection on whatever repo a campaign targets, with nothing tuned to the monorepo. (b) Blackhole must see native stacks it did not create. The evidence below shows that other lanes already create them, and the plugin does not see them today.

The companion issue #1627 (derive the replay base from the merged parent PR head) is closed. Its behavior is already in `merge-gate.md:344-347`, so the fallback is complete as it stands.

## Evidence (read-only, 2026-11-29)

| # | Fact | Source |
|---|------|--------|
| E1 | `GET /repos/{o}/{r}/stacks` answers 200 on `CorentinLumineau/blackhole` (public) and `CorentinLumineau/monorepo` (private, Free personal account). | `gh api -H "X-GitHub-Api-Version: 2026-03-10"` |
| E2 | Stack numbers share the issue/PR number space. `issues/6053` and `issues/2742` return 404 while stacks 6053 and 2742 exist, each numbered right after its last PR (6051→6053, 2741→2742). So these stacks were **created explicitly**. They were not recorded automatically from base chains. | `gh api repos/.../issues/6053` |
| E3 | Every recorded stack is on `cursor/*`, `claude/ui-surface-*`, `fix/*` or `feat/*` branches, never on `blackhole/issue-*`. Other lanes (Cursor, owner sessions) already build native stacks that Blackhole neither creates nor reads. | `/stacks` listing (monorepo 6053, 6052, 4770, 4716, 2742, 2241; blackhole 1151) |
| E4 | Every merged stack member had `base: main` when it merged and was merged by the owner token. Monorepo #6046 merged at 21:43 and #6049 at 21:58. This fits the pattern "the bottom merges, GitHub retargets the next one, then it merges as the new bottom". | `gh pr view 6049/6046/1150 --json mergedBy,baseRefName` |
| E5 | No open PR in either repo has a non-`main` base right now, so the behavior of an **open** stack (`?pull_request=N`, PATCH-retarget of a member, sync merge of the bottom) could not be observed read-only. | `gh pr list --json baseRefName` |
| E6 | The docs say the sync `PUT /pulls/{n}/merge` "does not support stacked PRs or merge queues". `PUT /pulls/{n}/merge-async` (202 + `uuid`, poll `GET .../merge-async/{uuid}`, kept 24 h) is "the required API for merging stacked pull requests" and merges every open PR **below** the target. | docs.github.com/en/rest/pulls/pulls |
| E7 | Monorepo merges through its own wrapper with the sync endpoint and retargets children by hand before deleting the branch. | `apps/invest/scripts/merge-pr.sh:608`, `:623` (`retarget_stacked_prs`), `:533` (`--stacked` guard) |

## Constraints from the repo

| # | Constraint | Where |
|---|------------|-------|
| C1 | Stacking is mandatory and has no toggle. The canonical sentence and a `stack`-segment key ban are enforced by a check. Any native/manual switch must be a probe, never a config key. | `src/references/queue-dag.md:300`; `scripts/checks/stacking-only.check.ts:11-18` |
| C2 | ADR-051 D4: "Nothing rebases or force-pushes a stacked branch." GitHub's native restack after a squash parent **rebases the child on the server**. | `documentation/decisions/ADR-051-stacking-only-overlap-strategy.md:38` |
| C3 | ADR-051 D2: a parent with open children merges with a merge commit when allowed. The only reason for this is the replay cost, which native stacks remove. | `ADR-051:41`; `phase-loop.md:186-191` (`stack-repair.ts merge-method`) |
| C4 | The stack edge is already derived from `baseRefName` matching another open PR's `headRefName`. A native stack has the same shape (each upper PR targets the branch below), so the V-STACK-02 predicate needs no change. | `scripts/lib/open-pr-snapshot.ts:71`, `:111`; `scripts/stack-check.ts:44` |
| C5 | Dispatch stacks on the **tip** of the lowest-numbered overlapping chain, so Blackhole-made chains are linear. External parents can still produce trees (`stackMergeOrder` walks children depth-first). The depth cap is 4. | `queue-dag.md:298-345`; `scripts/lib/stack-parent.ts:239`; `scripts/lib/stack-overlap.ts:10` |
| C6 | The merge is per PR and gated per PR: CI, LGTM, review artifact, merge-risk, then the Step 0.8 base assertion and the step 4.7 verified landing. `merged_into` is written only after verification. | `phase-loop.md:113-246`; `merge-gate.md:440`, `:475` |
| C7 | Recovery after a parent merge is the replay plus PATCH retarget with read-back, with refusals for a missing or ambiguous base. | `merge-gate.md:332-430` (route table `:375-386`, refusals `:405-420`, landing `:423`) |
| C8 | The adapter interface is shared by GitHub, Gitea and GitLab. There is a precedent for a "native where the forge has it, else fallback" capability: `ForgeDependencies.native` is false on a 404 or 410. | `scripts/lib/forge-adapter/types.ts:148-151`, `:177-218` |
| C9 | The run context holds `Fact<T>` with `source: probe` and is resolved on every bootstrap and resume, so it is the natural home for a per-repo capability. | `scripts/lib/run-context.ts:9`, `:29-40`; `src/references/run-context.md:10-16` |
| C10 | Every `gh` call goes through one spawn site (V-FORGE-01), and merges over REST must carry the head `sha`. | `scripts/lib/forge-adapter/cli.ts` (`runGhApi`); `src/references/forge-channels.md:46`, `:63` |
| C11 | Pattern B consumers merge through their own wrapper. Blackhole's Step 2.5 runs before "consumer `merge-pr.sh` / Pattern B paths". The monorepo wrapper is merge-deciding code, so a change to it is owner-gated there (`needs-owner`). | `phase-loop.md:169`; monorepo `AGENTS.md` § Contributor contract |
| C12 | Generated copies of the stack docs exist under `references/`, `skills/`, `plugins/*` and `codex-skills`. Edit `src/references/*` only, then build twice with no diff. | analysis evidence |

## Options

### Option A: awareness only (read native stacks, never create them)

Add the probe and the `/stacks` read to the open-PR snapshot. Treat a PR inside any open native stack (created by any lane) as follows: never PATCH-retarget it, never merge it unless it is the bottom PR, and never offer it as a stack parent while it is mid-stack. All Blackhole stacks stay manual.

- Positive: it fixes the blind spot the owner named, because Blackhole stops fighting Cursor-lane and owner stacks (E3). There is no history rewrite, D4 stays intact, the change is small (a probe, one snapshot field and three guards) and there is no merge-path change.
- Negative: it leaves the issue's problem in place. A squash parent still leaves Blackhole's children CONFLICTING until the replay runs, and a child with no recorded tip still depends on the #1627 derivation.
- **Strongest case for it:** E2-E4 show that native stacks work today without Blackhole, merged one at a time with `base: main`, so the plugin could get most of the safety by not interfering. It also never touches the merge transport, which is the riskiest surface in the plugin (C6, C11). Dismissed because the issue's stated pain is Blackhole's own squash-parent CONFLICTING rounds, and A removes none of them. A is a strict subset of C: C ships A's guards first, as its Phase 1.

### Option B: full native, stack-level merges

The probe gates native creation. The merge calls `merge-async` on the highest ready PR of a stack, so one call lands the whole stack below it.

- Positive: fewest merge calls and fastest landing for a deep stack. It is the "intended" GitHub workflow.
- Negative: one call lands PRs whose own gates (CI on the current head, LGTM, merge-risk, review artifact) Blackhole would have to prove for every lower PR at once. It breaks the "one PR at a time, persist after each" contract (`merge-gate.md` § 4) and step 4.7's per-PR landing verification. It also cannot hold one risky middle PR while merging the safe ones under it. And it can sweep a **foreign** lane's lower PR into a Blackhole merge.
- Rejected: it trades per-PR safety and lane boundaries for speed the campaign does not need. Stacks are capped at depth 4 (C5).

### Option C (recommended): native topology, bottom-only async merge, automatic fallback

1. **Detect (every campaign).** `run-context.ts` gains `stack_api: Fact<boolean>` (source `probe`) from `GET /repos/{o}/{r}/stacks?per_page=1` with `X-GitHub-Api-Version: 2026-03-10`, using the token the run actually uses. A 200 is true. A 404, 403 or 422, any non-GitHub forge, and no REST channel are all false. The script does not distinguish between these (E1 saw 404 only for a missing repo). A 5xx or network failure is retried twice, then false with a `warn:` line. Doctor and the launch summary print it.
2. **See (every lane).** When `stack_api` is true, the per-turn open-PR snapshot adds one paginated `GET /stacks` read and records `native_stack: {number, position, size} | null` per open PR. The three guards from Option A apply to every PR in an open native stack, whoever made it.
3. **Create or extend (Blackhole's own children).** At Step 3b (`queue-dag.md:321-327`), after the branch is cut and the PR opened with the parent's head as base (unchanged, so V-STACK-02 still holds through C4), call `POST /stacks {pull_requests:[parent, child]}` when the parent is in no stack and is the bottom of a chain on `target_branch`. Call `POST /stacks/{n}/add {pull_requests:[child]}` when the parent is the **top** of an open stack. Otherwise, use manual stacking for that child only: a tree (the parent already has a child above it), a fork, a parent mid-stack, a bottom that is not on `target_branch`, or a 422. A 409 is retried twice, then manual. Record `native_stack` in the queue row's notes for the dashboard. Do not add a config field.
4. **Merge (unchanged gate, new transport).** When the merging PR is the **bottom** of an open native stack, step 4 calls `PUT /pulls/{n}/merge-async {sha, merge_method, merge_action: "direct_merge"}` and polls until `merged` (or `enqueued`, then `GET /pulls/{n}/merge` 204), with a bounded budget. A pending poll is "unknown". It is never written as merged. Then steps 4.5-4.7 run as today, and `merged_into` is written only after 4.7 verifies. A PR that is not the bottom is never merged (refused like Step 0.8). A PR in no stack uses today's sync merge.
5. **Recovery (native children skip the replay).** For a child that was in the same native stack as the merged parent, step 4.6 runs one check instead of the replay. The child's `baseRefName` must now be `target_branch` and the child must not be CONFLICTING, read back within a bounded retry. If GitHub rebased the child, the worktree `wt-<child>` is re-pointed at the server head, but only when it has no unpushed commits; otherwise the step stops with a HITL route. `review_carry` is computed with today's patch-id rule, old head against new head. If the check fails, it falls back to `stack-repair.ts repair` (the #1627 derivation covers the missing tip).
6. **Merge method.** ADR-051 D2 (merge commit for parents with children) does not apply to native members, because GitHub restacks under any method. They use the same method as an unstacked PR.

Why this is C and not B: the native API replaces only the **mechanics**: retarget, restack and child recovery. Every gate that decides **whether** a PR merges keeps its per-PR form.

## Recommendation

Option C, delivered so that A's guards land first. Confidence is medium. It drops to Option A if Phase 0 shows that GitHub's restack after a squash is not automatic, or if the owner answers Q1 "no".

| Phase | Content | Exit criterion |
|-------|---------|----------------|
| 0 | Write probe on a throwaway base branch: `stack-probe/base` plus two PRs on it, so nothing lands on `main`. Create the stack, squash-merge the bottom through `merge-async`, then observe the child (retargeted? rebased? head SHA changed? CONFLICTING?). Also observe the sync `PUT .../merge` on the bottom, `PATCH base` on a member and `?pull_request=N`. Then delete the branches. | A recorded table of observed behaviors, which settles the U1-U4 unknowns below. |
| 1 | `stack_api` fact, snapshot `native_stack`, the three guards (Option A). The adapter gains an optional `stacks?` capability, GitHub only, so the Gitea and GitLab adapters stay unchanged (C8, avoiding V-SOLID-04). | Unit tests on probe classification (200/404/403/422/5xx) and on the guard decisions. |
| 2 | Native create/extend at Step 3b for linear chains, with manual fallback per child. | Tests on the linear/tree/foreign-parent/422/409 decision table. |
| 3 | `merge-async` + poll in step 4 for the bottom of a native stack. The step 4.6 native check replaces the replay. | Tests on poll outcomes (merged/enqueued/failed/pending timeout) and "unknown is never merged". |
| 4 | ADR-051 amendment. Docs: `queue-dag.md` 3b, `merge-gate.md` § 7/§ 8, `phase-loop.md` step 4/4.6, `forge-channels.md` operation rows, `run-context.md`. The V-STACK-03 sentences are kept. Pattern B consumer contract (Q2). | `bun run verify` green; build twice with no diff. |

Effort: about 1 to 1.5 days across four PRs if Phase 0 confirms automatic restack. Phase 1 alone is about 2-3 h.

### Risks

| Risk | Mitigation |
|------|------------|
| Restack after a squash is not automatic, or it conflicts silently | Phase 0 decides this. If it does, stop at Phase 1 (Option A) and keep the replay. |
| Server-side rebase changes the child's head while a review is pinned to the old head | Reuse the patch-id `review_carry` rule (C7). The head pin in the review artifact is re-read after recovery. |
| Async merge left pending or `enqueued` past the turn | A pending merge is unknown and is not written as merged. The next turn re-polls by `uuid` (kept 24 h), or reads `GET /pulls/{n}/merge`. |
| PATCH-retarget of a native member breaks or dissolves the stack | Guard 2: Blackhole never PATCHes a native member. Phase 0 records what happens. |
| Token used by cloud or App runs cannot write stacks | The probe tests the token in use. A write 403 at creation falls back to manual for that child and logs one `warn:`. |

## Story Impact

None in this repo: blackhole has no user-story catalog (`documentation/` has no `user-stories/`). The change is to campaign merge mechanics, not to what any consumer app does for its user. No monorepo `US-*` story is touched. Consumer PRs keep their own `Story:` trailers.

## ADR needed

Yes, as an **amendment to ADR-051**, not a new ADR and not ADR-055. ADR-055 covers regenerated files, and ADR-051 owns the stacking strategy and already carries post-acceptance amendments. The amendment adds the native path, the probe gate (still no key), D4 read as "Blackhole never rebases or force-pushes; a forge-side restack of a native stack member is accepted" (if Q1 is yes), D2 not applying to native members, and the `merge-async` transport. It cites ADR-048 (REST-only holds: every stack endpoint is REST) and ADR-046 (run-context fact).

If the planner prefers a separate ADR, ADR-066 to ADR-070 and ADR-074 are already named by pending designs and plans, so **ADR-071 to ADR-073** are free. None is claimed here.

## Open questions for the owner (only ones that change the work)

1. **Server-side rebase versus ADR-051 D4.** Native stacks make GitHub rebase a child onto a squashed parent on the server, so the child's commits are rewritten, though not by Blackhole and not with a force-push from any agent. Is that acceptable for native stack members? **Recommended: yes.** D4 protects against Blackhole rewriting history under reviewers and worktrees, and the patch-id carry plus a worktree re-point covers both. "No" means Option A only: awareness without creation.
2. **Pattern B consumers (the monorepo `merge-pr.sh` sync merge, E7).** If Phase 0 shows that the sync merge fails on the bottom of an open stack, should Blackhole (a) delegate the bottom-PR merge to its own `merge-async` call for native members, or (b) file an owner-gated consumer issue so that `merge-pr.sh` learns `merge-async`? **Recommended: (b).** The consumer's merge gate stays the single authority. Blackhole refuses to merge a native member through a wrapper that cannot do it, and holds it with `needs-chef` until the wrapper is updated. Both choices change Phase 3, and (b) waits on an owner-gated PR in the monorepo.

Assumption, stated rather than asked: Phase 0 runs on a throwaway base branch in `CorentinLumineau/blackhole`, which allows squash. Nothing lands on `main`, no prod system is touched, and nothing is irreversible, so it needs no decision card. Private-Free write availability is checked by the Phase 1 probe on the monorepo's first native creation, which falls back to manual on a 403.

## Unverified (Phase 0 settles each)

- U1: Whether GitHub restacks automatically after a squash of the bottom, or needs a "rebase stack" action.
- U2: Whether the sync `PUT /pulls/{n}/merge` works on the bottom of an open stack. E4 suggests so; the docs say no.
- U3: What `PATCH base` does to a native member, and what `?pull_request=N` returns for an open stack.
- U4: Which token permissions the write endpoints need (undocumented).
