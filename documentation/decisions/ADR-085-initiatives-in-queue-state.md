---
type: adr
decision_kind: architecture
summary: "queue.json gains an optional root-level initiatives section (topic, status, milestones with issues, touch_paths, depends_on, pr, status) and entries gain initiative and milestone_id; state-write-guard refuses an incoherent initiative; a queue without them is unchanged; this reverses ADR-004's 'x-initiative not applicable' row for the construct, not for the Workflow loop"
status: accepted
review_trigger: "on a change to the initiatives schema or its guard rule, on a second state file for initiatives being proposed, or on the pilot comparison of issue-unit and milestone-unit waves"
created: 2026-12-11
last_updated: 2027-01-02
related:
  - documentation/decisions/ADR-004-adaptive-phase-routing.md
---

# ADR-085: Initiatives live in queue.json state

## Status

accepted — 2026-12-11, owner direction recorded for issue #2172.

## Context

ADR-004's Appendix maps mercure's `x-initiative` and `x-archive` to "not-applicable": multi-session
tracking above campaign scope. The campaign now plans a milestone, a bundle of issues delivered as
one reviewable unit, as one wave unit, and needs a durable record of which issues belong to which
milestone, which milestones depend on which, and which PR delivers each. Today the only
groupings are `group_*` (issues sharing one PR, written from a wave receipt), the forge
`milestone` title (a label synced every turn) and `milestone_plan_id` (an epic milestone plan).
None names an initiative above the per-issue route.

## Decision

1. `queue.json` accepts an optional root-level `initiatives` object keyed by initiative id:
   `{topic, status: proposed | active | done, milestones[]}`. A milestone is
   `{id, issues, touch_paths?, depends_on?, pr?, status: pending | in-flight | merged | closed}`.
2. A queue entry accepts `initiative` and `milestone_id`, both or neither.
3. `state-write-guard.ts` validates the section and the entry fields on every `issues` write and
   refuses an incoherent initiative, judged on the written queue whether or not it changed. The
   rule is the same shape as the `group_*` rule.
4. A queue with neither the section nor the fields behaves exactly as before.
5. The name `milestone` is not reused: `milestone` stays the forge title, `milestone_plan_id` stays
   the epic milestone plan, and `milestone_id` is the initiative milestone. These field names are
   frozen here.
6. The orchestrator stays the sole writer of `queue.json`; initiative bookkeeping stays out of PR
   branches.
