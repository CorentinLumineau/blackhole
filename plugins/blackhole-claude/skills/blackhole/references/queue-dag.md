# Queue DAG — Schema + Scheduling

Path: `.blackhole/queue.json` (gitignored at runtime).

## Schema

```json
{
  "refreshed_at": "2026-07-04T12:00:00.000Z",
  "campaign_started_at": "2026-07-04T10:00:00.000Z",
  "pipeline_detection": {
    "actionman_workclaude": false,
    "checked_at": "2026-07-04T12:00:00.000Z"
  },
  "user_queue_order": [301, 298, 275],
  "initiatives": {
    "cashflow-v3": {
      "topic": "epic:298",
      "status": "active",
      "brief": {
        "goals": ["The dashboard opens in under 1 s"],
        "not_goals": ["Change the import format"]
      },
      "stop_rules": { "max_consecutive_failures": 2 },
      "milestones": [
        {
          "id": "m1",
          "issues": [301],
          "touch_paths": ["lib/cashflow/**"],
          "pr": 310,
          "status": "merged"
        },
        {
          "id": "m2",
          "issues": [302, 303],
          "touch_paths": ["app/(app)/cashflow/**"],
          "depends_on": ["m1"],
          "pr": null,
          "dropped": [
            { "issue": 303, "reason": "closed", "at": "2026-07-04T11:30:00.000Z" }
          ],
          "status": "in-flight"
        }
      ]
    }
  },
  "issues": {
    "298": {
      "title": "Cashflow v3 epic",
      "phase": "handle",
      "status": "blocked",
      "depends_on": [],
      "blocks": [301, 302],
      "worktree": null,
      "pr": null,
      "migration_slot": false,
      "touch_paths": ["lib/cashflow/**", "app/(app)/cashflow/**"],
      "size": "xl",
      "epic_parent": null,
      "review_iteration": 0,
      "notes": "awaiting PO sign-off"
    },
    "302": {
      "title": "Cashflow v3 forecast view",
      "phase": "implement",
      "status": "in-flight",
      "depends_on": [301],
      "blocks": [],
      "worktree": ".worktrees/issue-302",
      "pr": null,
      "migration_slot": false,
      "touch_paths": ["app/(app)/cashflow/**"],
      "size": "m",
      "epic_parent": 298,
      "initiative": "cashflow-v3",
      "milestone_id": "m2",
      "review_iteration": 0,
      "notes": null
    }
  }
}
```

### `--entity-key` shape note (issue #796)

`queue.json`'s `issues` is a **keyed object** (`{"298": {...}, ...}`), while
`findings-ledger.json`'s `findings` is an **array**. `state-write-guard.ts`'s `--entity-key`
flag already handles both shapes generically — `countEntities()` branches on
`Array.isArray(value)` vs. `Object.keys(value).length` internally
(`scripts/lib/state-write-guard.ts`) — so `--entity-key issues` and `--entity-key findings`
take the identical CLI invocation shape; no separate jq idiom or invocation form is needed
per file. This note exists only because that generic handling is not obvious from the flag
name alone. A first write may use either shape, but a rewrite against a live file is refused
when the container type (`array` vs `object`) differs from the live one, and an `issues` key
must be a positive issue number.

## Field rules

The published JSON Schema is `schemas/queue.json` at the plugin root. A field added here is added there in the same PR.

**Root-level fields** (siblings of `refreshed_at`/`campaign_started_at`, not per-issue):

