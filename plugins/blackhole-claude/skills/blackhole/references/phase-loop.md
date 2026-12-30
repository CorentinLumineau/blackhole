# Phase 5 — Loop

## Checklist

```
- [ ] Auto forge sync (native — no user prompt)
- [ ] BLOCK/WARN unresolved? → phase implement (same issue)
- [ ] LGTM AND mergeEligible(issue) AND low-risk own PR? → merge (method per `merge-risk.md`); else `needs-chef` (Chef decides)
- [ ] queue.json: status merged, phase done
- [ ] Resolve/defer ledger entries for this issue/PR
- [ ] forge-sync.md protocol
- [ ] Compute ready set (queue-dag.md)
- [ ] Persist queue.json → findings-ledger.json → campaign-checkpoint.md when in-flight work exists (checkpoint-protocol.md)
- [ ] `scripts/staged-folder-cleanup.ts` before the checkpoint: deletes the staged folder of each finished issue (§ Ledger cleanup on merge)
- [ ] `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/roadmap.ts` before the checkpoint commit: rewrites the consumer roadmap (`roadmap.path`) only when the ranking changed, so it rides the checkpoint PR; no `roadmap.path` = no-op, no extra PR (`config-template.md`)
- [ ] Spawn parallel batch (up to parallel_max) — one turn, end turn (capped to `incident_mode.parallel_max_override` — default 1 — incident-issue-only, when incident mode is active; see `orchestrator-runtime.md` § Incident Mode)
- [ ] Ready set empty, nothing in flight, only items parked on owner decisions left? → end the turn on `N decisions waiting — run /blackhole decide` (`decision-parking.md` § The choke point): not complete, no wake-up armed for it, and keep-awake released (`campaign-record.ts keep-awake --workers 0`, `keep-awake.md`)
- [ ] `wave-plan.ts plan` prints `rest: wait-ci`? → only CI is left (`pipeline.ci_mode: async`): arm one wake in 10 minutes, then drain and plan again (`ci-pipeline.md`)
- [ ] `wave-plan.ts plan` prints `rest: wait-foreign`? → another lane holds what is left: arm one wake in 30 minutes, then sync and plan again; never end the run on it (`queue-dag.md` § Steps 4-5)
- [ ] Open issues + open PRs both zero? → campaign complete
```

## Merge protocol

