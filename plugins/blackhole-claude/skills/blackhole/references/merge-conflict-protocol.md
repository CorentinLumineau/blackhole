# Rebase & Conflict Preflight — Classification, Resolution, Escalation

Owns the entire merge-conflict handling algorithm (issue #450): whether a PR's conflict against
its base (`target_branch`, or the parent branch of a stacked child) can be resolved autonomously,
and if so, how. No merge-eligibility logic lives here — `merge-gate.md` owns `mergeEligible()`;
this doc runs strictly *after* that gate passes and *before* `phase-loop.md` § Merge protocol step 1. `phase-loop.md`, `implementer.md`, and
`orchestrator.md` consult this doc by pointer; none of them restates the classification rule or
the resolution procedures inline.

## Trigger — Step 0.5

Runs once `merge-gate.md` § 1 `mergeEligible(issue)` returns `true` (`phase-loop.md` § Merge
protocol step 0) and before step 1's `headRefOid` check, for `merge_mode: immediate` and
`gated-batch` (within § 4's per-issue sequential loop). No longer bypassed under `merge_mode:
leave-open` (ADR-026 D5 narrowed the old blanket bypass): this section now also runs for
`leave-open` PRs as part of that mode's merge-readiness dry run, and again as a targeted restack
when `merge-gate.md` § 3 observes a `leave-open` PR merged externally
(`merge-gate.md` § 3 "Restack on observed human merge", D6) — rescanning the campaign's other
open PRs against `target_branch`'s new HEAD and running this same protocol per PR that would now conflict.
Only the terminal `gh pr merge` call and `mergeEligible()`'s admin-scheduling conditions remain
bypassed for `leave-open`; a human still merges the PR itself manually.

`gh pr view <n> --json mergeStateStatus,mergeable`. `mergeable == "MERGEABLE"` (or an unfamiliar
`mergeStateStatus` — see the plan's Execution Strategy note on `gh` version drift) → proceed to
step 1 unchanged, zero extra cost. `mergeable == "CONFLICTING"` → run the protocol below. The
`rebase` drain step (`drainStep`, `scripts/lib/pareto-order.ts`) enters here too. For either one, a
PR stacked on an open parent takes § Stacked child while its parent is open before any worker is
spawned.

**Behind but clean.** `mergeStateStatus == "BEHIND"` with `mergeable == "MERGEABLE"` means the PR has
no conflict and only lags its base. Refresh it on the forge, with no worktree, local merge or
rebase: `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pr-update-branch.ts --repo-slug <owner/repo>
--forge <forge> --pr <n> --expected-head-sha <headRefOid>`, passing the `headRefOid` just read.
It makes one server-side merge of the base into the head, guarded by that sha. Never force-push.
Exit `0` (`UPDATED`): the head changed and CI reruns, so STOP this issue's merge for the turn, as
`restack` does. Exit `3` (`UNSUPPORTED`, Gitea and GitLab), `STALE-HEAD`, `CONFLICT` or `FAILED`:
proceed unchanged to step 1 or the protocol below, and never retry more than once in a turn.

## Classification rule (explicit — the threshold is stated, not left to worker judgment)

A conflict hunk is **mechanical** iff it matches one of:

1. **Generated build-output tree.** The conflicting path is one the project's own committed
   build/codegen step regenerates deterministically from source (this repo:
   `scripts/lib/build/paths.ts`'s `COMMITTED_TARGET_TREES`, the list `isGeneratedBuildPath` also feeds the V-STACK-02 filter — `.cursor/`, `.claude/`, `skills/`,
   `.agents/build/`, `plugins/` — plus the assembled `workflows/campaign-chains.js`: resolve its parts in
   `workflows/src/campaign-chains/` first, then rebuild). Resolution is **self-verifying**: discard both sides' conflict
   markers, run the project's build command, and require it to exit `0` and be idempotent
   (running it a second time produces a byte-identical tree) before trusting the regenerated
   file — never trust the path alone.
   The regenerated documentation indexes (`documentation/INDEX.md`, `documentation/plans/INDEX.md`,
   and `documentation/reviews/INDEX.md` — `REGENERATED_PATHS` members, ADR-055)
   belong here too, but only in blackhole's own repo (Scope-1): discard both sides, run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/generate-doc-index.ts --write`, then require
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/generate-doc-index.ts --check` to exit `0`. The script resolves the plugin
   checkout root and takes no `--repo-root`, so in a consumer repo a conflicted index is
   class 3 (pure two-sided insertion), per ADR-055 A4.
2. **Recognized lockfile** (`bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, or
   the project's equivalent). Resolution: discard both sides, regenerate via the project's
   install command.
3. **Pure two-sided insertion.** Both `<<<<<<<`/`>>>>>>>` sides *add* content at the same anchor
   point and neither side deletes or modifies a line the other side also touches (e.g.
   changelog/list appends). Resolution: keep both insertions, ours-then-theirs order, remove
   conflict markers. **Exception, an `APPEND_ONLY_PATHS` file (ADR-055)**: its table is sorted by id, so put
   the kept rows in ascending id order, whichever side they come from. A hunk where both sides replaced
   only the `last_updated:` date belongs here too: keep one line, with the later date.
4. **Import-block reordering** with no changed import targets — only ordering/whitespace differs
   within an import/require block. Resolution: keep the union of imports, run the project's
   format/lint autofix command to normalize order.

Every other hunk is **semantic** — including, explicitly, any conflict where both sides changed
the *same* numeric/derived literal (counter, threshold, version pin) to different values. This
repo deliberately does **not** attempt automatic delta computation for that pattern (see the
plan's Decision Record) — always block.

A file can carry a mix: resolve every mechanical hunk in it first (`git add` once the file has no
remaining conflict markers); if any hunk in the file is semantic, the file — and therefore the
whole rebase attempt — cannot be `git add`ed clean. Capture the semantic hunks' content (`file`,
line range, verbatim conflict-marker excerpt) before aborting.

## Sorted insert (structural fix, distinct from the classification rule above)

Classification item 3 above tells a worker how to *resolve* a pure two-sided-insertion conflict
once it happens. Sorted insert instead reduces how often it happens at all, for one specific
append-only shape: a table whose new rows carry a value (a path, an id) that varies row to row.
Rebuilding the row block in sorted-by-that-value order on every write — instead of appending at
the tail — lands two concurrent branches' new rows at *different* offsets in the file whenever
their sort keys fall into *different gaps* between existing rows, so the branches no longer both
modify the same anchor line. Two ids landing in the *same* gap still race for that one anchor —
the separation this buys is per-gap, not universal.

Two production consumers, same technique, different keys and different primitives (V-INT-02 —
the row-splitting *idiom* is shared, the parse/render functions are not, because the two files'
column schemas differ):

- `documentation/decisions/INDEX.md` — sorted by a key its header picks
  (`scripts/lib/check-common.ts`, issues #743, #1390): the path for a blackhole header
  (`appendIndexRowIfAbsent`), the `ADR-\d+` token for an ADR-style header
  (`appendAdrIndexRowIfAbsent`), both through the shared `insertRowSorted` tail. The root
  `documentation/INDEX.md` is regenerated whole from frontmatter, never appended to (issue #832).
  See `doc-governance.md` § INDEX.md Maintenance, "Row order (issue #743)" for that consumer's
  write-up.
- `documentation/reference/decision-log.md`'s Records table — sorted by the numeric id in the
  PR/Issue cell (`insertRecordRowsSorted`/`recordSortKey`, `scripts/decision-log-append.ts`,
  issue #874). Both are byte-order comparators (plain numeric/string comparison, never
  `localeCompare`) — the guarantee only holds if every machine computes the same position for
  the same row, which a locale-dependent collation cannot promise.

**This is not a complete fix for decision-log.md specifically.** Two new rows still race for the
same anchor line whenever their sort keys fall into the *same* gap of the existing table — sorting
only separates rows that land in different gaps. The campaign processes issues roughly by
priority, not by ascending issue number, so a given wave's open PRs typically bank decision
records whose ids are scattered across many different gaps in the existing range (most of the
observed issue #874 conflicts were exactly this shape), and sorted insert resolves those cleanly.
The gap every id eventually lands in past the table's current maximum — the tail — is the one gap
every future id shares, so the residual case is concretely: two concurrent branches whose new ids
both exceed every id already in the table. That case is narrower than the pre-fix baseline (it
needs both ids to be the campaign's two highest in flight, not merely two ids that differ) and it
is already classification item 3 above — mechanical, not semantic — so it resolves by keeping both
rows in ascending id order.

**Do not extend either technique — sorted insert or a `merge=union` `.gitattributes` driver — to
a table where a row can be *modified* in place, only to one where rows are only ever added.**
`decision-log.md` itself is a caution about applying a whole-file rule at the wrong granularity:
the Records table is append-only, but the file's own frontmatter `last_updated:` field is
modify-in-place — every write bumps it to the run date. A `merge=union` entry for this file was
evaluated as a second leg and rejected for exactly that reason: `merge=union` applies to the
whole file, and on a rebase where two branches ran on different calendar dates, it would union
the two conflicting `last_updated:` lines into two literal `last_updated:` keys in one frontmatter
block instead of a visible conflict — silent corruption is a worse failure mode than the
mechanical conflict it would occasionally replace. Sorted insert avoids this because the script
that performs it is region-aware (it only ever rebuilds the row block; the frontmatter field is
a separate regex replace) — a git merge driver is not.

## Attempt strategy — cap 2 (reuses `orchestrator-runtime.md` § Error Classification's existing
2-retry-then-reclassify convention; no new configurable threshold)

- **Attempt 1**: first, if the PR is stacked on a parent that is still open, do not rebase or
  cherry-pick: follow § Stacked child while its parent is open. An adopted PR (its queue entry has `adopted`) is
  never rebased or force-pushed (ADR-084): `git merge origin/<target_branch>` into it. Next, if `queue.json`'s
  `merge_after`/`depends_on` shows an issue that (a) this issue
  depends on and (b) merged *after* this issue's worktree branch point — the stacked-branch
  signal is already known — do not rebase or cherry-pick: follow § Stacked child after its parent
  merges (the one authoritative procedure for that symptom). Otherwise, attempt a
  plain `git fetch origin <target_branch> && git rebase origin/<target_branch>`.
- If Attempt 1 conflicts: classify every hunk per the rule above; resolve every mechanical hunk.
  If all hunks in every file resolve mechanically, `git rebase --continue` and finish (this
  attempt succeeded — do not consume Attempt 2).
- Attempt 2 (cherry-pick) serves only a non-stacked branch whose rebase conflicts turn out to be
  squash-base shaped; a stacked child never reaches it. If any hunk is semantic **and** the
  stacked-branch signal was not already known at Attempt 1 (i.e. this looks like it might be the squash-base symptom rather than a genuine semantic
  conflict — git shows the same file/lines conflicting that a squashed predecessor also touched):
  `git rebase --abort`, then **Attempt 2**: identify this branch's own unique commits
  (`git log <original-branch-tip>...<pre-rebase-merge-base>` or the equivalent walk back to the
  worktree's original branch point) and `git cherry-pick` only those onto a fresh checkout of
  `origin/<target_branch>`. Re-classify any resulting conflicts the same way.
- If Attempt 2 also leaves a semantic hunk, or Attempt 1's semantic hunk was not
  stacked-branch-shaped (a genuine content conflict): stop. Do not attempt a third strategy.

## Stacked child while its parent is open

Applies when the parent PR is open (`parent-landed`, `merge-gate.md` § 7) and either the child's
queue entry has a stack edge or its PR's base on the forge is the parent branch: a restack that
conflicted has moved the base without recording the edge. `CONFLICTING` is then a conflict with the
parent, not with `target_branch`. Never use a rebase or a force-push here: a rebase onto
`target_branch` replays the parent's commits and drops the recorded `parent_tip_sha` from the
child's history, so the repair after the parent's merge refuses with `not-ancestor`.

1. The orchestrator runs `stack-repair.ts restack --apply` in the child's worktree (full command:
   `phase-loop.md`, the `restack` row). A refusal that row does not name goes to the owner with the
   printed reason, and no worker merges. It also handles a parent whose history was
   rewritten, which a plain merge does not. Exit `0` means the child is up to date and recorded: no
   worker is needed.
2. Only on `restack conflict`, spawn the worker (a conflict-resolution dispatch, § Worker delegation)
   with the parent branch named in the Objective. In the child worktree it runs
   `git fetch origin && git merge origin/<parent_branch>`, resolves each hunk per
   § Classification rule and § Hot files and generated trees, commits the merge, does the
   § Post-resolution discipline build, and makes a normal push. A semantic hunk goes to
   § Blocker surfacing.
3. The orchestrator runs the same `restack --apply` again, which records the new parent tip.

## Stacked child after its parent merges (squash included)

The squash-base symptom above is the same one a stacked child hits (`queue-dag.md` Step 3b): the
parent's branch commits are not ancestors of the squash commit on the target branch. The child is
never rebased or force-pushed; its own commits are replayed by merging the target branch in.
`scripts/stack-repair.ts repair --apply --child-issue <N>` does the retarget (REST, with a base
read-back), the replay merge and the fast-forward push, and `merge-gate.md` § 7 owns the command
and its flags; `parent-landed` there answers "has the parent landed?" from the forge, never from ancestry. This section owns only the conflict case: when the replay reports conflicts nothing
is pushed and the child worktree has no merge in progress (the replay runs through `git merge-tree`,
so there are no conflict markers to edit). The worker starts the merge itself in the child worktree:
`git fetch origin && git merge origin/<target_branch>`. Each conflicted file is then resolved per
§ Hot files and generated trees below, then `git add`, the merge commit, a normal push, and the
Post-resolution discipline build.

The body link switches from `Part of #<N>` to `Closes #<N>` once the child targets
`config.target_branch`: `gh api -X PATCH repos/<repo>/pulls/<N> -f body="<body with Closes #<N>>"`.

## Hot files and generated trees (single rule)

Generated build trees and version-carrying manifests change in every PR, so sibling and stacked
branches always conflict on them. Resolution:

- Generated trees: the Classification rule's item 1 above is the only rule (discard both sides,
  rebuild, idempotency check).
- Source files: a real 3-way resolution that keeps both sides' intent. Never apply `--ours` or
  `--theirs` to a whole source file.
- `package.json`: keep the target branch's other changes (dependencies etc.). The `version` follows
  the repo's `release.version_bump` (`config-template.md`): under `per-pr`, set it to
  `max(target_branch, child)`, bumped above the target's; otherwise (`at-cut`, or nothing declared)
  keep the target's `version` and never author a bump, because only the release cut bumps. The
  other version-carrying manifests follow from the build.

## Post-resolution discipline (mandatory even when no conflict occurred)

Per PR #510's evidence: after **any** successful rebase or cherry-pick — conflict-free or
resolved — always run the project's build command once and commit the result if it changed,
before the Quality gate (lint+test) and push. Stale committed build output relative to freshly
rebased source is a latent conflict for the *next* PR, not a fixed one.

## Worker delegation (5-Field Delegation Contract)

1. **Objective**: rebase/cherry-pick PR #P of issue #N onto current `origin/<target_branch>`, naming its head
   branch `<headRefName>` and head commit `<headRefOid>` (`gh pr view <P> --json headRefName,headRefOid`): an adopted or
   reopened PR has another head than `${lane}/issue-N`. For an adopted PR, merge `origin/<target_branch>` into it. For a
   stacked child, merge a branch into it instead and name that branch: `origin/<parent_branch>`
   (§ Stacked child while its parent is open) or `origin/<target_branch>`
   (§ Stacked child after its parent merges). Resolve
   mechanical conflicts per the rule above; escalate on any semantic hunk.
2. **Output format**: `worker-schemas.md` implementer contract — `status: complete` (rebase or merge
   succeeded, pushed) or `status: blocked, escalation_trigger: merge_conflict_semantic,
   conflict_hunks: [...]`.
3. **Scope boundaries**: git/build/lint/test commands only in a worktree that starts at the PR's head commit: the
   existing `wt-<issue>` or `wt-<issue>-conflict-<headRefOid>` when its `git rev-parse HEAD` is `<headRefOid>`, else a new one (never one opened from
   `origin/<target_branch>`: it does not hold the PR's commits, and the push would erase them):

   ```bash
   git -C <repo-root> fetch origin <headRefName>
   bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/review-worktree.ts --repo <abs repo-root> --commit <headRefOid> --path <abs scratchpad>/wt-<issue>-conflict-<headRefOid>
   ```

   No git hook runs in that new worktree, since a relative `core.hooksPath` would run the hooks the PR brings: run the project's
   lint and test commands there yourself.

   After the worker returns, the orchestrator removes that new worktree (`git -C <repo-root> worktree remove <worktree>`)
   once its HEAD is what `git ls-remote origin refs/heads/<headRefName>` prints: no sweep removes a detached one after a squash merge.

   Under `route.worker_isolation`, the worker's isolation worktree (`phase-implement.md` § Blocked worktrees), started on
   the existing branch, replaces both; its hooks stay on, those of the PR included. No edits outside conflict resolution and the mandatory rebuild.
4. **Tool guidance**: `git fetch`, `git rebase`/`git cherry-pick` (`git merge` for a stacked child),
   the project's build/lint/test commands, and one push to the head branch, which works from a detached HEAD and
   refuses a head that moved (a stacked child or an adopted PR pushes without the lease flag):

   ```bash
   git -C <worktree> push --force-with-lease=<headRefName>:<headRefOid> origin HEAD:refs/heads/<headRefName>
   ```

5. **Stop condition**: branch pushed and green (complete), or a captured, non-empty
   `conflict_hunks[]` returned (blocked) — never a silent partial state.

Full gate spec: `implementer.md` § Conflict Resolution Gate.

## Ledger recording

One `V-MERGE-03` (INFO) row per mechanically-resolved hunk, appended `status: resolved`
immediately (audit trail, not a defect — mirrors how `V-MERGE-01`/`V-MERGE-02` record drift for
audit, not remediation). `file`/`line` identify the hunk; `summary` names which of the 4
mechanical classes matched.

## Blocker surfacing (semantic conflicts)

`git rebase --abort` (or `cherry-pick --abort`, or `merge --abort` for a stacked child) — leave the
worktree/branch exactly as it was
before this preflight ran. `queue.json`: `status: blocked`,
`notes: "merge-conflict-semantic:<file1>,<file2>,..."`. The captured `conflict_hunks[]` (file,
lines, excerpt) travels in the worker's return to the orchestrator, which hands it to
`coordinator.md`'s HITL handling — per ruling **R-003**, the owner sees the actual conflicting
content, not just an issue number.

## Edge cases

| Scenario | Resolution |
|---|---|
| `mergeable` is an unfamiliar value on an older/newer `gh` | Treat only `CONFLICTING` as the trigger; anything else proceeds to step 1 unchanged (conservative default) |
| Every hunk in a conflicting PR is mechanical | Resolved in Attempt 1, `V-MERGE-03` rows logged, merge protocol proceeds at step 1 with the new HEAD |
| Mixed mechanical + semantic hunks in one file | Mechanical hunks resolved and staged; the file still can't be `git add`ed clean because of the semantic hunk, so the whole attempt aborts (no partial merge state left behind) |
| Stacked branch (`merge_after` predecessor merged after this branch's point), plain rebase would conflict | Follow § Stacked child after its parent merges (merge the target branch into the child) — never a rebase or cherry-pick |
| Stacked child, parent PR still open, conflict with the parent branch | Follow § Stacked child while its parent is open (`restack --apply`, then merge the parent branch into the child if it conflicts) — never a rebase or force-push |
| Non-stacked branch, but rebase conflicts turn out to be squash-base shaped anyway | Attempt 1 (plain rebase) fails, Attempt 2 (cherry-pick) recovers |
| Both attempts exhausted, semantic hunk remains | `status: blocked`, hunks surfaced, no third attempt |
| `BEHIND` and `MERGEABLE`, forge update refused or unsupported | `pr-update-branch.ts` returned `UNSUPPORTED`, `STALE-HEAD`, `CONFLICT` or `FAILED`: carry on at step 1 (or the conflict protocol) exactly as before; the refresh is an optimisation, never a gate |
| `merge_mode: leave-open` | Preflight runs as a merge-readiness dry run (ADR-026 D5) and as a post-external-merge sibling restack (D6) — but the campaign never calls `gh pr merge` itself; a human still merges the PR manually once ready |

## Consulted by

- `phase-loop.md` § Merge protocol, Step 0.5 (between step 0 and step 1, including under
  `merge_mode: leave-open`'s merge-readiness dry run, ADR-026 D5).
- `merge-gate.md` § 3 "Restack on observed human merge" (D6) — a targeted re-run against sibling
  PRs after an externally-observed `leave-open` merge.
- `implementer.md` § Conflict Resolution Gate — the worker-side procedure.
- `orchestrator.md` § Human-in-the-Loop (HITL) & Blocker Gating — the semantic-conflict blocker
  class.
- `orchestrator-dispatch.md` § Escalation dispatch — the `merge_conflict_semantic` branch (routes
  to HITL, never to `investigator`).

None of these five files duplicate the algorithm above inline — they cite this doc by pointer.
<!-- GENERATED by scripts/build.ts from src/references/merge-conflict-protocol.md — do not hand-edit -->