| Field | Values | Notes |
|-------|--------|-------|
| `pipeline_detection` | `{ actionman_workclaude: boolean, checked_at: ISO8601 }` \| absent | Optional (ADR-026); absent ≡ `{ actionman_workclaude: false, checked_at: null }`. Cached campaign-level detection of an installed ActionMan/workclaude review pipeline on the consumer forge, refreshed once per turn by `forge-sync.md`'s sync sequence — never re-derived per PR. `merge-gate.md` §6 `pipelineVerdict()` reads this cached flag to decide whether its C1 check applies at all |
| `user_queue_order` | number[] \| absent | Owner pins only: issues the owner ordered ahead of the Pareto order (`clarify-gates.md` queue reorder, launch-gate scope order). Forge sync never writes it, so an ingested issue is ordered by its stored Pareto priority; absent or `[]` means pure Pareto order. Legacy ingest-appended entries are removed by `scripts/queue-migrate.ts` (§ Legacy values) |
| `open_agent_prs` | `{number: number, draft?: boolean}[]` \| absent | Open agent pull requests on the forge as the last forge sync read them (`isAgentPr`, same predicate as `scripts/claim.ts`, including other lanes' pull requests whose queue entries have `pr: null`), sorted by number; `draft` absent means not read, never a draft. When the open list could not be read and the pull request window is cut off, the earlier entries that no read shows as closed are kept. `scripts/wave-plan.ts` counts these (excluding drafts held by an answered owner decision and PRs already marked `merged` locally) toward `wave_scheduling.max_open_agent_prs` |
| `initiatives` | `{<initiative id>: {topic, status, plan_file?, perpetual?, brief?, stop_rules?, pause_reason?, resumed_at?, failed_prs?, milestones[]}}` \| absent | Optional; milestone-sized bundles of issues an initiative runs through the queue. `status` is `proposed` \| `active` \| `paused` \| `done`; only an `active` one gets units. `perpetual: true` (`initiative-design.ts --perpetual`) keeps it from ever becoming `done`. `plan_file` is the plan file its milestones were taken from (`scripts/initiative-plan.ts`): that file then owns the plan, this section only the run, and `perpetual` is set while the file holds a milestone the queue could not take. `brief` is `{problem?: string, goals?: string[], not_goals?: string[], success_kpi?: string}`, one-line texts of at most 1500 characters rendered: the scope every planner, implementer and reviewer of the initiative is given (`scripts/lib/initiative-brief.ts`), set with `initiative-design.ts --brief`. `stop_rules` is `{max_consecutive_failures?: number, min_kpi_delta?: number}` (`phase-handle.md` § Stop rules), `pause_reason` is set exactly while `paused`, `resumed_at` is when the owner last resumed it, and `failed_prs` is `{pr, at}[]`, its pull requests closed unmerged since the last merged one, written by the forge sync. Each milestone is `{id, issues: number[], touch_paths?: string[], depends_on?: string[], pr?: number \| null, dropped?: {issue, reason, at}[], drain?: {prs?: number[], stale_hours?: number}, status}`: `drain` makes it a drain milestone, over by its exit condition and not by its issues (`phase-handle.md` § Drain milestones); `id` is unique within the initiative, `issues` is a non-empty duplicate-free list of positive issue numbers, `depends_on` names other milestone ids of the same initiative (acyclic, never itself); `dropped` records an issue that left the milestone (`closed` or `moved` permanently, `claimed-elsewhere` transiently) without editing `issues`, and `status` is `pending` \| `in-flight` \| `merged` \| `closed` (`INITIATIVE_STATUSES`, `MILESTONE_STATUSES` in `scripts/lib/campaign-status/queue.ts`). `state-write-guard.ts` refuses a malformed section, judged on the written queue (`blackhole-state.md` § Write protocol). Absent means no initiative runs through this queue |

**Per-issue fields** (`issues.<n>.*`):

| Field | Values | Notes |
|-------|--------|-------|
| `phase` | `handle` \| `plan` \| `implement` \| `review` \| `done` | Current lifecycle phase. `state-write-guard.ts` refuses any other value |
| `status` | `blocked` \| `ready` \| `in-flight` \| `merged` \| `closed` | Scheduling state; `state-write-guard.ts` refuses any other value, and the status page lists an active entry with one under **Unknown queue status** rather than dropping it. `merged` alone does not say *which* branch the PR landed on — that is `merged_into` below, and only a row carrying it has a verified base-ref landing |
| `review_iteration` | number | Review loop counter (default 0); see `review-core.md` |
| `rounds_to_lgtm` | number | Optional; the final `review_iteration` at merge, written by the forge sync together with the reset (`phase-loop.md` § Ledger cleanup on merge) |
| `reviewed_head_shas` | string[] | Optional; head SHAs a review was run against, recorded at merge |
| `notes` | string \| null | e.g. `awaiting-user-clarification`, `awaiting-plan-approval`, `awaiting-design-approval`, `awaiting-ruling-recheck`, `awaiting-audit-pr #P` (the audit ran; its draft PR waits for the owner, `audit-route.md`), `awaiting-owner-on-return` (parked for `/blackhole decide`, `decision-parking.md`), `waiting-on-trunk-fix`, `merge-conflict-semantic:<file1>,<file2>`, `overlap with #N`, `linked-pr-landed #P` (the entry's own PR merged while the issue stays open: owner decision parked, never dispatched), `pr-closed-unmerged #P` (informational: the PR was closed unmerged and the entry went back to `ready`), `environmental-blocker:<step>` (a delivery command failed on the environment; the entry stays `ready` for a retry), and four drain tokens the merge gate writes when it refuses (`merge-gate.md` § Refusal note tokens): `ci-red` (a required check failed: `ci-fix`; the CI fix loop writes it too), `restack` (the base moved: `rebase`), `artifact-unpromoted` (the review artifact is missing: `promote-artifact`), `label-missing` (a required PR label is missing: `fix-metadata`), and `recheck-released owner-decision PD-NN` / `recheck-released blocker-landed #N,#M` (informational: forge sync released a blocked entry whose owner decision was answered or whose blockers landed, `forge-sync.md` § 5) |
| `park_kind` | `needs-owner` \| `awaiting-decision` \| `blocked/<reason>` (reason: lowercase letters, digits and hyphens, at most 40) | Optional. The park label the campaign wants on the entry. `backlog-hygiene.ts run` adds it while the entry is `blocked` and never removes a park label, so one the owner set by hand is never stripped and a stale one is cleared by a person. No park step writes the field yet. Absent or malformed: no park label is planned |
| `pr_facts` | `{state, verdict, mergeable, read_at, draft?, verdict_read?}` \| absent | Optional; written by the forge sync for an entry with a numeric `pr` (`forge-sync.md` § 5). `state` is `open` \| `merged` \| `closed-unmerged` \| `folded-into` \| `unknown`; `verdict` is the `ai-review:*` suffix or null (null too for a label older than the head, `forge-sync.md` § 5); `mergeable` null means not computed or not read, never clean; `draft` absent means not read, never a draft. CI is not cached |
| `ci_watch` | `{pr, head, state, awaiting_since, settled_at, stuck?}` \| absent | Optional; the remote CI of `pr` on the commit `head`, written only by `scripts/ci-drain.ts` under `pipeline.ci_mode: async` (`ci-pipeline.md`). `state` is `awaiting-ci` \| `ready` \| `needs-fix` \| `merged`. `drainStep` reads it while `pr` is still the entry's: `awaiting-ci` holds the merge, `needs-fix` plans a `ci-fix`. `stuck: true` (set by `nextCiWatch` once an `awaiting-ci` head has waited `STUCK_AFTER_MS`, cleared by a new state or head) makes `drainStep` hold the entry as `owner`, so `rest` is no longer `wait-ci` for it (`ci-diagnosis.md` § Stuck head) |
| `recheck_at` | ISO8601 \| absent | Optional; written by the forge sync on an owner-gated blocked entry whose issue comments it read and found no usable `Owner decision` comment (none, the one that already released it, or one not newer than this mark); a comment must be newer than `recheck_at` to release; a later read happens only after the issue changes |
| `recheck_decision` | `PD-NN` \| absent | Optional; the pending decision whose comment released the entry, so one comment releases an entry once |
| `awaiting_acceptance` | `true` \| absent | Written by the forge sync alone while the issue's author is not trusted and the owner has not accepted the issue ([trusted-authors.md](trusted-authors.md)). The entry stays `blocked`, and a finished one keeps the mark; the state write guard refuses it as `ready`, `in-flight` or with a `dispatch` |
| `held_from` | `{status, notes}` \| absent | The wait or note the entry had when `awaiting_acceptance` was laid over it: `status` is `ready` \| `blocked`, `notes` a string or null. The forge sync gives both back with the acceptance |
| `accepted_text` | string \| absent | Digest of the title and body the owner accepted; a different text waits again (same section) |
| `dispatch` | `{receipt_id, role, step, at}` \| absent | Optional live worker stamp, written through the state guard at spawn and cleared at triage. A stamped entry is held `running` and is never dispatched again. The guard accepts a new or changed stamp only when `wave-receipt.json` holds the unit for that `role` and `step` and the stamp carries that receipt's `receipt_id` (V-WAVE-02) |
| `ac_count` | number \| absent | Optional; the number of acceptance criteria in the issue body (`parseAcCount`, the length of `acceptanceItems` in `scripts/lib/acceptance-criteria.ts`, whose JSDoc holds the counting rules). Refreshed by the forge sync |
| `depends_on` | number[] | Issue numbers that must be merged/closed first; bidirectional sync with forge issue bodies via [forge-sync.md](forge-sync.md) §6.5 write-back |
| `landed_deps` | number[] \| absent | The `depends_on` numbers outside the queue that the forge sync read as closed or merged ([forge-sync.md](forge-sync.md)); any other number outside the queue is unmet |
| `forge_deps` | object \| absent | Optional; `{synced: string[], body_cross: string[]}` written only by `scripts/pr-deps-sync.ts --apply` ([forge-sync.md](forge-sync.md) § 6.8): the PR's forge dependency view after the last sync (`#<issue>` keys — GitHub/Gitea edges join issue to issue —, `owner/repo#N` cross-repo) and the cross-repo body lines it pushed. The base of the two-way merge that tells a forge-removed edge from a newly queued one `forge_deps.read_at` (ISO) is when a pre-PR issue's blockers were last read; those with no PR yet are mirrored too, native only, oldest read first (§ 6.8). |
| `forge_parent` | `{synced: number \| null, read_at?: ISO8601}` \| absent | Optional; written only by `scripts/pr-deps-sync.ts --apply`: the parent issue the forge listed this issue under at the last sync (null: none) and when it was read. Base of the three-way merge between `epic_parent` and the forge's native sub-issue link; a forge-added parent becomes `epic_parent` only, never `depends_on` ([forge-sync.md](forge-sync.md) § 6.8) |
| `low_roi_asked` | boolean \| absent | Optional; set by the orchestrator when it takes a planner `low_roi` halt (`phase-plan.md` § Planner return format) and never cleared. The planner does not halt an entry that carries it, and the forge sync keeps it |
| `merge_hold` | boolean | Optional (ADR-005, default `false`); when `true`, blocks this issue's PR from merging regardless of LGTM status. Distinct from `depends_on`: `depends_on` gates when implementation may *start*, `merge_hold` gates only when the PR may *merge*. Consulted by `merge-gate.md`'s `mergeEligible()` |
| `merge_after` | number[] | Optional (ADR-005, default `[]`); issue numbers whose PR must merge before this issue's PR may merge. Resolves on `status: merged` **OR** `status: closed`, mirroring the exact satisfaction rule `depends_on` already uses (Step 2 below). Distinct field from `depends_on` — a merge-time-only gate, not an implementation-start gate; not forge-synced (queue.json-only for v1). Consulted by `merge-gate.md`'s `mergeEligible()` |
| `stacked_on` | number \| null | Optional (issue #794, default `null`); the issue number whose branch this issue's PR is based on, when the PR is stacked on a sibling rather than targeting `config.target_branch`. Written at stack creation, never inferred afterwards from a live `baseRefName` read, which stops being trustworthy the moment the parent lands. The four edge fields (this one, `stacked_on_pr`, `parent_branch`, `parent_tip_sha`) always name one parent: `stack-repair.ts restack --apply` replaces all four, and `repair --apply` sets them to null once the child is off its parent |
| `stacked_on_pr` | number \| null | Optional (default `null`); the canonical stack edge: the open PR number this issue's PR is based on. Unlike `stacked_on` it can name a PR that has no queue issue (the owner's own PR, another session's PR), so an external parent is representable (`stacked_on` is then null). Written at stack creation, in the same atomic write as `stacked_on` when the parent is a queue issue. Overlap against every open PR in the repo, not only queue rows, is read from the open-PR snapshot (`scripts/lib/open-pr-snapshot.ts`, `scripts/lib/stack-overlap.ts`) |
| `parent_branch` | string \| null | Optional (default `null`); the head branch of `stacked_on_pr`, recorded with it. It is the branch the child's PR targets; for a queue parent it is the open PR's `headRefName` (`<lane>/issue-<stacked_on>`, defaulting to `blackhole/issue-<stacked_on>`) |
| `parent_tip_sha` | string \| null | Optional (issue #794, default `null`); `stacked_on`'s branch tip, captured by `git rev-parse` **at stack creation**. It is the merge base the post-merge stacked-child replay merge uses (`merge-gate.md` § 7). When it is `null`, `stack-repair.ts repair` derives the base from the merged parent PR's `head.sha` (the merge base of the child and `refs/pull/<N>/head`) instead of refusing. Written only by `scripts/stack-repair.ts` (`capture`, `restack` and `repair` with `--apply`), run by the orchestrator (`blackhole-state.md` § Single-writer invariant) through the state-write-guard |
| `pareto` | `{gain, effort, priority}` \| absent | Optional; parsed by the forge sync from the issue body's `Pareto: gain=G effort=E priority=N` line (`scripts/lib/pareto.ts`: `priority = gain * (11 - effort)`, buckets P1 >= 70, P2 50-69, P3 30-49, P4 < 30), synced every turn, never hand-edited. Absent when the body has no valid line; such an issue sorts last in its wave |
| `not_before` | `YYYY-MM-DDTHH:MMZ` \| absent | Optional; the time of the issue body's `Not before:` line (§ Not before line), synced every turn, never hand-edited. Until then `claim.ts` and `initiative-claim.ts` do not claim the issue and `wave-plan.ts` holds it `not-before`; once it has passed the field holds nothing. Work under way is not taken back |
| `milestone` | string \| null | Optional (ADR-005); the issue's forge milestone **title** (not number), synced from forge every turn (`forge-sync.md` § 5 — never hand-edited). Consumed by `merge-gate.md` § 1 Condition 3 for gated-batch scope matching against `config.json`'s `scope_milestone` |
| `labels` | string[] | Optional (ADR-005, default `[]`); the issue's forge label names, synced from forge every turn (`forge-sync.md` § 5 — never hand-edited). Consumed by `merge-gate.md` § 1 Condition 3 for gated-batch scope matching against `config.json`'s `scope_labels` |
| `merged_by` | `"blackhole"` \| absent | Optional (ADR-005); set **only** by `phase-loop.md` § Merge protocol step 4, in the same atomic write that sets `status: merged` — a causal marker meaning "blackhole's own orchestrator executed this merge." Absent (not `false` — absent) means "not merged by blackhole in this session" (either not merged at all, or merged by an external actor). This is the sole signal `merge-gate.md` § 3 uses to attribute `V-MERGE-01` vs `V-MERGE-02` — deliberately **not** `status: in-flight`, which reflects concurrent worker activity unrelated to who called `gh pr merge` |
| `merged_into` | string \| absent | Optional; the branch the PR was **verified** to have landed on, written by `phase-loop.md` § Merge protocol **step 4.7** after `merge-gate.md` § 8's post-merge check passes — never by step 4, which knows only that the merge was attempted. Absent means *unverified*, never "the base ref": a stacked merge that legitimately landed on a sibling branch records that branch here, and a landing verification that failed records nothing, so neither is mistaken for the other. Only a value equal to `target_branch` is a base-ref landing |
| `blocks` | number[] | Inverse index (optional, for display) |
| `migration_slot` | boolean | True if issue owns schema migration |
| `group_demoted` | boolean \| absent | Set on every member by `record-group.ts --demote`, and on the one that `record-group.ts --split` takes out; such an issue is never proposed for a group again (`proposeGroups`), is planned alone when an initiative milestone lists it, and a receipt unit of two or more members naming it is refused by `record-group.ts`. Absent is groupable |
| `touch_paths` | string[] | Glob patterns for conflict detection |
| `epic_parent` | number \| null | Child issues link to parent epic |
| `kind` | `"audit"` \| absent | Optional; set by the forge sync when the issue carries a label of `audit_scope_labels` (`config-template.md`), refreshed every turn, absent on every other entry. `wave-plan.ts` gives it the one-step `audit` chain (`audit-route.md`) |
| `route` | object \| absent | Optional (ADR-004); absent == today's behavior (`plan_mode: full`) for an entry with no own open PR; an own open PR with no `route` drains to worker step `router` first (`phase-review.md` § Own-lane PR with no recorded route); the orchestrator runs `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-route.ts attempt --campaign-dir <abs .blackhole> --issue <N>` on each such router spawn, which counts `router_attempts` and, at the second spawn (`ROUTER_ATTEMPT_LIMIT`), writes the note `awaiting-user: router never recorded a route` so `drainStep` holds the entry for the owner; recording the route clears the counter and that park note (a different note stays). See `### \`route\` object` subsection |
| `rulings_checked_at` | number \| absent | Optional (issue #422); absent ≡ `0`. The rulings ledger (`documentation/reference/product-principles.md`) frontmatter `rulings_revision` this issue was last validated against — monotonic, never decremented, written only by the orchestrator (single-writer, `blackhole-state.md`) in the same atomic write as the phase transition it accompanies. Set from a planner return whose `ruling_conflicts: []` (`worker-schemas.md` § Rulings ledger (read-input)). Staleness predicate `stale(I)`, the single definition every consumption site cites (`orchestrator.md` § Ruling Re-Check Gate, `orchestrator-runtime.md` § Triage): `stale(I) ≡ ledgerPresent AND docs_governance.enabled AND (I.rulings_checked_at ?? 0) < ledger.rulings_revision` — absent ledger or the config flag `false` means the predicate never fires, byte-identical to today's behavior |
| `group_id` | string \| absent | Optional; names the group of issues that ship in one pull request (`wave_scheduling.pr_sizing`, `config-template.md`). Written on every member by `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-group.ts --campaign-dir <dir>` from an accepted wave receipt's unit `members` (the lead is the lowest number), after `wave-plan.ts check` accepts the proposal and before the group's lead is dispatched, through the guarded write protocol. When a unit's members differ from the group they carried, the script dissolves the old group, clears its fields on whoever left, and lists the unit in `changed`: a plan already written for the old group no longer fits, so set every issue in its `was` that is not done back to `phase: plan`, `status: ready`, and plan it in the next wave instead of dispatching it. It never dissolves a group with a pull request, a dispatch or a member `in-flight`: a unit that would exits 1 and records nothing, so propose the wave again with that unit's members in `skips`. `record-group.ts --demote <lead>` clears all three fields on every member and sets `group_demoted` (`phase-plan.md` § Checklist). The guard judges the written queue, changed or not, and refuses an incoherent group: a member that is absent, ungrouped, or carries another `group_id`, `group_lead` or `group_members` (`blackhole-state.md` § Write protocol). A non-lead member turns `in-flight` on its lead's receipt unit when that unit lists it in `members` and its own `group_members` equals that list. Absent is one-issue-one-PR |
| `group_lead` | number \| absent | Optional; the member issue whose branch and PR carry the group. Written with `group_id`, identical on every member |
| `group_members` | number[] \| absent | Optional; every issue number of the group, the lead included. Written with `group_id`, identical on every member |
| `initiative` | string \| absent | Optional; the `initiatives` key of the initiative that claimed this issue. Set together with `milestone_id`, never alone. Distinct from the forge `milestone` title and from `milestone_plan_id`. The guard refuses an id the `initiatives` section does not hold |
| `milestone_id` | string \| absent | Optional; the `id` of the milestone of `initiative` that lists this issue in `issues`. Written with `initiative`. The guard refuses an unknown milestone or one that does not list the issue |
| `last_review` | `{status, head_sha, at}` \| absent | Optional; the campaign's own review verdict for the entry's `pr`, written at review triage by `scripts/record-review.ts` (`phase-review.md`). `status` is `approved` \| `changes_requested` \| `rethink`; `head_sha` is the reviewed head. On a PR that closes several issues it is written on every open entry with that `pr`. The forge sync gives no verdict of its own: it copies the newest one, and the highest `review_iteration`, to an open issue that joined the PR later, keeps it on an open PR, and clears it when the PR closes unmerged, the entry switches to another own PR (both also reset `review_iteration` to 0), or the verdict's `head_sha` no longer matches the PR head (a fix-round, `ci-fix` or `rebase` pushed code, so the new head is reviewed again). An `approved` verdict alone survives a moved head, and only while `notes` carry `artifact-unpromoted` or the entry's `adopted.stage` is `carry` and git shows that nothing but promoted artifacts was pushed since `head_sha` (`promotionGap`), so a `promote-artifact` docs commit does not loop back to review; any other push, or one git cannot read, does. `pr_facts.verdict` stays the `ai-review:*` label only |
| `adopted` | object \| absent | Optional; marks an open PR of another lane or a bot that the campaign adopted: `{pr, head_ref, at, stage: plan \| carry \| done, plan_attempts?}`. Live only while `adopted.pr` equals the entry's `pr`, so a closed or replaced PR leaves it inert. Written only by `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-adoption.ts <subcommand> --campaign-dir <abs .blackhole> --issue <N>` (`adopt` writes the marker and clears a lane or `open PR:` note; `advance` moves `stage` once the staged manifest and the PR's changed files prove the step; `attempt` counts non-ready adoption plans and parks the entry as `awaiting-plan-approval` on a block or a second failure); none of them writes `status`, `phase` or `dispatch`, except that `adopt` drops a note about exhausted CI fix rounds of another PR, and an entry blocked on that alone becomes `ready`. `drainStep` maps `stage: plan` to the drain step `plan` (planner), `carry` to `promote-artifact`, and `done` to the normal verdict steps (an own PR with no `route` first drains to `router`, `phase-review.md` § Own-lane PR with no recorded route), ahead of the `another lane:` hold; a live `another session:` note, an owner gate and a trunk fix still hold the entry. #2142 (forge-sync keeps the marker) and #2143 (`assertOwnedBranch` accepts `head_ref`) read it, and neither may add a second marker. |
| `milestone_plan_id` | string \| absent | Optional; the id (`<epic>-m<k>`) of the plan whose milestone this issue's PR delivers. Written by the orchestrator from a planner milestone-plan return, only when the effective `pr_sizing.mode` is `milestone` (`epic-orchestration.md` § 7); absent under `issue` |

**Group plan**: the lead issue's plan is the group plan (`group_members` has two or more entries). It carries `## Issues` (one `### #N` block per member, criteria `#N.k`, each mapped to a test) and `## Group Size`, checked by `scripts/group-check.ts --queue <queue.json> --issue <lead>`; `scripts/pr-lint.sh` fails a PR whose body `Closes` set differs from the issues its commits name. A one-issue plan has neither section.

### Not before line

An issue that only waits for a later run or deploy says so in its body, alone on a line:

```
Not before: 2027-01-01T09:00Z
```

The time is UTC, with no seconds and no offset. Several lines: the latest valid time at most 14 days
ahead wins. A malformed line or an impossible date has no effect, and a time further ahead has none
until a sync finds it within 14 days, so a mistyped time holds an issue for 14 days at most. The sync
stores what `parseNotBefore` (`scripts/lib/not-before.ts`) returns as `not_before`, and the readers
compare it with the clock, so the issue is free once the time has passed, with no edit. A line added
or changed since the last sync counts from the next one.

### Legacy values

A queue written before the enums above were enforced can still carry a legacy `status` or
`phase`, and the state-write guard then refuses every write to it, `forge-sync.ts` included.
`scripts/queue-migrate.ts` rewrites them in one pass. Run from the repo that holds the campaign:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/queue-migrate.ts            # dry run: prints each change, writes nothing
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/queue-migrate.ts --apply    # snapshots queue.json to archive/, installs through the guard
```

The same pass cleans `user_queue_order`, which holds **only owner pins** (written by the owner's
reorder, `clarify-gates.md`; never by ingest). Older forge syncs appended every ingested issue to it,
which put ingest order ahead of Pareto order. Ingest left no marker, so the migration drops a number
only when its issue has no queue entry, is `merged`/`closed`, or is still `ready` with an ingest note
(`auto-sync ...` or `Ingested ...`), and keeps every other entry, listing it as `kept pin: #N` for the
owner to review. A repeated run changes nothing.

`--campaign-dir <dir>` points it at a campaign directory other than `./.blackhole`. Run `--apply`
only while no orchestrator runs: the orchestrator is the single writer of `queue.json`
(`blackhole-state.md` § Single-writer invariant).

| Field | Legacy value | Becomes |
|-------|--------------|---------|
| `status` | `done` | `merged` when the entry records a numeric `pr` (even if that PR was closed unmerged; the legacy entry does not say), else `closed`; the phase becomes `done` |
| `status` | `in-review` | `in-flight`, with the phase set to `review` |
| `status` | `excluded` | `blocked`, with `notes` starting `awaiting-user-clarification: legacy status excluded…` (any earlier note kept after `; `). It is an owner gate, so the promotion rule below never moves it to `ready` until the owner answers |
| `phase` | `loop` | `done`; on an entry still `ready` or `in-flight`, `review` with a `pr`, else `handle` |

Every entry is kept. Any other undocumented value stops the migration, naming the entry, to be
fixed by hand.

### `route` object (optional — ADR-004)

<!-- shape: exhaustive -->
```json
"route": {
  "needs_split": false,
  "needs_clarification": false,
  "needs_research": false,
  "needs_investigation": true,
  "needs_design": false,
  "needs_brainstorm": false,
  "needs_analysis": false,
  "task_type": "bugfix",
  "plan_mode": "quick",
  "security_review_required": false,
  "docs_impact": false,
  "ui": false,
  "confidence": { "split": 95, "design": 80, "plan_mode": 70, "security": 90, "docs": 85, "brainstorm": 20, "analysis": 70, "ui": 85 },
  "body_hash": "<sha of issue title+body at classification time>",
  "computed_at_phase": "handle",
  "revision": 1
}
```

| Field | Values | Notes |
|-------|--------|-------|
| `needs_split` | boolean | Confidence-gated (`confidence.split` vs. the fixed threshold of 70); low-confidence cautious default: `true`. Hard rule: when true, voids all sibling flags — children re-enter at dedup with their own route |
| `needs_clarification` | boolean | Triggers `status: blocked` (existing AskQuestion gate) |
| `needs_research` | boolean | Selects the `research` step of `ROUTE_CHAINS` (`scripts/lib/wave-shape.ts`) |
| `needs_investigation` | boolean | Selects the `investigate` step of `ROUTE_CHAINS` |
| `needs_design` | boolean | Selects the `design` step of `ROUTE_CHAINS`, behind the hard human gate. A `confidence.design` below the fixed threshold of 70 counts as `true` (`needsDesign`, `scripts/lib/route-flags.ts`) |
| `needs_brainstorm` | boolean | Confidence-gated (`confidence.brainstorm` vs. the fixed threshold of 70); low-confidence cautious default: `true` (ADR-010 D1). Hard rule: when resolved `true` (post confidence-gate), voids `plan_mode`/`needs_design` for this dispatch — the issue is never directly planned; other flags (`needs_research`, `needs_investigation`, `security_review_required`, `docs_impact`) are unaffected. |
| `needs_analysis` | boolean | Confidence-gated (`confidence.analysis` vs. the fixed threshold of 70); cautious default `true` for `size:l`+ or `needs_design: true` issues, else `false` (ADR-010 D1) — triggers investigator · analyze sub-mode (step 6) |
| `task_type` | `feature` \| `bugfix` \| `refactor` \| `docs` | Content-derived, never from forge labels; labels are a cautious tie-break only |
| `plan_mode` | `skip` \| `quick` \| `full` | Selects the planner track; `skip` selects the `skip` chain of `ROUTE_CHAINS`: the cheap `skip` plan, then implement and review |
| `security_review_required` | boolean | Would select reviewer security mode (step 8 — not yet implemented) |
| `docs_impact` | boolean | Would select planner/reviewer docs-impact enrichment (dispatch out of scope — computed and confidence-gated only; see #177) |
| `ui` | boolean | Content-derived, same shape as `docs_impact` (`router.md` § `ui` classification, ADR-017); cautious default `true` on low confidence. Gates the planner's UI Interpretation Gate (`ui_pending_approval`) and the orchestrator's implement-dispatch refusal for unapproved UI changes — see `orchestrator-delegation.md` § Planner gate |
| `confidence` | object `{ split, design, plan_mode, security, docs, brainstorm, analysis, ui }`, each 0-100 | Per-flag confidence; low confidence resolves to that flag's cautious default (`needs_split → true`, `plan_mode → full`, `security_review_required → true`, `needs_design → true`, `docs_impact → true`, `needs_brainstorm → true`, `needs_analysis → true` for `size:l`+ or `needs_design: true` issues, else `false`, `ui → true`) |
| `body_hash` | string | sha256 hex digest of issue title+body at classification time; staleness marker — see § body_hash algorithm below for the exact convention |
| `computed_at_phase` | `handle` \| `plan` \| `implement` \| `review` | Phase at which this route was computed |
| `revision` | number | Bumped on every re-route; never retroactively changes already-executed chain steps |

#### `body_hash` algorithm (canonical, issue #885)

Sampling 5 routed issues with unchanged bodies found two live conventions in the wild —
`sha256(title + "\n" + body)` and `sha256(title + "\n\n" + body)` — because this section
previously said only "sha of issue title+body". This subsection pins the convention to
exactly one algorithm; every other placeholder site (`worker-schemas.md`,
`findings-ledger.md`, `router.md`, `recovery-protocol.md` §8) cites this section by
reference instead of restating it (`V-DOC-05`).

**Canonical definition**: `sha256(title + "\n" + body)`, UTF-8 bytes, no further
normalization (no trim, no CRLF conversion). This matches the majority live sample (3 of 5)
plus the pre-corruption value of `#868`'s stored `body_hash`.

**Canonical implementation**: `computeBodyHash(title, body)` in `scripts/lib/body-hash.ts`.
`scripts/compute-body-hash.ts` is its CLI wrapper, for router agents (Bash-only tool access) and for
`recovery-protocol.md` §8's recompute step. Pipe the issue into it as `issue-text.ts` prints it, on every forge. Never type
the title or the body again: an added newline is another hash.

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/issue-text.ts --campaign-dir <abs .blackhole> --issue <N> --json | bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/compute-body-hash.ts
```

The hash script reads one JSON object with the strings `title` and `body` and ignores every other key. An issue whose text
waits for the owner (`trusted-authors.md`) gives it nothing to read, so it exits 2 and there is no hash.

**Worked example**:

| Field | Value |
|-------|-------|
| `title` | `Example Issue` |
| `body` | `This is the body.` |
| Concatenation | `Example Issue\nThis is the body.` (31 UTF-8 bytes, one `\n`) |
| `body_hash` | `31fe5c60c8773642b8cee437c596be10923a2bce4d24aa932d3f58d6f2d73a6e` |

Verified independently with `shasum -a 256` and Python `hashlib` before being pinned here.
`scripts/lib/body-hash.test.ts` pins this exact worked example as a mechanized regression
guard against future drift.

**Consumer status** (per-flag, updated as ADR-004 steps land): `plan_mode`, `needs_split`,
and `needs_design` are now read by orchestrator dispatch (`orchestrator-delegation.md` §
Route-derived dispatch, #93); `needs_research` and `needs_investigation` are now read by
Handle's investigator spawn condition (`phase-handle.md` § Investigator agent, step 6 —
#96, PR #125), and `security_review_required` is now read by the review phase's
security-mode trigger (`review-core.md` § Security-mode review, `phase-review.md`, step 8
— #98, PR #124); the `router` agent (step 1 — #95, PR #118) has landed, but every issue in
today's live queue still falls through the "void route" fallback and dispatches exactly as
it did before ADR-004, only because none has re-entered Handle since #118 merged.
docs_impact is router-computed and orchestrator-confidence-gated as of #177, but has no
dispatch consumer yet. `needs_brainstorm` is router-computed and orchestrator-dispatched as of
ADR-010 M4 (`orchestrator-delegation.md` § Route-derived dispatch, Step 2.5).

**Route backfill (ADR-008 rollout)**: to populate `route{}` on the standing queue so the
dashboard's Routing section (`coordinator-dashboard.md` § Dashboard sections) renders real
classifications, spawn `router` with `trigger: "initial"` for each in-scope issue.
**Scope**: issues with `route` absent AND `status` ∉ {`in-flight`, `merged`, `closed`} AND
`phase != done` (a populated route for finished work adds dashboard rows with no display
value). **Safety** (no `queue.json` lock strategy — see `blackhole-state.md` § Write protocol):
run the backfill **sequentially**, one `router` spawn at a time, **never** parallel-batched with
regular Ready-set worker spawns; skipping `in-flight` avoids a concurrent-write collision with an
active worker mutating the same issue entry. Backfilling a route is **display-only** — it never
re-evaluates an already-executed dispatch decision (`orchestrator-delegation.md` § Route-derived dispatch
reads `route{}` once, immediately before spawning `planner`; issues already past `phase: plan`
are unaffected). One-time backfill, run before that turn's Step 2 Ready-set computation. The
`route` object schema table above is unchanged (frozen per `router.md` § Schema reference).

### Status transitions

Every allowed move, its guard and who makes it: `work-state-machine.md` § Transitions. The write guard refuses any
other. A review that finds a BLOCK keeps the entry `in-flight` and sets its phase back to `implement`. `merged` and
`closed` are final: an issue reopened on the forge stays finished in the queue and is reported.

## Scheduling algorithm

Run **forge sync first** (automatic, every iteration), then:

### Step 1 — Forge sync

See `forge-sync.md`. Refresh open/closed state, PR links, labels.

### Step 2 — Ready set

An issue is **ready** when ALL hold:

1. `status` is `ready` (not `blocked`, `in-flight`, `merged`, `closed`)
2. `notes` does not contain `awaiting-user` or `awaiting-plan` (user gates) or `waiting-on-trunk-fix` (Trunk-red below)
3. Every `depends_on` issue has `status: merged` or `closed` on forge (in the queue, or listed in `landed_deps`)
4. No active `migration_slot` holder unless this issue holds the slot
5. Issue is open on forge **within campaign scope** (`gh issue view --json state` plus
   `issueMatchesScope` when `scope_milestone` / `scope_labels` are configured; an issue labelled per
   `audit_scope_labels` is always in scope)
6. No live peer campaign in this clone claims it (ADR-057, `multitask-mode.md` § Peer campaign
   registry). Forge sync holds a claimed entry `blocked` with `notes: another session: <session
   id>` and never links its PR, except for a peer on this same campaign dir, which `wave-plan`
   holds as `peer-claim` instead (and an `another session:` note naming this session or one it
   supersedes holds nothing); the hold lifts in forge sync once the claim is gone, and stays
   while peer records are unreadable ([forge-sync.md](forge-sync.md) § Queue builder script)

A cross-repo `Depends on owner/repo#N` line does **not** gate this ready set: it lives only in the
issue body, never in `depends_on`, and no queue or board code reads it. Only the status page
reports it, as the blocker of that issue's PR in "Merge next" ([forge-sync.md](forge-sync.md) § 6.7).

Promote `blocked → ready` when dependencies clear, user gates pass and no `waiting-on-trunk-fix` note remains. Never promote an entry with `awaiting_acceptance`: only the forge sync does.

### Trunk-red: base-fix first

When `ci-diagnosis.md` § Trunk-red classifies the same failing check and fingerprint on at least 2
PRs whose diffs do not contain the failing path, the failure belongs to the base branch, not to
any PR. Per-PR fixing is wrong: each fix would patch the same trunk defect in a different
branch.

1. **Park the children.** Set every affected PR's queue entry to `status: blocked` and add
   `notes: waiting-on-trunk-fix`; once the base-fix entry exists (step 2), suffix its issue number
   (`waiting-on-trunk-fix #N`) so "Merge next" (`trunkFixIssues`, `scripts/lib/merge-next.ts`) puts
   that PR first and names it on each child. The token is a `notes` value, never a `status` value.
   The token sits outside the ready set (Step 2): no implementer spawn, no `V-CI-01` fix round.
2. **Fix the base once.** Owner ruling (#1169): the orchestrator opens the base-fix PR itself,
   under the usual plan, review and verify gates. It is an ordinary queue entry targeting
   `config.target_branch`, and it sorts ahead of every parked child.
3. **Unblock.** When the base-fix PR is `merged` on the forge, clear the token from each child
   and push the base into it once, throttled to one child per scheduling pass — the
   `stack-repair.ts restack` mechanics (`restackOnto`, V-INT-02), with `--parent-branch` set to
   `config.target_branch`. A child that conflicts keeps its PR and re-enters
   `merge-conflict-protocol.md`; nothing is force-pushed.
4. **V-CI-02** fires when a trunk-red set is fixed per PR (a `V-CI-01` implement round on a
   parked child) instead of through the base-fix PR.

### Step 3 — Conflict filter

For each pair in ready set, first remove `REGENERATED_PATHS` members and paths inside a committed build-output tree
(`scripts/lib/stack-overlap.ts`, `isGeneratedBuildPath`, ADR-055; only in the repo that owns the build, `ownsBuildOutput`) from each issue's `touch_paths`; an issue whose list holds only such files has no
overlap. `APPEND_ONLY_PATHS` members are not filtered from `touch_paths` either, but Step 3b drops one from
the overlap when the parent PR's diff against its merge base only adds lines to it
(`pureAdditionFiles`, ADR-055 amendments; a new `last_updated:` date is no edit); an edit keeps it an overlap. Then, if the remaining `touch_paths` globs overlap on likely files,
keep the issue earlier in `user_queue_order`. Defer the other (set `blocked`
with note `overlap with #N`) only while the blocker has no PR yet; once the blocker has an open PR, Step 3b stacks the issue on
it instead. The stack depth cap is not applied at dispatch (`pickStackParent` has none): it is
enforced at PR time by `scripts/stack-check.ts` (V-STACK-02) and the Step 0.4 recheck.

### Step 3b — Stack at dispatch (overlap with an open PR)

Stacking is the only behavior: no config key turns it off. An overlap against any open PR in the
repo, queue row or not, is stacked, and `scripts/stack-check.ts` (V-STACK-02) fails a PR that
overlaps another open PR without being stacked on it.

Deferral alone cannot protect an overlapping issue once the blocker has an open, unmerged PR:
under `merge_mode: leave-open` an LGTM'd PR counts as delivered while `main` still lacks its
changes, so the "cleared" blocker would hand the next wave a stale base. Before creating a
worktree, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-parent.ts --queue .blackhole/queue.json --issue <N>
--repo-slug <owner/repo> --repo-root <abs> --forge <config.forge>` (`pickStackParent`, `scripts/lib/stack-parent.ts`; it
reads each open PR's files from the turn's open-PR snapshot, one fetch and no per-PR API call,
unless `--parent-files '{"<parent>": [...]}'` is passed; a parent whose local PR ref is not at the snapshot's head, or that no snapshot was read for, gets no append-only exemption; the config `default_touch_paths` is read
from the `config.json` beside the queue, or `--default-touch-paths '[...]'` overrides it, so an
unplanned issue never stacks on the default globs either). An issue whose plan (`plans/issue-<N>.md`, else `plans/<N>.md`, beside the
queue, or `--plans-dir <abs>`) declares `## Touch-Paths` is matched on those paths, with `## Scope Amendments` `widen` lines added and
`narrow` lines removed and each path, amendments included, joined to the plan's `package_root` frontmatter when it names a sub-package (paths already under it are kept, and a leading `/` marks a repo-root path such as a workflow or doc that is never joined; amendments apply after the join), instead of its queue `touch_paths` (`withPlanTouchPaths`), so a planned issue never stacks on the default globs.
The queue entry's own `touch_paths` is set from the same plan when the planner result is applied
(`phase-plan.md`, `--plan-touch-paths <N>`), so Step 3's overlap deferral reads the plan's paths too. The same script re-checks a PR that already exists
(`phase-loop.md` Step 0.4). When it names a
parent — the **tip** of the chain rooted at the lowest-numbered other issue with an open PR and
overlapping paths, in any `merge_mode`; a member of an open native stack is offered as that parent only when it is the top of its stack (`scripts/lib/native-member-guard.ts` `guardNativeMember`, ADR-078), otherwise `stack-check.ts` defers — then:

1. Cut the branch from the parent PR's `headRefName` returned as `<parentBranch>` (`<lane>/issue-<N>`
   when a lane is active, else `blackhole/issue-<N>`; `worktree-path.ts --base origin/<parentBranch>`,
   `phase-implement.md`) and open the PR with `--base <parentBranch>`.
2. Write `stacked_on: <parent>` and `merge_after: [<parent>]` in the same atomic write that sets
   `in-flight`, then run `scripts/stack-repair.ts capture --apply` for the tip (`merge-gate.md` § 7).
   A closed intermediate PR whose body carries a `Folded-Into: #<topPr>` trailer on its own line,
   with the top PR open or merged, reads as `folded-into`: `stack-repair.ts repair` skips replay for
   its children (no commit, no push) and `parent-landed` exits 5. A prose mention is not a marker.
   Fold only an issue with no `merge_hold`, an LGTM on its head, and every `merge_after` entry landed or folded into the same top PR; check it again when the top PR merges. Aggregating `Closes`/`Story:`/`Changelog:` trailers, closing the intermediate PRs and writing
   `folded_into: <topPr>` (a PR number) in `queue.json` are orchestrator steps no script automates;
   `stack-merge-after.ts` treats an issue whose `folded_into` equals the top PR's number as satisfying
   that PR's `merge_after`.
3. Link the PR body with `Part of #<N>`, never `Closes #<N>`: `pr-lint.sh` rejects a closing keyword
   on a non-default base. The post-merge retarget to `config.target_branch` switches it to
   `Closes #<N>`.
4. Post the merge order for the stack as a PR comment on each open stacked child PR, and edit that
   comment (do not add a new one) whenever the stack changes — a PR opens, merges, or closes. The
   order is `formatStackMergeOrder(stackMergeOrder(issues))` (`scripts/lib/stack-parent.ts`), the
   same text the dashboard's "Stacked PR merge order" section renders. Across every open PR, not
   one stack, the dashboard's "Merge next" list (`mergeNextOrder`, `scripts/lib/merge-next.ts`)
   gives the order to merge them in: CI-fix PRs, then parents, then children, with stack edges and
   `depends_on` as the edges, each PR's blocker named and an edge loop reported, never walked.
5. A fix-round push to the parent is **not** propagated eagerly. The child's three-dot diff against
   its parent branch is unchanged by new parent commits, so the parent branch is merged into the
   child (a normal merge and push, never a rebase or force-push) only when the child is
   `CONFLICTING` against the parent, or at the parent's merge (item 6).
6. After the parent merges (squash included), retarget the child and replay only its own commits
   by merging the target branch into it, in the same turn and before the child's review or CI
   wait: `merge-gate.md` § 7 owns the command and the route for each merge mode, and
   `merge-conflict-protocol.md` § Stacked child after its parent merges owns the conflict case.
   Whether the parent has landed comes from `stack-repair.ts parent-landed` (the forge's merged state, `merge-gate.md` § 7), never from ancestry.
   Never rebase or force-push. When the replay reports `review_carry: true` (the child's own
   patch-id is unchanged and no conflict was resolved), the earlier LGTM carries and `phase-review.md`
   does not re-review; otherwise the child is reviewed again.
7. **Native stack (after the child PR opens).** Run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-native.ts --repo-slug <owner/repo> --child-pr <child> --parent-pr <parent PR> --target-branch <config.target_branch>
   --repo-root <abs>` (`decideNativeStack` and `applyNativeStack`,
   `scripts/lib/native-stack.ts`, ADR-078). It creates a GitHub native stack of the parent and the
   child, or adds the child to the open stack whose top is the parent, and only for a linear chain of
   same-repo PRs on `target_branch`. Its JSON verdict is `created`, `extended` or `manual`, and it
   writes no state. `manual`, the verdict for a `stack_api` other than `available`, a tree, a fan-out,
   a fork, a parent mid-stack and any 403, 409 or 422 answer, leaves the base-branch stack from
   items 1-6 exactly as it is; the exit code is 0 either way. No config key selects between them.
   After a native stack exists, persist `merge_after` with
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-merge-after.ts --queue <abs queue.json> --child-issue <N> --native-result created|extended|manual`
   (`mapStackMergeAfter`, `scripts/lib/native-stack.ts`) in the same atomic write that sets `stacked_on`
   and `in-flight`. A `manual` verdict uses the same `merge_after` union as `created`/`extended` — only
   GitHub topology and merge transport fall back to the base-branch stack (V-STACK-03).

**Precedence with Step 3.** When the overlapping blocker already has an open PR, stacking
replaces the overlap deferral: the issue is not set `blocked` with `overlap with #N`. Step 3
deferral still applies while the blocker has no PR yet. `merge_after: [<parent>]` is unioned
with any declared `merge_after`/`depends_on`; `depends_on` keeps gating readiness (Step 2) and
`stacked_on` only picks the branch base.

**Which paths count.** The parent PR's actual changed files (`--parent-files`) are compared with
the child's `touch_paths` when readable, else declared globs are compared. A `touch_paths` entry equal
to a config `default_touch_paths` member is always unknown, as is a glob with no literal prefix (`**`,
`*.md`). A broad glob with a prefix (`src/**`) counts only against the parent's actual files, never
against declared globs. Each is dropped individually from a mixed list. A path with no wildcard that names a directory counts for every file below it. A failed read or an empty
`--parent-files` list is unknown, not "no overlap", and falls back to the parent's narrowed
`touch_paths`. A plan's narrowed `touch_paths` are what make stacking fire.

No parent (or `stacked_on` already set) means the usual `origin/<target_branch>` branch point.

**Migration slot:** at most one `in-flight` issue with `migration_slot: true`.
Others with `migration_slot: true` stay `blocked` until slot frees.

### Steps 4-5 — Wave plan

`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/wave-plan.ts plan [--lane <pinned>]` is the executable form: `planWave` (`scripts/lib/pareto-order.ts`)
computes the gates, the fill and the holds, and prints the wave. Read the code for the rule, not this
page. Execution waves are a topological sort on `depends_on` (`waveOf`); the sort key is
**drain -> wave -> pin -> priority -> effort -> number** (`orderIssues`), with drain work (`drainStep`, the
closed table over an own open PR's `notes`, `pr_facts` and `merge_hold`; an `ai-review:*` label verdict wins, and with no label `last_review` supplies it: `approved` reads as LGTM, `changes_requested` plans a `fix-round`, `rethink` is held for the owner; a `blocked` entry whose note only the owner clears (`awaiting-*`, `blocked-escalated:`, `merge-order cycle with #N`) is held `owner` at every step; a `blocked` entry noted `investigator-escalated` or `dispatch-refused` is held `running` instead of a `fix-round`; `merge_hold` turns the merge into an `owner-merge` hold) ahead of every new issue and merge actions
in `mergeNextOrder` order taking no slot. A pull request that closes several issues is one drain unit or one merge action, whatever the mode: one issue carries it (`prCarrier`: the one with a live worker, else the one with the earliest step) and the others are held `grouped` with the carrier in `detail`. A hold on one of its issues reaches the others as far as it goes there: an owner wait, a `needs-owner`, `needs-chef` or `delivered-at-LGTM` note, a `rethink` or a trunk wait stops every step on the pull request, `merge_hold` or a CI wait the merge alone. Three things are left out: the `router` of an issue without a route still runs, a trunk wait for an issue of the same pull request stops nothing, and neither does a CI wait on an entry the drain no longer reads (`isCiRead`), such as one another lane holds. The others are then held `grouped` with the held issue in `detail`. A held entry is listed with its reason and never spawned. `wave-plan.ts` first overlays an `awaiting-user:` note, in memory only, on each open entry whose key or `pr` an answered owner decision (`owner-decisions.json`, `answer` beginning `hold`, not released by a non-hold ruling naming either: `state-branch.md`) names, so `drainStep` holds it `owner`. The Roadmap and Peers rows, `roadmap.ts` and `initiative-design.ts` read the queue through the same overlay (`withAnsweredHolds`, `scripts/lib/owner-hold.ts`).
Each spawnable unit carries the step chain of its route (`ROUTE_CHAINS`, `chainFor`,
`scripts/lib/wave-shape.ts`); `STEP_WEIGHT` in the same file is the one light/heavy definition. Log
`WAVE <N>: issues [...]` before spawning. This describes `wave_scheduling.pr_sizing.mode: issue`; in
effective `milestone` mode, the only grouping besides an initiative milestone (below), `planWave` proposes groups (`proposeGroups`, `scripts/lib/wave-group.ts`) and a group takes one slot as one unit
of the `parallel_max` dispatch, keyed by its lead; its other members are held as `grouped`. Two issues of size `s` or `xs` that name the same file join without a shared epic. An issue stays a singleton when it has no parsed acceptance criteria, its route asks for a security review, its note waits on the owner, its size is `m` or larger, or its `touch_paths` are unknown or may reach a glob while `pr_sizing.solo_paths` is set (`staysAlone`); the size rule does not apply to the milestones `initiative-design.ts` proposes (`groupBySurface`).
An eligible initiative milestone (initiative `active`, milestone `pending` or `in-flight`, every `depends_on` milestone over: `merged`, `closed`, or, unless it is a drain milestone, each issue it lists done or moved away) is planned as one unit whatever the mode: its runnable issues of one route chain and step take one slot keyed by the lowest member, and a member with another chain or step is held `milestone-mismatch`. A member that needs a pull request of its own (`needsOwnPr`: security review, owner wait, protected or unknown path) is a unit of its own, or of the issues a recorded group already holds it with. While a parent is open, an unstarted issue of the milestone is held `milestone-dependency` with the parents in `detail`, unless it is `priority:P0`, the fix a `waiting-on-trunk-fix` note names, an issue that a milestone free to plan lists, or one that any of these depends on. `wave-plan.ts plan --record-milestones` appends each issue that left a milestone to its `dropped` array through the write guard without editing `issues`: permanent drops (`closed`, `moved`) close the milestone once every listed issue has left permanently, while `claimed-elsewhere` is transient and keeps the milestone pending (ADR-085).
`wave-plan.ts check` refuses (R6) a proposal that splits a group. The effective mode is printed by `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`. Consumer CI prerequisites for effective `milestone` mode: `documentation/runbooks/pr-sizing-consumer-gate.md`. Post-merge escape rates for grouped vs singleton PRs: `pr_sizing_escape` on `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --json`.

**Sharing the slots** (`scripts/lib/wave-share.ts`):

- **Between repos** (several `--campaign-dir`): each repo with work gets one slot before any gets a second, the one served longest ago first (`pace-log.jsonl`). After that a slot goes to the repo with the most startable units per worker. Drain-first applies inside each repo.
- **Inside a milestone**, only with a `scaling` block: slots no other unit can use go to parts of the milestone nobody started, when a part's `touch_paths` are known and touch neither the rest nor a hot file it shares. Each part is its own unit, plan and pull request, and stays apart for good. Unknown, default or broad paths keep an issue in the milestone's main unit; on a started issue they keep the whole milestone together.
- **Open pull requests**: a new unit is held `open-pr-cap` once the repo's open agent pull requests (`open_agent_prs` from the last forge sync, including other lanes' pull requests, falling back to queue entries' open `pr` when absent), without the drafts (`draft: true`) an answered owner decision holds, plus the units at work without one, reach `wave_scheduling.max_open_agent_prs`. `priority:P0` and work on an existing pull request stay exempt.

**`rest`** is printed when nothing runs and nothing can start:

| `rest` | Meaning | Do |
|--------|---------|----|
| `wait-ci` | An own pull request waits only for its CI (`pipeline.ci_mode: async`) | Do not end the run: arm one wake in 10 minutes, then `ci-drain.ts` and plan again (`ci-pipeline.md`) |
| `wait-foreign` | Another lane or session holds work here | Do not end the run: arm one wake in 30 minutes, then forge sync and plan again |
| `wait-time` | An issue waits only for its `not_before` time; `wakeAt` is the earliest | Do not end the run: arm one wake for `wakeAt`, then forge sync and plan again |
| `parked` | What is left waits for a person or another issue | `phase-loop.md` § Checklist, the decisions row |
| `empty` | Nothing is left | `phase-loop.md` § Campaign complete |

### Step 6 — Persist

When `depends_on` changed this turn, run [forge-sync.md](forge-sync.md) §6.5 write-back
**before** bumping `refreshed_at`.

Bump `refreshed_at` on every mutation:

```bash
jq '.refreshed_at = (now | todate)' .blackhole/queue.json \
  > .blackhole/queue.json.tmp \
  && mv .blackhole/queue.json.tmp .blackhole/queue.json
```

## Initialize from forge

On first `sync` with empty queue, run the script; it alone creates entries, because it alone judges who filed an
issue ([trusted-authors.md](trusted-authors.md)):

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-sync.ts
```

It creates one `issues.<n>` entry per open issue in scope: `phase: handle`, `status: ready` for a trusted author and `blocked`
for any other, `depends_on` parsed from a trusted body's "Blocked by #N" / "Depends on #N". A cross-repo
`Depends on owner/repo#N` line never enters `depends_on` ([forge-sync.md](forge-sync.md) § 6.7).
<!-- GENERATED by scripts/build.ts from src/references/queue-dag.md — do not hand-edit -->