**Trigger, per `config.json.merge_mode`** (checklist line "LGTM AND
`mergeEligible(issue)`? → merge PR`):
- `"immediate"`: apply steps 0-5 below to each LGTM'd issue
  individually, as encountered. Steps 0.4 through 0.8 run between step 0 and step 1, in that
  order.
- `"gated-batch"`: do **not** apply steps 0-5 issue-by-issue as encountered.
  Steps 0.4 through 0.8 run between step 0 and step 1 within § 4's per-issue loop.
  Instead, once `merge-gate.md` § 1 Condition 3 is satisfied for the whole
  in-scope set (every sibling LGTM'd), run `merge-gate.md` § 4's sequential
  batch procedure — it internally invokes steps 0-5 below, once per issue, in
  topological `merge_after` order, persisting `queue.json` after each. Do not
  duplicate § 4's ordering/persistence logic here; this section owns only the
  per-PR merge mechanics § 4 calls into. That loop can run as `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-train.ts step --queue .blackhole/merge-train.json`
  only when its `merge_command` is a wrapper that runs every gate `step` leaves out and pins its merge to the head it checked; a bare
  forge merge command skips them (`merge-gate.md` § 4, "File-backed merge train").
- `"leave-open"` (ADR-006, narrowed by ADR-026 D5): do **not** call
  `mergeEligible(issue)` and never call `gh pr merge` for these issues (see
  `merge-gate.md`'s bypass note — the three **admin-scheduling** conditions and the terminal
  merge call are bypassed, not the PR-quality steps). Step 0.5 (C2 no conflict), Step 0.6 (C1
  pipeline verdict), Step 0.7 (stacked-child tip capture, `merge-gate.md` § 7), Step 0.8 (merge-base
  assertion, `merge-gate.md` § 8), and step 1 (C3 CI green) **do** run for `leave-open` PRs, as a
  merge-readiness dry run with no `gh pr merge` call at the end. Once `review-core.md`'s
  `isLgtm(issue)` is true **and** `mergeReady(issue)` is true (a small helper composing
  C1+C2+C3 — `isLgtm(issue) AND pipelineVerdict(pr, queue) != "needs_changes" AND
  mergeable != "CONFLICTING" AND ci_green`, distinct from `mergeEligible()` which stays
  scoped to admin scheduling), treat the issue as delivered for campaign-complete purposes only:
  annotate `queue.json`'s `notes` field (not `status`/`phase`) — e.g.
  `"delivered-at-LGTM (leave-open) — awaiting human merge"` — and leave the PR
  open. Delivered is not merged: overlap deferral (`queue-dag.md` Step 3) alone leaves the next
  wave branching from a `main` without this PR's changes, so an issue whose `touch_paths` overlap
  an open leave-open PR is stacked on it at dispatch (`queue-dag.md` Step 3b) instead of fanned out
  from the target branch; hot-file and generated-tree conflicts between such siblings follow
  `merge-conflict-protocol.md` § Hot files and generated trees. Before this narrowing, a `leave-open` PR could be annotated "delivered" while carrying an
  unresolved merge conflict or red CI, because Step 0.5/0.6/1 were never reached at all under the
  old unconditional bypass. The actual external merge is picked up later by the normal
  forge-sync externally-observed-merge reconciliation path (unchanged,
  generic — no new logic needed here beyond citing it; see `merge-gate.md` §
  3, including its D6 sibling-restack sub-step).

0. Evaluate `merge-gate.md` § 1 `mergeEligible(issue)`. If `false`, **STOP** —
   do not proceed to step 1 for this issue (leave it `in-flight`; re-evaluated
   next turn). This step is binding wherever this section is cited or
   delegated — never skip it to reach step 1 directly.

**Step 0.4 — Stack Re-check** (ADR-051): the stack is derived again each time, never trusted from
the dispatch decision. It runs at four points: (i) right after the implementer opens the PR, (ii)
after every fix-round push and before review is requested, (iii) at every turn start for every open
campaign PR, against that turn's single open-PR snapshot, and (iv) here, after step 0 and before
step 0.5. Each point runs `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-parent.ts --queue <abs queue.json> --pr <P>
--repo-slug <owner/repo> --repo-root <abs> --forge <config.forge>`, which prints one decision as JSON. Whether a
parent has landed is never read from git ancestry: `stack-repair.ts parent-landed` (`merge-gate.md` § 7) answers it from the forge's merged state.

| `action` | What to do |
|----------|------------|
| `none` | Continue. A younger PR that overlaps this one triggers nothing: the younger PR stacks on this one, and this one stays put |
| `restack` | An older open PR newly overlaps. Run `stack-repair.ts restack --apply --child-issue <N> --parent-branch <b> --parent-pr <P'> --repo-slug <owner/repo> --repo-root <abs> --forge <config.forge> --queue <abs queue.json>`: the parent PR is mapped to its queue issue, so the child gets `stacked_on` (a parent PR outside the queue records `stacked_on_pr` and clears `stacked_on`; every stack lookup reads both) (`merge-gate.md` § 7): a merge of the older head plus a retarget, never a rebase or force-push. `restack conflict` (exit 1) moves the base and pushes nothing: the worker merges `origin/<b>` into the child (never a rebase) and pushes, then run the same command again, which records the edge. `restack refused` pushes nothing and records nothing: `stale-parent-work` names the files in which the child still holds work the rewritten parent dropped, for the worker to take out before the next run; after `push-rejected` the previous PR base is put back (or named, when the forge refuses that), so update the local child branch from `origin` and run the command again. Edit the stack comment and `notes`. The head changed, so CI reruns: at point (iv) STOP this issue's merge for the turn |
| `restack` or `keep` with `alsoOverlaps` | The parent is the tip of the lowest-numbered chain, or, for `keep`, the open one the PR already has: its base stays, because moving it would drop that parent's work and bring the overlap back on the next check. For each other overlapping chain, take its lowest PR that is not below this one (a PR both chains stand on stays where it is): when the campaign owns it, restack it onto `parentBranch` (linearize). An external one is left alone and noted `also-overlaps:#<N>`; once the parent lands, the re-check stacks the PR on it. `keep` stops nothing else in this protocol |
| `defer` | Depth cap: leave the PR as it is and note it |
| `hold` | A fork parent (`unstackable-parent:fork:#<N>`): hold this PR's merge until #<N> merges or closes |
| `unknown` (exit 3) | The snapshot or a merge-tree check could not run. STOP this issue's merge for the turn and retry next turn; unknown never certifies "no overlap" |

Gate (V-STACK-02): once the decision above is applied, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-check.ts --pr <P>
--repo-slug <owner/repo> --repo-root <abs> --forge <config.forge> --queue <abs queue.json>` at the same four points. Exit 1 means the PR still
overlaps an open PR it is not stacked on: do not request review and STOP this issue's merge for the
turn. A `keep` decision passes (exit 0) and its message names each `also-overlaps:#<N>`. Exit 3 means the check could not run, which is never read as clear. `--fix` prints the restack command.

A parent idle for 72 hours, or in `needs-chef` or `blocked`, can be left through an owner-approved
unstack: `AskQuestion` (`clarify-gates.md` § Gate Content Contract, R-003) with the choice to wait
or to run `stack-repair.ts repair --apply --child-issue <N> --parent-state closed-unmerged`. It is a
per-instance decision, never a config key: stacking is the only behavior (`queue-dag.md` Step 3b). **Runs for `merge_mode: leave-open` too.** Other docs
cite this step by pointer and do not restate it.

**Step 0.5 — Rebase & Conflict Preflight** (issue #450): after step 0 passes and before step 1,
run `merge-conflict-protocol.md` § Trigger — Step 0.5. When `gh pr view <n> --json
mergeStateStatus,mergeable` reports `mergeable == "CONFLICTING"`, delegate to an `implementer`
spawn per `merge-conflict-protocol.md` § Worker delegation (a PR stacked on an open parent first takes
§ Stacked child while its parent is open there); on `status: complete`, continue to step 1 with the new HEAD; on `status: blocked` with `escalation_trigger:
merge_conflict_semantic`, route per `orchestrator-dispatch.md` § Escalation dispatch and **STOP**
this issue's merge for the turn. When `mergeable == "MERGEABLE"` (or an unfamiliar
`mergeStateStatus` — conservative default per `merge-conflict-protocol.md` § Edge cases),
proceed to step 1 unchanged. **Runs for `merge_mode: leave-open` too** (ADR-026 D5), as part of
that mode's merge-readiness dry run (see the `leave-open` branch above) — no longer bypassed;
only `mergeEligible(issue)`'s three admin-scheduling conditions and the terminal `gh pr merge`
call are.

**Step 0.6 — Pipeline Verdict Check** (issue #677, ADR-026): after Step 0.5 passes and before
step 1, run `merge-gate.md` § 6 `pipelineVerdict(pr, queue)`. On `"needs_changes"`, follow that
section's Fix-loop routing (route to `phase: implement`, `review_iteration += 1`, spawn
`implementer`, **STOP** this issue's merge for the turn). On `"lgtm"` or `"not_detected"`,
continue to step 1 unchanged. **Runs for `merge_mode: leave-open` too**, as part of that mode's
merge-readiness dry run (same D5 narrowing as Step 0.5 above).

**Step 0.7 — Stacked-child tip capture check** (issue #794): after Step 0.6 passes and before step
1, run `merge-gate.md` § 7's `stack-repair.ts repair` **without** `--apply`, with this issue as
`--parent-issue`. Exit 0 with no children listed means this PR is nobody's parent — continue to
step 1 unchanged. Exit non-zero means at least one open child has no recorded `parent_tip_sha` and no readable parent PR head to derive one from:
**STOP** this issue's merge for the turn and capture the missing tip (`merge-gate.md` § 7's
`capture --apply`) first. Capture is the preferred source of the merge base; deriving it from the
parent PR head at repair time is the fallback, and it needs a readable, fetchable head that still
shares a parent-only commit with the child (a force-pushed parent does not). **Runs for `merge_mode: leave-open` too**: a human's merge deletes the boundary
exactly as blackhole's would.

**Step 0.8 — Merge-Base Assertion**: after Step 0.7 passes and before step 1, read the PR's base
(`gh pr view <n> --json baseRefName`) and run `merge-gate.md` § 8's pre-merge check. On exit `1`,
**STOP** this issue's merge for the turn and report the refusal reason verbatim — the campaign
never merges into a branch it cannot name. A stacked merge is opted into by passing
`--stacked-into <branch>`, which must name the PR's actual base; the opt-in is per-merge and
deliberately has no `queue.json`/`config.json` home, so it cannot be set once and forgotten.
**Runs for `merge_mode: leave-open` too**, as part of that mode's merge-readiness dry run (same
D5 narrowing as Step 0.5 above).
Then run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/native-stack.ts guard --action merge --pr <n> --repo-slug <owner/repo> --repo-root <abs>`: on exit `1` (a member that is not the bottom of its native stack) **STOP** this issue's merge for the turn and report the reason verbatim; exit `3` is a could-not-decide STOP, never a pass. A native member is merged only as the bottom and never retargeted.

1. `gh pr view <n> --json headRefOid` equals local HEAD (opt-in `wave_scheduling.pr_sizing.batch_verify` with `batch_gate_allows`: `merge-gate.md` § 9 may settle steps 1-2 once for a merge batch, merged with `--match-head-commit <verified sha>`; otherwise per PR as below)
2. CI-wait (with `pipeline.ci_mode: async`, one read and no wait: `ci-pipeline.md` § Merge protocol under `async`; on `ci_wait: pr-events`, wait for the PR's CI event instead, per
   `project-thread-mode.md` § CI wait): a detached background poll, never a foreground agent sleep. With
   `decisions.owner_gate.gate_workflow` set, `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pr-readiness.ts --json <n>` must reach an empty
   `blocking_reasons` (a failed check outside `merge_ready.ignored_checks` blocks); without it, `gh pr checks <n>` must reach green
   (except checks matching `merge_ready.ignored_checks`, none by default), but
   the orchestrator does not block the turn on it synchronously
   (`V-PARETO-01` — no LLM turn sleeping >10 min in a foreground poll loop).
   Spawn the check as a background-executed command per harness — Bash
   `run_in_background: true` + notification (Claude Code), background `Task`
   + `Await` on the task id (Cursor), or the equivalent detached-poll
   primitive on other harnesses — and use the same **Background worker
   barrier** idiom already documented in `orchestrator-runtime.md` (§ Background
   worker barrier) to run this protocol again from step 0 once the CI-green signal lands (a hold, a verdict or a new base may have come up),
   instead of ending the turn and chat-polling. Poll interval/cap are
   specified in `merge-gate.md` § 0, including the watch-command floor and bulk-scan rule in `merge-gate.md` § CI-wait poller contract (this section owns only the mechanics
   below, not the contract numbers).
   1. **`cancelled` conclusion with no real error**: if `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pr-readiness.ts --json <n>`
      (only when `decisions.owner_gate.gate_workflow` is set, else `gh pr checks <n>`; or `get_failing_step_logs`/`gh run view --log-failed`) shows a run
      concluding `cancelled` with no corresponding failing-step error, run
      `gh run rerun <run-id>` once (`&&`-chained per this file's existing gh
      convention) and resume the poll.
   2. **"Base branch was modified"**: if `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pr-readiness.ts --json <n>` (same `gate_workflow` condition) /
      `mergeStateStatus` reports the PR's base was modified mid-watch,
      re-fetch `target_branch` and retry the check once.
   3. **2-retry cap**: if either rule's single retry does not resolve to a
      clean green/red CI result, reclassify per `orchestrator-runtime.md` § Error
      Classification (Transient → Permanent path) — do not restate that
      table here.
   4. **Still-red Permanent**: when CI remains red after the 2-retry cap and
      transient classes are exhausted, invoke `ci-diagnosis.md` — fetch
      failing-step logs, classify, and route per its classification taxonomy (the fix loop on `genuine` only; `undiagnosed` never enters it).
      Do not advance to merge step 3 until diagnosis resolves or escalates.
2.5. **Review artifact promotion (ADR-021 D3, issue #445)** — when `docs_governance.enabled`
   resolves `true`, spawn `implementer` (or run the
   promotion inline when the harness has no subagent) per `implementer.md` § Promote Review
   Artifact: run `scripts/promote-review-artifact.ts`, carry staged `route: review` entries into
   `documentation/reviews/` + `documentation/INDEX.md`, commit and push on the PR branch. If
   promotion fails to land `documentation/reviews/review-{slug}.md` in the PR, **STOP** — do not
   call `gh pr merge`. Then take `review:pending` off the PR, never before the push (`gate-modules/11-promote-review-artifact.md`). Before merge (including consumer `merge-pr.sh` / Pattern B paths), run
   `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/check-review-artifact.ts --config <abs> --issue <N>
   --ledger <abs findings-ledger.json> --pr <P> --branch <branch> --head <sha>
   --repo-root <abs repo-root> --diff-file <abs paths.txt>` — `--head` is the reviewed head
   passed to promotion, not the post-promotion head (`implementer.md` § Promote Review Artifact);
   `--cwd` MUST equal `--repo-root`
   (issue #798 — pins module resolution to the same tree the CLI operates on). Every path-shaped
   flag must be an absolute path (issue #806 AC4; a relative path exits `2` with the usage
   message rather than resolving against whatever cwd happens to be active). This re-renders the
   expected review markdown from the
   live findings ledger and diffs it against the committed file, not just checking it exists
   (`merge-gate.md` §5) — exit non-zero blocks merge the same way. Inert when either governance
   flag is `false`. Bypassed under `merge_mode: leave-open`.
   **Review independence** — unconditional, not gated by `docs_governance`: in the same places, run
   `check-review-independence.ts` as `merge-gate.md` § Review independence gives it; non-zero blocks merge.
2.6. **Staged artifact promotion gate (pre-merge & pre-closure, mandatory when `docs_governance.enabled` resolves `true`)**:
   before merging the PR (step 4) or closing the issue without a PR, run the read-only gate
   `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/staged-promotion-sweep.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root> --ref <PR head SHA or target branch> --issue N --check [--package-root <issue N's plan package_root>]`.
   Exit `0` means every entry in `.blackhole/staged/N/manifest.json` is carried on `--ref` (or
   carries an explicit non-empty `waiver_reason`), or no manifest exists, or `docs_governance.enabled`
   is not `true`. Exit `1` **blocks merge and issue closure**: do not call `gh pr merge` or close
   the issue; route back to the worker to carry each missing `target_path` named in stderr via
   `scripts/carry-staged-artifacts.ts`. An issue closed without a PR has nothing to carry them: run
   `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stage-manifest.ts waive --manifest <abs .blackhole>/staged/N/manifest.json --issue N --reason 'closed without a pull request'`.
   `carried_out_of_date` does not block: the plan was staged again after the carry, and stderr says how to carry it again. When `--package-root` is omitted, verified monorepo workspace package roots (`apps/*`,
   `services/*`, `packages/*`) are inferred per entry.
2.7. **CI on the head to merge**: skip the second wait if `headRefOid` still is the SHA step 2 saw green, else repeat it until stable across a green run.
   That `<green sha>` is the only head step 4 may merge; rerun `check-review-independence.ts` with `--head <green sha>` before it.
3. Run the project's build command in main clone (if applicable)
4. **Low-risk automerge gate** (`merge-risk.md`), then merge, once `claim.ts --check <N>` does not answer `LOST` (`orchestrator-dispatch.md` § Lane claim and release). Snapshot the PR's
   files (`git fetch origin <branch>`, then `git diff --name-status origin/<target_branch>...<green sha>`, or the `gh api` fallback in `merge-risk.md`) and run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-risk.ts --name-status <abs> --patches <abs> --head-ref <branch> --head-is-fork <true|false> --config <abs .blackhole/config.json>`
   (`--patches` is `git diff origin/<target_branch>...<green sha>`, never `gh pr diff`, which fails above 300 files; it lets `deletes-data` see SQL, not only deleted paths, and a listed file it lacks exits 2; `--config` lets
   `release.version_bump` decide whether a version change is held, and without it every repo is read as `at-cut`).
   Exit 0 (`automerge: true`): CI is green on `<green sha>` (step 2.7; batch groups pin the head `settle` was given, `merge-gate.md` § 9), the PR is blackhole's own
   (`<lane>/issue-N[-slug]`), and the diff touches none of the high-risk categories — run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-stacks.ts merge --repo-slug <owner/repo> --pr <N> --sha <green sha>
   --merge-method squash|merge|rebase --repo-root <abs>` first: exit `1` (mid-stack refusal, or a failed async merge) is no merge: never write `merged`; exit `3`
   leaves the PR unmerged for a pending async job; exit `0` with `"transport":"async"` and `"status":"merged"`
   means merge-async succeeded; exit `0` with `"transport":"sync"` means use `gh pr merge <flag>
   --match-head-commit <green sha>` (Gitea, GitLab: `forge-channels.md` § Gitea and GitLab; if `--match-head-commit` refuses, **STOP** this PR for the turn) where
   `<flag>` comes from `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-repair.ts merge-method --queue <abs queue.json> --repo-slug
   <owner/repo> --forge <config.forge> --issue <N>`: `--merge` when the PR has open stacked children and
   the repo allows merge commits, `--squash` otherwise; exit 3 (`hold: true`) when the repo's merge
   settings are unreadable and the PR has open stacked children: do not merge this turn (`merge-risk.md`;
   use `&&` only, never `;`). Immediately after the merge command succeeds, in the
   **same** atomic `queue.json` write that sets `status: merged`, also set `merged_by: blackhole`
   on the issue (ADR-005 — see `merge-gate.md` § 3 for why: this is the sole signal
   `V-MERGE-01`/`V-MERGE-02` attribution relies on; `status: in-flight` alone does not indicate
   blackhole itself performed the merge and must not be used for attribution).
   Exit 1: **do not merge**, unless the owner was asked and `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-approval.ts --pr <n> --head <green sha> --verdict <abs json of this output> --id PD-<n> --campaign-dir <abs .blackhole>` exits 0 (`merge-risk.md` § After the decision); then merge as on exit 0; on its exit 2, fix the input and run it again. Otherwise ensure label `needs-chef` exists (`gh label create needs-chef
   --color E4A820 --description "Awaiting Chef (owner) merge decision"` — ignore
   already-exists), `gh api -X POST repos/{owner}/{repo}/issues/<n>/labels -f 'labels[]=needs-chef'`, and if no existing comment starts
   with `needs-chef:`, `gh pr comment <n>` with the script's `comment` field. Set `queue.json`
   `notes` to `needs-chef: <categories>`, leave its `status` as it is, and **STOP** this issue's merge for the turn; ask as
   `merge-risk.md` § After the decision says. Do not re-comment while the label is already present.
   Under `merge_mode: leave-open`: skip the merge half (unchanged); still run the hold
   half on exit 1 so Chef sees why a green PR was not merged. Exit 2 (empty/malformed diff or bad flags): **do not merge** — fix the snapshot and retry.
4.5. **Main-clone freshness refresh (issue #792, mandatory)**: immediately after step 4
   succeeds, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/repo-state-guard.ts fast-forward` in the orchestrator's own main
   clone (`blackhole-state.md` § State kind per repo). `tracked` state: uncommitted `.blackhole/`
   files survive, merged with the incoming version where possible; for each `Kept local state` line,
   read `git diff HEAD -- <file>` and carry upstream-only entries over before the next state write.
   `local` state is gitignored and never involved. A non-zero exit (diverged branch, or a
   conflicting dirty file outside `.blackhole/`) changes no file: treat it as a blocker, resolve it
   via the turn-start dirty-check (`orchestrator.md` § Git & Worktree Hygiene) before this issue's
   post-merge work or any further dispatch this turn. This closes the exact gap that caused issue #792's
   incident — a stale main clone silently disagreeing with a reviewer's independent check
   right after a merge — for every facts-read that follows: this turn's remaining
   `plan-quality-gate.ts` reads and the next issue's build-in-main-clone (step 3).
4.6. **Stacked-child recovery (mandatory whenever Step 0.7 listed children)**: after 4.5's
   main-clone refresh, run `merge-gate.md` § 7's `stack-repair.ts repair --apply` once per open
   child, each with `--child-issue <N>` and `--repo-root` set to that child's own worktree, **in the
   same turn and before that child's review or CI wait**. Until it runs, every child PR is
   `mergeable: false` and displays the just-merged parent's files as its own, so a reviewer reading
   it is reading a diff that is not the child's work. The merge mode decides where it is triggered
   and what the child waits for; `merge-gate.md` § 7's recovery route names the command and the HITL
   route for each mode and landing, and is not restated here. `immediate`: right here, after 4.5.
   `gated-batch`: inside `merge-gate.md` § 4's per-issue loop. `leave-open`: triggered by the
   externally-observed merge that `merge-gate.md` § 3's carve-out reconciles, alongside that
   section's D6 sibling restack, and the child's `delivered-at-LGTM` note is revoked until recovery
   and CI finish. A non-zero exit is a blocker for that child: annotate its `queue.json` `notes`,
   follow the HITL route, and leave it for the next turn; it is never a post-merge step to skip
   past because the parent already landed. The repair prints `review_carry: true|false`; the review
   phase reads it (`phase-review.md`).
4.7. **Post-merge landing verification (mandatory)**: after 4.6's stacked-child repair, run
   `merge-gate.md` § 8's post-merge check against the branch Step 0.8 asserted. On exit `0`, write
   that branch to the issue's `merged_into` (`queue-dag.md` Field rules) — the field records a
   *verified* landing, which is why step 4, whose write only knows the merge was attempted, does
   not set it. On exit `1` the issue is terminal for the turn: leave `merged_into` absent (a
   `merged` row without it reads as an unverified landing, never as a base-ref one), set `notes`
   to `merge-landing-unverified:#<PR>@<branch>`, do not advance to `done`, and report it. A grep
   miss on the base branch is proof the merge did not land there, and the script has already
   spent the entire replication-lag retry budget before returning, so nothing remains to
   attribute the miss to. Exit `3` is the separate *verification could not run* class (§ 8): the
   git fetch or log failed, or the branch resolves to no ref, so nothing was learned about the
   landing at all — same terminal handling, `notes` set to
   `merge-landing-uncheckable:#<PR>@<branch>` instead, and the reported reason names the
   transport failure rather than the branch. Bypassed under `merge_mode: leave-open`, which never
   calls `gh pr merge` at all.
4.8. **Merged branch & worktree cleanup**: after landing verification, run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merged-branch-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root> [--lane <lane>]`
   to remove the merged branch's clean worktree (never main or caller cwd), delete its local branch
   only when its tip equals the merged PR head, and delete the remote branch unless an open
   stacked child uses it as base (a refused remote delete is reported, never fatal). A failure to
   run the script is a WARN in `notes` and never gates the next issue. `merge_mode: leave-open` is
   covered too: the orchestrator's turn-start run sweeps those branches once their PR merges. The
   same run also sweeps stale worktrees (`wt-*` under the scratch root or a registered worktree's
   `.blackhole/.tmp`, on a merged or gone own-lane branch): worktrees only, never branches, each
   refusal reported under `stale_worktrees`.
5. Post-merge: migration apply if schema PR; deploy verify per runbook
5.5. Release the issue's lane claim: `orchestrator-dispatch.md` § Lane claim and release.

## Merge paths and a target branch without protection

Every pull request the campaign merges goes through the Merge protocol above. The protocol is a procedure the orchestrator
follows, not a lock: where the forge does not protect the target branch, nothing else stops a merge that skipped a step.

| Path | What runs before it lands |
|------|---------------------------|
| `immediate` | The whole protocol, per PR |
| `gated-batch` (`merge-gate.md` § 4) | All siblings LGTM, then the whole protocol per PR, with a green target tip before each merge |
| Batched verification (`merge-gate.md` § 9) | One run on the combined branch stands for steps 1-2; every other step stays per PR |
| Merge train (`merge-gate.md` § 4) | The checks of `step`, and the wrapper in `merge_command` for the rest |
| Bottom PR of a native stack (`scripts/merge-stacks.ts`) | The whole protocol: the script is the merge call of step 4 and checks only the stack position and `merge_mode` |
| Stacked child into its parent's branch (`merge-gate.md` § 8) | The whole protocol for the child, and again for the parent, whose review must cover the head that holds the child's commits |
| One PR for several issues, or a fold (`queue-dag.md` Step 3b) | The whole protocol, with LGTM and `mergeEligible` true for **every** issue the PR closes; for a folded issue, the rule of Step 3b. One held issue holds the PR |
| Adopted PR of another lane or a bot (`phase-catchup.md`) | The whole protocol; the claim check of step 4 is what keeps two lanes apart, `merge-risk.ts` does not compare them |
| PR released from `needs-chef` | The owner's `Approve` for that head, then the whole protocol again (`merge-risk.md` § After the decision) |
| A merge script of the host repository (`merge-pr.sh`), called by hand or as `merge_command` | What that script runs, plus whatever step above it leaves out: the caller owns the difference |

These land without the gate, by design: a PR that a person merges (`leave-open`, an audit draft), the two decision files that
`decide_publish: "direct"` pushes (`decision-parking.md`), and the host repository's own checkpoint and release flows.

**What is checked, and what is only written here.** The forge refuses a merge whose head moved only when the merge call names the head, the train checks CI, base,
labels and target health, and both scripts that can merge refuse to under `merge_mode: leave-open`. The order of the steps, LGTM, the
holds and the merge risk verdict bind only because the orchestrator follows this file.

**Not covered while the target branch is unprotected:**
- a person, a tool or a CI job with write access that merges or pushes there, a bare `git push` from a branch that tracks it included
- an agent that skips a step, or runs a merge command outside this protocol: the train starts any `merge_command`, also one that checks nothing
- an outside merge without review or with red CI: `merge-gate.md` § 3 reports it only for an issue with `merge_hold` or an open `merge_after`, and never undoes it
- a direct push, which has no pull request to look at
- anything that lands while no campaign runs

Branch protection on the forge (a required pull request, required checks, no direct push) closes these where the plan offers it.
Without it, limit who may write to the repository; a local hook helps only on the machine that installed it.

## Ledger cleanup on merge

For issue N, PR P:

- The forge sync that marks the entry `merged` records a non-zero `review_iteration` as `rounds_to_lgtm` and resets it to 0, also on an entry you marked `merged` yourself
- Record the reviewed head SHAs as `reviewed_head_shas` on the `queue.json` entry, and copy the last round count (`rounds_to_lgtm`, or `review_iteration` while no sync ran since the merge) onto each ledger row for the issue as `rounds_to_lgtm` (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/review-noise-report.ts` reads it)
- `fixed-in-pr` → `resolved`, `resolved_at` set
- `open` BLOCK on merged files → file new issue or `resolved` if obsolete
- `deferred` → keep until deferred issue merges
- **Parked findings** (any issue, once per turn that merged something): forge sync settles what its rule can and parks the rest as `manual-triage`. Take the next five with `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/triage-deferred-findings.ts --manual-batch 5 --ledger <abs repo-root>/.blackhole/findings-ledger.json` (`BLOCK` first, then oldest), read each row's `file` at `origin/<target_branch>`, and give every row an end state. A `file` that is missing there may only have moved: search for the code the `summary` describes. When `file` is no path (`pr:1360`, a CI head, a plan), start from the `summary` and the row's `issue_ref` and `pr_ref`:
  - defect gone, or the search finds the code nowhere → `resolved`, `resolved_at` set
  - never a defect, or wanted → `wrong` or `intentional` with a `reason`
  - still there, and either a `BLOCK` row (always filed) or one that clears the filing gate (`V-PARETO-03`, or the bug-severity floor) → file an issue (`hunt/filing.md` § Withheld findings applies to a security row), or keep its `deferred_to_issue` when that issue is open again; then `deferred` with that `deferred_to_issue`; remove `reconciled_at` and `reconciliation_rule`
  - still there and below the gate, and not a `BLOCK` row → `not-worth` with a `reason`. Here that rules over "below-floor rows stay `open`": the reason is the record, and an open row would come back in every batch
- Run `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/staged-promotion-sweep.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root> --issue N [--package-root <issue N's plan package_root>]` (read-only; it reads `origin/<target_branch>` unless `--ref` names another ref; `--issue` scopes the sweep to the merged issue, and when `--package-root` is omitted, verified monorepo workspace package roots under `apps/*`, `services/*`, `packages/*` are inferred per entry). Each remaining `unpromoted_merged` or `target_outside_allowlist` row is recorded as a `V-AUTO-02` finding in `.blackhole/findings-ledger.json`, deferred to a forge issue per never-drop; `legacy_manifest_shape` and `manifest_unreadable` rows are reported, not repaired
- **Staged folder cleanup** (every turn, before the checkpoint, so the deletion goes out with it; also when nothing merged, because a merge made outside the campaign leaves a folder too): run `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/staged-folder-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root>` after the `git fetch`. It deletes `staged/<N>/` only when the forge says issue N is closed, `origin/<target_branch>` holds every staged document, and the manifest lists every file in the folder; no queue row is needed. Every other folder stays and is listed by reason under `kept`, also one an open pull request edits. Exit 1 or a non-empty `errors` is a WARN in `notes`, never a gate. `--issue N` adds the file or target behind the reason; `--dry-run` deletes nothing
- **Lifecycle-debt step** (gated on `docs_governance.enabled` resolving `true`): for each `campaign.repos[]` root (the single repo when there is no `repos[]`), read that root's `.blackhole/doc-health.json` `lifecycle_debt`, after a refresh when the file is stale (`blackhole-state.md` § Doc-Health Signal). When `lifecycle_debt > 0`, write one findings-ledger row (`V-DOCHEALTH-03`) for that root and defer it to a forge issue per never-drop, titled `docs-lifecycle: lifecycle debt`, through the filing commands of the Docs-lifecycle archival sweep bullet below using `pareto_line=$(bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-file.ts line --gain 4 --effort 2) || exit 1` and `pareto_label=$(bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-file.ts label --gain 4 --effort 2) || exit 1` (Priority 36). The issue body asks the implementer for one docs PR split by folder band, not one PR per doc. If an open issue with that title already exists for the root, update its body instead of opening a second. Runs once per root per campaign: skip a root that already holds a ledger row for this step with `deferred_to_issue` set or its issue open
- Under `merge_mode: leave-open`, `fixed-in-pr` rows stay `fixed-in-pr` (not
  `resolved`) until the later forge-sync observes the real external merge —
  do not resolve them prematurely at LGTM time.

## Next batch

0. **Every-n-loops kaizen interleave** (ADR-006, gated by `kaizen.enabled` — no-op when the
   `kaizen` block is absent or `kaizen.enabled: false`, per `config-template.md`'s contract
   note): when `kaizen.trigger == "every-n-loops"`, increment `hunt_state.loop_counter` (new,
   additive top-level integer field under `hunt_state`, sibling to `kinds`) as part of this
   turn's normal `hunt_state` read-modify-write. If `loop_counter % 5 == 0` (a fixed interval),
   dispatch **one** hunt wave — round-robin kind selection per the "Round-robin kind selection"
   convention (cycle `kaizen.kinds` in array order; among kinds where
   `hunt_state.kinds.<kind>.exhausted != true` and `waves - waves_at_reset < kaizen.max_waves`, pick the lowest
   `waves - waves_at_reset`, ties broken by array order) — following the full wave protocol in § Kaizen hunt dispatch below, **before**
   building the ready set in step 2. Hunted issues never displace human-authored ones beyond
   their own computed Priority rank in step 2's descending sort — this step only decides
   *whether a wave fires this turn*, not queue ordering.
1. Run forge sync, then score what it ingested unscored or changed: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-score.ts detect`; when it lists issues, score them and run `apply` per `forge-sync.md` § Score on ingest and re-score, so the batch below ranks them by their own current priority
   With `pipeline.ci_mode: async`, then run the drain pass (`ci-pipeline.md` § Drain pass).
2. Build ready set per `queue-dag.md` and take the next wave from `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/wave-plan.ts plan [--lane <pinned>]` (`planWave`: merge actions, then drain, continuing and new units in Pareto order, with the gate verdicts of `orchestrator-runtime.md` § Spawn steps as `--pace`, `--usage` and `--resource`, plus `--gh-budget` when computed). An issue it holds `unscored` is never spawned: run `detect` and `apply` for it per `forge-sync.md` § Score on ingest and re-score, then plan again. A batch built any other way (a main-chat fan-out) must pass `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/wave-plan.ts check-batch <issue,...> [--lane <pinned>]` before the spawn (`orchestrator-runtime.md` § Spawn).
3. For each selected issue, set `in-flight`, spawn worker at correct phase:
   - New issues start at **handle** or **plan** if handle complete
   - Returned-from-review start at **implement**

## Continuous Discovery of Improvements (Backlog Growth)

Paused entirely while incident mode is active (`orchestrator-runtime.md` § Incident Mode) — do not
file or schedule discoveries until incident mode exits.

- The orchestrator triages all discoveries logged in the findings ledger.
- For every codebase improvement suggestion:
  1. Calculate the Priority score: $\text{Priority} = \text{Gain} \times (11 - \text{Effort})$.
  2. If $\text{Priority} \ge 30$:
     - If not yet filed, execute `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-scope.ts create gh issue create --title "[Discovery] <Name>" --body "..."` (explain context, gain, effort, and priority score). Add the `Pareto:` line and `pareto:P*` label per `forge-sync.md` § Pareto line and label: `pareto_line=$(bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-file.ts line --gain G --effort E) || exit 1` and `pareto_label=$(bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-file.ts label --gain G --effort E) || exit 1`, the body ends with `$pareto_line`, and `--label "$pareto_label"` joins the flags.
     - Map the ledger's `deferred_to_issue` field to the new issue ID.
     - The next auto-sync step reconciles the new issue into `queue.json` as a new campaign backlog item.
  3. If $\text{Priority} < 30$:
     - Leave the findings ledger row `status: open` (low-value, below the floor). Do not file a GitHub issue to keep the backlog clean and noise-free.
- **Recurring lesson** (independent of the score above): when a finding repeats a lesson already in the ledger, tag both rows with one kebab-case name, then promote: `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/triage-deferred-findings.ts --tag-pattern <slug> --ids <id>,<id> --ledger <abs repo-root>/.blackhole/findings-ledger.json`, then `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/triage-deferred-findings.ts --promote --ledger <abs repo-root>/.blackhole/findings-ledger.json`. Promotion files one `[Kaizen] promote: <pattern>` issue for two distinct findings with the same V-code and pattern, and nothing for a pattern that already has one; when it prints a milestone to set, set it.
- **Expired exceptions** (ADR-141): once per turn run `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/exceptions.ts --file-expired --campaign-dir <abs repo-root>/.blackhole`. It files one issue for each list of exceptions whose end date has passed, and does nothing in a repository without a register. Never write an `approved-by` yourself: a person approves.
- **Agent wait** (ADR-143): once per turn, after the forge sync, run `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/agent-wait-regression.ts --campaign-dir <abs repo-root>/.blackhole`. It files one P1 issue when the median CI wait rose past the limit of `agent_wait` (`config-template.md`), and says so when there is too little to compare. When it prints a milestone to set, set it; repeat a line it prints on stderr in the turn's status line.
- **Docs-lifecycle archival sweep** (gated only on `docs_governance.enabled` resolving `true` and an existing `documentation/` directory — kaizen plays no part): run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doc-curate.ts --repo-root <abs repo root> --check`. Repeat a stderr line it prints in the turn's status line: a path it could not read keeps documents out of the archive. When it exits 1 (`N = archivable.length`):
  - If an open issue's title starts with `docs-lifecycle: archive`, update its body in place with the current `archivable` paths instead of opening a second issue.
  - Otherwise, write one findings-ledger row and file one batched issue titled `docs-lifecycle: archive N deprecated docs past the deprecation window` through the filing commands above using `pareto_line=$(bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-file.ts line --gain 5 --effort 4) || exit 1` and `pareto_label=$(bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pareto-file.ts label --gain 5 --effort 4) || exit 1` (Priority 35).
 
## Campaign complete
 
```
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-scope.ts list gh issue list --state open → []
gh pr list --state open → [] (excluding LGTM'd `leave-open` PRs, which count as delivered)
queue.json: no in-flight entries
```

When `docs_governance.enabled` resolves `true` and `documentation/` exists, also check `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doc-curate.ts --repo-root <abs repo root> --check`: do not report campaign complete while `doc-curate.ts --check` exits 1 and no open `docs-lifecycle: archive` issue exists (file it via Continuous Discovery above and continue the loop).

When an initiative in `queue.json` has a `plan_file`, also run `scripts/initiative-plan.ts` for it without `--apply` (`phase-handle.md` § Initiatives from a plan file): do not report campaign complete while it lists a milestone under `unrecorded`. A docs-only pull request records it (`initiative-outcome.md`).

When the block above is all-empty (the pre-existing `leave-open`-aware check, unchanged and
extended, not replaced), do **not** immediately declare campaign complete — first evaluate the
on-empty kaizen check (ADR-006):

```
if kaizen.enabled AND `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/improvement-loop.ts next` names a loop:
    file its issue (§ Improvement loop dispatch below)
    re-run forge auto-sync
    continue the loop (do not report campaign complete this turn)
else if kaizen.enabled AND territory not exhausted (some kind in kaizen.kinds has
   hunt_state.kinds.<kind>.exhausted != true) AND that candidate kind's
   waves - waves_at_reset < kaizen.max_waves:
    dispatch one hunt wave (§ Kaizen hunt dispatch below, round-robin kind selection)
    re-run forge auto-sync
    continue the loop (do not report campaign complete this turn)
else:
    campaign complete — proceed below
```

On campaign complete, release the keep-awake hold: `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts keep-awake
--workers 0` (`keep-awake.md`), and release the contract claim labels with
`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/release-claims.ts --campaign-dir .blackhole` (`orchestrator-dispatch.md` § Contract
claim labels), so the finished campaign leaves no `claim_labels` entry on an issue it is not working.

`kaizen.trigger` decides when hunt waves fire (ADR-006):

- `on-empty` (default) — hunts only when the backlog is empty (this on-empty check).
- `every-n-loops` — hunts on its loop count (§ Next batch step 0) and also when the backlog is empty (this on-empty check still runs so an unexhausted territory does not report campaign complete).
- `manual` — hunts only on the explicit `hunt [kind]` command (`SKILL.md` Modes table), never automatically on empty or every-n-loops.

When `kaizen` is absent or `kaizen.enabled: false`, this whole check is skipped and campaign-complete behavior is byte-for-byte identical to pre-ADR-006 (`config-template.md`'s contract note).
 
Report to user: SHIPPED summary, LEDGER OPEN count, any deferred issues filed.
Then ask, via the coordinator's `AskQuestion` convention (through `askOrPark()`, `clarify-gates.md` § C3 adapter): "Start a new
campaign?"

- **Yes** — re-fire the Campaign Launch Configuration Gate (`coordinator.md`
  § Bootstrap preflight, ADR-005) before the next orchestrator spawn, so the
  user reconfigures scope and `merge_mode` for the new campaign, and its step 6
  reopens the hunt kinds (`scripts/hunt-reset.ts`). The actor is
  the coordinator under Pattern B; under Pattern C there is no coordinator, so
  the **foreground orchestrator** (main chat) re-fires it — see
  `claude-code-native.md` § Bootstrap gate ownership. A restart is a new
  `run`-mode campaign start, so the gate applies on both patterns.
- **No** — the session ends normally; no further prompting.

## Improvement loop dispatch

`improvement-loop.ts next` reads the manifests and ledgers of a checkout and the campaign's queue:
pass `--repo-root <checkout at the tip of the target branch>` and `--campaign-dir <campaign dir>` when
the current directory is not both. It prints `loop: null` in a repo without `.blackhole/loops/`, so
this step does nothing there. Otherwise file one issue through the same `gh issue create` path as a hunt finding
(§ Kaizen hunt dispatch, step 3), labelled `ready`:

- Title: the printed `title`, unchanged; it is how the next call sees that the loop is taken.
- Body: the loop id, its `initiative` and `milestone`, the attempt budget, and "Follow
  `improvement-loop.md` § Iteration protocol". Acceptance criteria: every attempt has a ledger line,
  and `improvement-loop-verify.ts` exits 0 on the pull request.
- Score it as usual, but file it whatever its Priority: the owner asked for the loop by committing its
  manifest.

The issue then runs like any other: route, initiative design step (`phase-handle.md`), plan, implement,
review, one pull request. File one loop issue per turn. A `skipped` reason
that starts with `invalid` is a bug: file it once, unless an open issue names that loop's file.

## Kaizen hunt dispatch

Per ADR-006 § Orchestrator hunt dispatch. This subsection is the single specification for
every automatic hunt-wave trigger (§ Next batch step 0 "every-n-loops", § Campaign complete
above "on-empty") and the manual `hunt [kind]` SKILL mode (`SKILL.md` Modes table) — all three
call into the same 5-step wave protocol and the same four stop conditions below; none of them
duplicates this logic inline.

**Gated-batch mid-flight no-op (evaluate first, before any of the 5 steps):** if
`config.merge_mode == "gated-batch"` and `merge-gate.md` § 4's sequential batch procedure has
started but not finished for the current LGTM-all batch — derived via the existing
`readScope`/`issueMatchesScope` scope match (`merge-gate.md` § 1 Condition 3, `scripts/
forge-scope.ts`; never a second scope-matching implementation, `V-INT-02`): at least one
in-scope issue is already `status: merged` while at least one sibling in scope is still
`status: ready`/`in-flight` — skip this turn's hunt wave entirely. Do not consume a `waves`
increment, do not mark a dry wave, do not touch `hunt_state` at all. Re-evaluate next turn.

**Broken-journal no-op (evaluate second):** run the `deviations.ts` command of step 2 on a file that holds
`{"findings": []}`. On a non-zero exit the deviation journal cannot be read: skip this turn's hunt wave in the same way,
with no hunter spawned and `hunt_state` untouched, and report the error it prints.

### 5-step wave protocol

1. **Spawn.** Run `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/hunt-wave.ts --campaign-dir <abs repo-root>/.blackhole --kind <kind>`:
   it prints the number of this wave (`wave`), above every earlier wave and note of the kind, and the `waves_at_reset` for
   step 5. On a non-zero exit skip this turn's hunt wave like the broken-journal no-op. Spawn `hunter` with that number,
   the round-robin-selected `kind` and its territory directive
   (unscanned bands, derived from `hunt_state.kinds.<kind>.bands_done`) — 5-Field Delegation
   Contract per `orchestrator-dispatch.md` § Kaizen hunt dispatch.
2. **Dedup.** Against the ledger idempotency key `(vcode, file, line, issue_ref)` **and** open
   forge issues (title/`file:line` match) — a `CONFIRMED` finding matching an existing ledger
   row or an already-open `[Kaizen]` issue for the same `file:line` is dropped before gating,
   never re-filed. An issue that waits for acceptance is no match (`trusted-authors.md`). Then set apart what was chosen on purpose (ADR-142): save the `CONFIRMED` findings that are left as
   `{"findings": [...]}` and run
   `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/deviations.ts --repo-root <abs repo-root> --findings <abs file>`.
   Each finding it prints is covered by the deviation journal: write its ledger row with `status: intentional` and the
   printed `reason`, and never file it. The journal was readable before step 1, so on a non-zero exit correct the findings
   file and run it again.
3. **Gate + file.** Apply `V-PARETO-03` (`Priority = Gain * (11 - Effort) >= 30`) plus the bug
   severity floor: a `kind: bug` finding with `severity: BLOCK` or `severity: HIGH` always
   files regardless of computed Priority (severity-term reconciliation — the hunter's shipped
   `worker-schemas.md` contract has no `CRITICAL` tier; `severity: BLOCK` stands in for the
   ADR's "CRITICAL", per the plan's Codebase Conventions "Severity-term reconciliation"
   note). Findings that clear the gate are filed via the **existing** `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-scope.ts create gh issue create
   --title "..." --body "..."` path (the same
   mechanism § Continuous Discovery of Improvements already uses — never a second filing code
   path, `V-INT-02`) with:
   - Title: `[Kaizen] <summary>`
   - `Pareto:` line and `pareto:P*` label from `scripts/pareto-file.ts` per `forge-sync.md` § Pareto line and label (`pareto_line` closes the body, `--label "$pareto_label"`)
   - Body: `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/hunt/filing.md` template verbatim
   - Size label: effort 1–2 → `size:xs`; effort 3 → `size:s`; effort 4–6 → `size:m`;
     effort 7–8 → `size:l`; effort 9–10 **or** multi-file blast radius (any effort) →
     `size:xl` (Codebase Conventions "Size-label mid-band fill" note). If the `size:l`/
     `size:xl` label does not exist on the forge, degrade to `size:m` with a wave-note flag
     rather than dropping the filing step (never-drop-findings, `blackhole-protocol.md`).
   - The ledger row's `deferred_to_issue` is set to the new issue number on filing; `vcode`
     is written `V-HUNT-<KIND-UPPERCASE>` (e.g. `V-HUNT-QUICKWINS`, `V-HUNT-BUG` — distinct
     from the process codes `V-HUNT-01`/`V-HUNT-02`); `issue_ref` stays `null` (no "issue
     being worked" the way reactive discoveries have one).
   - Findings **below** the gate (Priority < 30 and not a bug-severity-floor override)
     stay `status: open` in the ledger — never filed, per the identical below-floor rule
     § Continuous Discovery of Improvements already applies.
   - **Backlog low-info enrichment pass** (`kind: backlog` only, after the step-3 filing loop
     above completes for this wave, before step 4): for each `CONFIRMED` low-information finding
     from heuristic 3 in `hunt/backlog.md` (`file: "issue:<number>"`, `line: 0`) that survived
     dedup, the orchestrator (not the hunter) appends a forge comment and mirrors a queue note so
     Handle/confidence gates have material on the next turn — still on the same kaizen turn, before
     § Next batch step 2 builds the ready set (skip an entry with `awaiting_acceptance` or `accepted_text`, and an issue with no entry):
     1. Post `gh issue comment <number> --body "<!-- blackhole:enrichment -->\n<structured draft from finding rationale>"` — the HTML comment delimiter makes re-runs idempotent (skip if an existing comment already contains `<!-- blackhole:enrichment -->`).
     2. Append a one-line summary to `queue.json` `issues.<number>.notes` via the normal write
        protocol (`blackhole-state.md` § Write protocol).
     Duplicate and stale-referent backlog findings follow the ordinary `[Kaizen]` filing path above;
     only low-info findings use this enrichment pass instead of (or in addition to) filing.
4. **Cap.** File at most `10` issues this wave. Excess `CONFIRMED`,
   above-floor findings stay `status: open` in the ledger — never dropped, never
   silently moved to a terminal status — to be filed in a future wave once the cap resets.
5. **Keep the report, then watermark.** When the wave filed at least one issue and `docs_governance.enabled`
   resolves `true`, run `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stage-document.ts hunt-report --issue <first filed issue> --kind <kind> --wave <n> --campaign-dir <abs repo-root>/.blackhole`:
   that issue's pull request carries the report into `documentation/audits/`. A wave that filed nothing keeps its
   findings in the ledger only. Then update `hunt_state.kinds.<kind>` atomically in the same write: merge this
   wave's `territory.bands_scanned` into `bands_done`, set `waves` to `wave` and `waves_at_reset` as step 1 printed them, set
   `last_wave_at` to now, and set `exhausted: true` when `territory.exhausted` is. Same atomic write protocol as every other `hunt_state`/ledger
   mutation (`blackhole-state.md` § Write protocol): validate via `state-write-guard.ts`
   (never `jq empty` alone), `.tmp` + `mv`, bump `refreshed_at`.
   - **Dry-wave counter.** `hunt_state.kinds.<kind>.dry_waves`: increment when this completed
     wave filed zero issues (step 3 produced nothing above the gate); reset to `0` on any wave
     that files `>= 1` issue. A wave returned with `degraded: true` leaves it unchanged: it could
     not run, so it proves nothing about the territory. It still counts in `waves`, so
     `max_waves` ends the hunt of a kind that never can run.
     When `dry_waves` reaches `3`, force `hunt_state.kinds.<kind>.exhausted = true` in
     this same atomic write.

### Stop conditions

- **Territory exhausted** — every kind in `kaizen.kinds` has
  `hunt_state.kinds.<kind>.exhausted == true` (via the hunter's own `territory.exhausted`
  signal, or via 3 dry waves below) or has reached `max_waves`: no further
  automatic hunt waves dispatch; the on-empty check in § Campaign complete falls through to
  campaign-complete.
- **`max_waves` reached (per-kind)** — while `waves - waves_at_reset >= kaizen.max_waves`
  the kind gets no wave; other, non-exhausted kinds remain eligible for round-robin selection.
  The cap is compared at each dispatch and never written as `exhausted`, so raising
  `kaizen.max_waves` reopens the kind where it stopped.
- **3 consecutive dry waves (per-kind)** — see step 5's dry-wave counter above; forces that
  kind `exhausted: true` in the same atomic write as the third dry wave.
- **Reopening** — `exhausted` lasts for the campaign. `scripts/hunt-reset.ts` clears it, with
  `dry_waves` and `bands_done`, and sets `waves_at_reset` to `waves`, for every kind in `kaizen.kinds` when a new campaign
  starts or the owner asks to hunt again (`coordinator.md` § Bootstrap preflight, steps 5 and 6).
  Restate its one line; exit `1` changes nothing, so report it and go on.
- **Gated-batch mid-flight no-op** — see above; a per-turn skip, not a per-kind exhaustion —
  no counters are consumed and no wave is counted dry.

## Phase label

On entering merge/fix triage, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/phase-label.ts --set loop --issue <N> [--pr <P>] [--wave <W> --run-id <id> --lane <lane>]` (`forge-sync.md` § Phase labels); run `--clear` when merged, closed, or released.
<!-- GENERATED by scripts/build.ts from src/references/phase-loop.md — do not hand-edit -->