7. Wave planning (`planWave`, `scripts/lib/wave-group.ts` `milestoneUnits`): a milestone is eligible when
   its initiative is `active`, its status is `pending` or `in-flight` and every `depends_on` milestone is
   `merged` (widened, see § Post-acceptance amendments, #2713). Its runnable issues of one route chain and step are one unit keyed by the lowest member, in
   one slot, whatever `pr_sizing.mode` is; a member with another chain or step is held
   `milestone-mismatch`. R5 and R6 judge the milestone, never each issue, and a milestone is never
   re-split to fit a budget.
8. A listed issue leaves its milestone for the wave without failing the initiative: a done entry is
   `closed`, an entry held by another lane, open PR or session is `claimed-elsewhere`, an entry naming
   another initiative or milestone is `moved`. An issue absent from the queue is not a drop.
   `wave-plan.ts plan --record-milestones` appends `{issue, reason, at}` to the milestone's optional
   `dropped` array through the write guard, never edits `issues` and repeats nothing. A permanent drop
   (`closed`, `moved`) counts toward closing the milestone: it is set `closed` when every listed issue has
   left permanently. A `claimed-elsewhere` drop is transient and keeps the milestone pending (see § Post-acceptance amendments).
9. `campaign-status.ts --json` carries `initiatives`: per initiative `id`, `topic`, `status` and
   `milestones[]`, each with `id`, `status`, `pr`, `issues`, `merged`, `open`, `dropped` and `blocked_by`
   (`depends_on` ids still open, #2713), counted from the queue entries; `[]` when the queue has no section.

### Design step

`scripts/lib/initiative-design.ts` (`designInitiative`) and the read-only `scripts/initiative-design.ts`
propose milestones for the issues that carry no initiative. The design step never claims (§ Claim timing). The CLI is read-only
unless called as `--apply --activate --initiative <id> [--topic <t>]`, the sanctioned write after owner sign-off: it installs
`initiatives.<id>` (`status: active`, milestones `pending`, issues unclaimed) through `installStateFile` (snapshot, prune,
guard). It writes exactly the proposal `--initiative <id>` prints: started milestones of an existing initiative stay
verbatim, pending ones are replaced, and a member of another initiative's milestone is never proposed; a re-run over an
unchanged queue writes nothing. Exit 1 for a cycle, an over-budget milestone, nothing to propose, a `done` initiative or
a refused write; exit 2 for `--apply` without `--activate` (or the reverse), without `--initiative`, `--topic` without
them, an empty `--topic`, or a `--topic` that renames an existing initiative. The CLI holds no sign-off logic.

`--extend --initiative <id>` (`designExtension`, `applyExtension`) adds the free issues to an initiative without designing
it again; designing again is for when the grouping itself should change. Every existing milestone keeps its id, place, issues
and `depends_on`, and one that takes nothing is not changed. The surface rule below sees the not started, non-drain `pending`
milestones as groups it never merges or shortens (`FixedGroup`): a candidate tries them first, the closest link winning, and
joins one while the budgets hold for the issues it still reserves, else it goes to a new milestone numbered after the highest
existing one. A milestone with an issue that stays alone, one missing from the queue, or two topics takes nothing, and nor does one
whose issues have all left. One that lists a dropped issue which is free again takes others, not that one, which goes to a new
milestone. An issue that an open non-drain milestone lists counts as that milestone's, for what depends on it and for its edges,
even when a drain or a milestone that is over lists it too; those two add no issue-level edges. An issue whose entry names another
initiative or milestone no longer counts for an open milestone that lists it, so one that two open milestones list and whose entry
names one of them counts for that one only. A dependency on a member of a `pending` milestone can be met, so its dependent is a candidate
(the member itself is `excluded` as `pending-milestone`). A join that would make a milestone wait on itself, counting
milestone-level edges (the open drains a new milestone waits on included, and those of a milestone whose issues have all left)
and issue-level edges, is refused. A free issue whose new milestone would still close a cycle through an existing one is
left out and the rest is proposed. The run then tries the issues still free again on its own result, until none finds a place, so
a second run adds nothing; what is left by then is `excluded` as `would-cycle`. `cycles` and the budgets judge only what the run
proposes. An issue held elsewhere stays reserved in an open milestone only. The output adds `extended`, and `milestones` holds the new ones. A run with nothing to add writes nothing (`applied: false`). Exit 1 also for
a `paused` or plan-file initiative, printing included; exit 2 for an unknown initiative or with `--topic`, `--perpetual`,
`--brief`, `--stop-rules`, `--drain` or `--resume`.

- **Candidates**: `ready` entries with no `initiative`/`milestone_id`, `pr`, `dispatch`, `park_kind`,
  `in-progress:*` label or hold (an `agent:*` label is no claim, see § Post-acceptance amendments). Other `ready`
  entries are `excluded` (`has-initiative`, `has-pr`, `claimed`, `held`, `unmet-dependency`, `started-milestone`,
  `pending-milestone` and `would-cycle` under `--extend`); a
  dependency on an open non-candidate excludes transitively.
- **Topic**: `epic:<epic_parent>`, else `plan:<milestone_plan_id>`, else the `app:*` labels with the
  `kind/*` labels, else none. Two topics never share a milestone.
- **Surface**: inside a topic, and among the issues without one, `groupBySurface` joins the issues whose narrowed
  `touch_paths` overlap, that share an `area` label, that belong to one epic or milestone plan, or that depend on each
  other inside one forge milestone. A join that would make a milestone wait on itself, through an issue between two of its
  own, is refused. An issue with no `ac_count` or with `migration_slot: true` stays alone.
- **Budget**: `max_loc`, `max_files` and `max_domains` end a milestone; its number of issues does not (`MILESTONE_BUDGETS`,
  `sizingForInitiative`). Each multi-issue milestone passes `checkGroupPlan`, keeping `over-budget` findings only.
- **Order**: summed stored `pareto.priority` descending, then summed effort, then lowest lead, with
  dependencies first; a cycle is emitted anyway and listed in `cycles`.
- **Output**: `{candidates, milestones, excluded, cycles}`; a milestone is the `InitiativeMilestone`
  shape plus `topic`, `priority`, `effort`, `unscored`, `budget`. Exit 0 clean, 1 with a cycle or a
  budget finding, 2 on a usage error or unreadable queue.

A `ready` entry carrying a label of `ownerHoldLabelsOf` is excluded as `held`, as one carrying the default park label is.

A milestone that is not `pending`, or whose issues already carry its `milestone_id`, is started: a re-run
never proposes its issues again (`started-milestone`) and new ids continue after the highest started one; a pending
milestone is re-designed, so its id is reused. `--extend` keeps the pending ones too.
`scripts/initiative-design.ts --initiative <id>` reads that initiative's milestones; without the flag it reads every initiative's.

### Topic join

Off unless `wave_scheduling.pr_sizing.topic_issues` is set (`joinTopics`, `scripts/lib/wave-group.ts`).

- **What joins**: after the surface rule, whole milestones of one topic. Each new one goes into the first that takes it:
  the not started, non-drain `pending` ones in their order, then the earlier new ones by lowest issue. No milestone is
  split, two existing ones never merge, and one that the surface rule made larger than the limit stays as it is. An
  issue without a topic, and a milestone of two topics, are never joined this way.
- **Limit**: `topic_issues`, or the `max_issues` of `initiatives.<id>` when that is smaller. `max_loc`, `max_files`,
  `max_domains` and `max_criteria` hold as for the surface rule, and so does the refusal of a milestone that would wait
  on itself.
- **Unknown size and paths**: as in the surface rule, an issue without a known size counts as `m`. With `max_loc` at 600
  lines, three such issues fill a milestone, whatever the limit is. An issue with no `touch_paths` adds no file and no
  domain; a default path counts as the path it names. With `solo_paths` set, an issue with no
  `touch_paths` or with a default path stays alone instead.
- **Who stays alone**: every reason of § Design step except a missing `ac_count`. Such an issue joins by topic only, and
  the milestone that holds it takes more by topic only. Its group plan still lists criteria for it, which the planner
  writes.
- **Determinism**: the order above depends on the issue numbers and the milestone order only. A second `--extend` on its
  own result has no free issue left to join, so it adds nothing.

### Claim timing

`scripts/initiative-claim.ts --initiative <id> --milestone <id>` claims one milestone when its plan starts.
The milestone must be eligible as for wave planning (initiative `active`, milestone `pending` or `in-flight`,
no open dependency) or the script exits 1 and labels nothing. Per listed issue, in order: absent from the
queue is `unsynced`; done is dropped `closed`; naming another initiative or milestone is `moved`; a remote head
naming the issue (not the initiative's own `initiative/<id>-` branches) is `claimed-elsewhere`, and an
unreadable `git ls-remote` fails the run; else `ForgeAdapter.claim(issue, lane)` labels it
`in-progress:<lane>` under the host lane (`--lane <name>`, `catchup.lane`, else `claude`, matching
`agent_claim.py`'s `blackhole/` → `claude` mapping; `HELD` drops `claimed-elsewhere`, `CLOSED` drops `closed`).
The host lane's own `agent:*` / `in-progress:*` labels (from `catchup.lane`, `--lane <name>`, or the legacy
claude/blackhole fallback) are not held: they count as own through `ClaimGuard.ownLanes`. An entry nobody works on that waits for the owner (with the answered owner decisions applied, `hasOwnerHold` matches against `ownerHoldLabelsOf` — or `ownerGateLabelOf` as well when the entry is `blocked` — or a `blocked` entry's `waitReason` is an owner wait, by the queue or by the forge snapshot the claim reads) is listed under `held`: it is not
claimed anew and stays in the milestone; a label or claim ref it already had is kept. The next claim run of the
milestone takes it once it is free. Claimed entries gain
`initiative` and `milestone_id`, the milestone becomes `in-flight`, each drop is logged in `dropped` and
`issues` is never edited. The output lists each claimed issue's existing plan, design note and staged
manifest under `reuse`. `--release` removes that host-lane `in-progress:<lane>` label (`--lane`, `catchup.lane`,
else `claude`) and writes nothing.

### Plan file

An owner may keep the plan of an initiative in the repository, in `documentation/milestones/<name>/plan.json`. The format is
blackhole's own, published as `schemas/initiative-plan.json`. `scripts/initiative-plan.ts` (`scripts/lib/initiative-plan.ts`)
joins it with the queue. Example, after the first milestone shipped:

```json
{
  "schema_version": 1,
  "title": "Faster dashboard",
  "milestones": [
    {
      "id": "measure",
      "title": "Measure the slow pages",
      "state": "done",
      "issues": [301],
      "taken_by": "blackhole",
      "pull_requests": [310],
      "finished_at": "2026-12-20T09:00:00.000Z",
      "result": "Three pages take more than 2 s"
    },
    {
      "id": "cache",
      "title": "Cache the totals",
      "depends_on": ["measure"],
      "issues": [302, 303]
    },
    {
      "id": "import",
      "title": "Import in the background",
      "depends_on": ["cache"],
      "document": "documentation/milestones/faster-dashboard/import.md"
    }
  ]
}
```

- **Who owns what**: the file owns the plan (which milestones exist, their order, dependencies and results). The queue owns
  the run (which issue is claimed, by whom, in which pull request). `initiatives.<name>.plan_file` is the link.
- **One entry per milestone** holds everything about it, so a result is one change in one place. A key the schema does not
  name is the owner's and survives every write.
- **What is taken**: a milestone keeps its id when it is `open`, nobody else is named in `taken_by`, `handover` is not
  `false`, its issues are all in the queue or closed on the forge, and its dependencies are over or taken too. Each other
  open one is listed with its reason. Whether the initiative should run now is the owner's call at sign-off.
- **Write-back**: the pull request that ships a milestone carries its `state`, `issues`, `pull_requests`, `taken_by`,
  `finished_at` and `result`. It is written when the pull request opens, so the review covers it and an approval is not
  voided by a later commit. On the default branch the result therefore appears with the code, and a pull request that is
  closed leaves no trace.
- **Several pull requests**: a milestone that lands in more than one is `started` until every issue is done. When the last
  ones merge side by side none of them can say so. The next run lists the milestone as `unrecorded`, and the campaign does
  not end before it is recorded. An issue the plan adds after the start also keeps it `started`.
- **Two campaigns**: the claim and the write-back both re-read the file and stop when somebody else took, started or finished
  the milestone, or the file no longer has it. The claim also stops on a milestone the campaign itself finished. It reads the
  main clone, so it is as fresh as the last fast-forward; the write-back reads the branch of the pull request.
- **Trust**: the texts of the plan reach agents, so each is one line and the playbook treats it as data. `document` stays
  inside the repository. A plan file behind a symbolic link is not read or written.
- **No drains**: a linked initiative gets its milestones from the plan only, so `initiative-design.ts --drain` is refused too.
- **Nothing left to take**: when nothing has started either, the initiative leaves the queue, unless it is paused or has a
  brief or stop rules. Then the command fails, because a later run would create it active and without them.
- **End**: `done` is final in the queue, so a linked initiative is `perpetual` while the plan holds a milestone the queue
  could not take, and ends like any other once it could take them all.
- **No plan file**: nothing changes. When other initiatives have one and this name does not, the command fails, because a
  misspelled name would otherwise plan the same work twice.

## Alternatives Considered

- **Reuse `group_*`.** Rejected: a group is issues sharing one PR, written from a receipt, and
  requires two or more members present in the queue. A milestone may list issues not yet in the
  queue and carries dependencies and a PR of its own.
- **Reuse the forge `milestone` field.** Rejected: it is a title the forge sync rewrites every
  turn, so a campaign-owned value would be overwritten.
- **A separate `initiatives.json`.** Rejected: a second state file needs its own write-guard entity
  key and archive retention, and the cross-reference to `issues` can be judged atomically only
  when both live in one file.
- **The mercure `Workflow` loop for initiatives.** Stays rejected (PM-110): it depends on a
  Claude-Code-only surface.

## Consequences

- Later milestones read the model; renaming a field after merge costs a rebase of every stacked
  branch.
- Every queue writer already spreads the parsed root, so a section survives a rewrite; the guard
  now runs one more pure check on every `issues` write, a no-op without the section.
- ADR-004's Appendix row for `x-initiative` and `x-archive` is amended for the construct (see its
  Post-acceptance amendments); the parity rows PM-109 and PM-110 follow.

## Post-acceptance amendments

- 2027-01-02 (#4159): § Topic join brings back, as an opt-in with its own limit, the topic packing that the amendment of
  #3840 removed: a backlog of small unrelated issues became milestones of one issue, each with its own pull request and
  CI run. Example: with `topic_issues: 5`, five `app:web` + `kind/bug` issues of size `xs` in three top-level folders are
  one milestone instead of five. `pr_sizing.solo_labels` is added beside `solo_paths` for work that must stay alone and
  that no path names. The other option was to lower `join_threshold` so that the labels alone join issues. It was not
  taken: the threshold is fixed, it would change every repository, and it would not stop at a number of issues.

- 2026-12-28 (#3927): § Design step gains `--extend`. Designing again was the only way to put newly `ready` issues into
  milestones, and it plans every pending one anew: ids pass to other issues and groups an owner signed off break up. Example:
  with `M1` and `M2` pending, a new issue on the surface of `M1` now joins `M1`, or opens `M3` when `M1` is full. Making the
  plain re-run keep pending milestones was the other option: it would leave no way to regroup.
- 2026-12-28 (#3190): the size checks refuse only a unit of two or more issues, by owner ruling. One issue is no longer
  refused at the implement step because its plan is large; the overrun, the 12 plan tasks of the amendment below included,
  stays an advisory at plan time. The splitting rule says that size alone never splits a single concern, and the refusal
  asked for that split. Keeping the refusal and writing it into the splitting rule was the other option: it protects the
  reviewer from a very large pull request, but its children cannot be reverted alone.
- 2026-12-28 (#3926): an issue that waits for the owner is neither designed into a milestone nor claimed. The labels that
  hold it come from one reader, `ownerHoldLabelsOf` (`decisions.owner_gate.pending_label` plus the new `hold_labels`),
  shared by the wave plan, the design step and the claim; the claim reports such an issue under `held`, apart from
  `dropped`, so the next claim run of the milestone takes it once the owner answered. `hold_labels` is separate because a repository may mark
  issues that wait for a decision with another label than its pull requests carry.
- 2026-12-28 (#3840): § Design step groups by surface, by owner ruling. Before, one label topic was packed five issues at a
  time whether they shared a file or not, and issues without a topic joined on a shared path only when both were `xs` or `s`
  and named the same file. Example: 12 `xs` issues on `web/list.tsx` were three milestones and are now one; two issues that
  share only their labels are two. `max_criteria` rises from 12 to 60 for a milestone, because 12 criteria are four or five
  issues, which is the old limit under another name. The later size checks (`wave-plan` R6, `group-check`, `plan-quality-gate
  --budget`) use the same budgets for a claimed milestone of two or more issues, or they would refuse what the design
  proposed; a lone issue keeps the limit of 12 plan tasks. Raising `max_issues` to 20 was the other option; it still cuts by
  count.
- 2026-12-28 (#3839): § Design step no longer excludes an issue for its `agent:*` label. That label routes an issue to a
  lane and claims nothing, so a backlog that is routed first had no candidate. A milestone can therefore hold issues of
  several lanes; `scripts/initiative-claim.ts` drops the foreign ones when it claims. A `--lane` filter in the design was
  the other option: it needs new CLI surface for what the claim step already does.
- 2026-12-23 (#2724): § Plan file. It reverses the second half of point 6 for a linked initiative only: the milestone's
  result is written in the pull request that ships it. The orchestrator is still the only writer of `queue.json`. The other
  option was to write the result on the default branch after the merge. It was rejected because it needs a push to a branch
  that workers never push to, and the plan would claim results that a failed push lost.
- 2026-12-22 (#2689): a milestone accepts `drain` (`prs`, `stale_hours`) and is then a drain milestone: it finishes open
  pull requests before the milestones that depend on it start. `initiative-design.ts --drain` adds one, every milestone
  designed while it is open depends on it, and a re-design never drops it. Point 7's rule that a parent is over once its
  issues are done does not hold for it: the forge sync sets it `closed` when its exit condition holds, because an old pull
  request may belong to no listed issue. "No activity" reads the pull request's update time, as the claim lease does,
  but not the update made by the campaign's own stale notice: posting it would otherwise end the drain. A pull request that
  no worker can move, because it waits on the owner or merges after one that does, does not count. Counting it was rejected: a release gate held until the test
  coverage is complete would then block the coverage work that lifts the hold.
- 2026-12-22 (#2713): point 7's `depends_on` opens when the parent milestone is over: `merged`, `closed`, or every issue it
  lists done or moved away. No script writes `merged`, so a parent that delivered everything ended `closed` and blocked its
  dependents for good. Until then an unstarted issue of the waiting milestone is held `milestone-dependency`, except a
  `priority:P0` issue, the fix of a red trunk, an issue that a milestone free to plan lists, and whatever one of these depends on.
  `blocked_by` in point 9 follows the same rule. A re-design drops an ended parent that never started and its id from the milestones it keeps.
- 2026-12-22 (#2709): an initiative accepts `stop_rules` (`max_consecutive_failures`, `min_kpi_delta`) and the status
  `paused`. Example: with `{ "max_consecutive_failures": 2 }`, pull requests #310 and #314 of `cashflow-v3` are closed
  unmerged. The next forge sync records `paused` with "max_consecutive_failures 2: 2 in a row, last: pull request #314
  closed unmerged" and parks one owner decision; the wave plan holds its issues and still plans the other initiatives.
  The sync writes the pause because it runs every turn, while a wave plan may be read-only. The owner answers and
  `initiative-design.ts --resume --initiative cashflow-v3` sets it active again. The rules live in `queue.json` only: a loop
  manifest already names its initiative, and two places could disagree. An absolute
  error-rate ceiling is not supported: an error rate can be the metric of a loop, and `min_kpi_delta` pauses on one that got worse.
- 2026-12-22 (#2711): the write guard logs what the campaign decides, with the reason, to `.blackhole/decisions.jsonl`, and
  `campaign-status.ts activity` sums it per initiative. The lines come from the difference between two versions of
  `queue.json`, not from a call in each script: agents also edit the queue by hand, and every write already passes the
  guard. A worker's run time exists nowhere else, since its `dispatch` stamp is cleared at triage.
- 2026-12-22 (#2710): an initiative accepts an optional `brief` (`problem`, `goals`, `not_goals`, `success_kpi`).
  `scripts/initiative-design.ts --brief` sets it and `scripts/initiative-claim.ts` prints it rendered, for the prompts of
  every planner, implementer and reviewer of its milestones. It is capped at 1500 characters, since each of them pays for it.
- 2026-12-22 (#2707): a milestone member with `group_demoted` is planned alone, one issue and one pull request, and the
  other members stay one unit. Point 7 still holds for wave planning, which never splits a milestone to fit a budget: only
  the over-budget demotion after a plan does (`phase-plan.md` § Checklist).
- 2026-12-22 (#2692): `scripts/initiative-design.ts --apply --activate --initiative <id>` installs the approved proposal as
  `initiatives.<id>` through `installStateFile`, replacing hand-written queue edits; see § Design step.
- 2026-12-14 (#2353): `scripts/initiative-claim.ts` takes `--lane <name>`; labels of the host lane (`catchup.lane`,
  `--lane`, or the legacy claude/blackhole fallback) count as own via `ClaimGuard.ownLanes` instead of dropping the
  issue `claimed-elsewhere`. A `claimed-elsewhere` drop is transient: it keeps the milestone pending and the next
  claim run re-evaluates it (re-claimed if freed, replaced by `closed` if closed). Only permanent drops (`closed`,
  `moved`) close a milestone. The claim label stays `in-progress:initiative` (claiming under the host lane is tracked in #2360).
- 2026-12-14 (#2360): `scripts/initiative-claim.ts` claims and releases milestone issues under the resolved host lane
  (`--lane <name>`, else `catchup.lane`, else `claude`) instead of the fixed `initiative` lane, replacing
  `INITIATIVE_LANE` with `DEFAULT_INITIATIVE_LANE = 'claude'` and `resolveInitiativeLane(hostLane)`. Milestone PRs
  opened on the campaign implementer's branch (`blackhole/issue-N` for the default `claude` lane, or `<lane>/issue-N`
  for an explicit host lane) now match `agent_claim.py enforce --apply` without manual label edits. The alternative
  (Option 2: exempting `in-progress:initiative` in `agent_claim.py`) was rejected because it would diverge from
  `contributor-contract.json`'s canonical lane list and weaken cross-lane mutual exclusion by letting any lane PR
  override an initiative claim.
