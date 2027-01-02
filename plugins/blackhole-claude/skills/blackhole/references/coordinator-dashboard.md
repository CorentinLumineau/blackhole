# Coordinator Dashboard — Main Chat Status

The coordinator is the user's **visibility layer** in Multitask Mode. The orchestrator
runs in background; the main chat must stay informative without regurgitating full
orchestrator turn logs.

## Command

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts
# or: bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --campaign-dir .blackhole
```

Reads `.blackhole/config.json`, `queue.json`, `findings-ledger.json`,
`campaign-checkpoint.md`, `owner-decisions.json`, and (when `gh` is available) scoped forge open
counts plus the review label, CI and mergeability of the open PRs the board shows.

Sibling subcommand — config summary only, no forge call, no queue/ledger render:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts config-summary
```

Used by the routine resume confirmation gate (`coordinator.md` § Bootstrap preflight). It is not
part of the dashboard: the dashboard prints every orchestrator turn, this prints at campaign
launch confirmation only.

Launch summary — the launch gate's executive-summary table (`launch-gate.md` § The summary):

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --summary [--mode run|catchup] [--usage <json>] [--now <epoch s>] [--json] [--campaign-dir <dir>] [--no-gh]
```

Target check (`launch-gate.md` § Target check), the first step of a `run` or `catchup` start, ahead of the run context:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts target [--stated <repo>] [--json] [--campaign-dir <dir>]
```

It prints `Target: <owner/repo> · <campaign dir>` and needs no campaign yet (the origin remote
stands in for `config.json`'s `repo`). Exit `3` when `--stated` names another repository, `1` when
`config.json` is not valid JSON, `2` on a usage error; `--json`
prints `{repo, campaign_dir, source, stated, mismatch}` plus, on a mismatch, the Continue here /
Stop `card`. The summary heading names the same target.

Catchup form (`--mode catchup`, `launch-gate.md` § Catchup form): the same rows (`launch-gate.md` § Questions counts them), with the
catchup's own **Pacing** row (the floor reading) in the run's Pacing slot. It adds `--usage-file <path>` (the usage reading as a file, the same
hand-off `usage.ts --usage` and `pace-floor.ts --usage` take as a path), and the invocation-only
overrides `--floor <pct>`, `--no-spawn-at <pct>`, `--stop-workers-at <pct>` and `--lane <name>`;
inline `--usage` is refused with it (exit `2`), and the catchup flags are refused without it.
`--json` adds a `pacing` object (the reading, the effective floor and the effective preset).

Run form: 14 rows in fixed order, plus the Release contract row after Kaizen and staging while it applies
(`launch-gate.md` § Questions) (Scope, Order, Roadmap, Merge, Pacing, Budget, Status page, Kaizen and staging,
Autonomy, Resource policy, Wave scheduling, Peers, Decisions, Other config),
each with a one-line consequence. The status page reads the same builder, so the two never
disagree. The Peers row reads `scripts/peer-campaigns.ts detect` (ADR-057) and states its reach (the clone, plus the forge for the in-flight and next-ready issues, at most 10, unless `--no-gh`; a hold another lane has on one of them is named, and a forge failure reads `unknown`, never `solo`):
`solo (no live peer in this clone)` when clean, the configured role alone outside a git clone,
`manager of N live peers in this clone` for peers naming this session, and
`N live peers in this clone: <worktree> (turn T, heartbeat Mm ago)` for an uncoordinated peer,
and `unknown (N unreadable: <file names>)` when records cannot be read, `unknown (N unchecked sessions: <ids>)` when the process list cannot be read; either makes the row the gate's stop / join / take-over question (`launch-gate.md` §
Questions). `--summary` takes the flags above, the catchup form's and `launch-gate.md` § Headless run's; any other
argument exits `2`. It cannot be combined with `--html`, `--out`, `--data`, `--db-batch` or `config-summary`.
The Roadmap row lists up to 5 entries in
`scripts/lib/pareto-order.ts` order: `#N <step|action>` for an open PR, `#N P<priority>` for a new issue (`unscored` when the queue holds no score), then `held: #N <reason>` for held entries, then `N re-scored this run` (scores stamped at or after the queue's
`refreshed_at`; 0 when the queue has none) and `N more ready`.

- `--usage '<json>'` is the harness's usage report (its `get_usage` tool; a malformed value exits
  `2`). Without it the Budget row reads the host's usage source (`scripts/lib/usage-source.ts`,
  host from `run-context.json`, else the environment), the same panel as the status page's
  **Usage budget**. On Cursor, which has no source, the row reads `not probed: cursor: no
  readable usage source, usage-aware pacing not applied`, and its
  consequence is `No usage limit: usage not probed, so up to <n> workers (parallel_max) run whatever the usage.`
- `--now <epoch s>` pins the clock (whole seconds).
- `--json` prints `{target, rows, cards, warnings}` (`target` is `{repo, campaign_dir, source}`): the rows, the question cards `gateCards` builds (none
  in print-only mode) and the warnings. A warning (the running plugin is older than an installed
  version, an available plugin update, the `Release contract:` line) is an advisory, not a fault, and prints as a `> ` line under the heading in text mode.
- With no `.blackhole` it prints the not-found message and exits `0`.

## Activity per initiative

`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts activity [--window <days>d] [--json]` prints, for each initiative over the last 7 days by default, the
worker runs that ended, their summed time, the pull requests merged and closed unmerged, and the last three
decisions with their reason. It reads `decisions.jsonl` alone (`blackhole-state.md` § Paths) and makes no forge
call. A run counts only when the worker's queue entry carried a `dispatch` stamp (`queue-dag.md`), so a worker
spawned without one is missing from the runs and the time. A pull request counts on the day the campaign recorded it, so the
first sync after a break brings the merges of the whole break. When the log is younger than the window it says so. Run it when the owner asks where the capacity went.

## Status page

Two report modes read the same state and the same count helpers as the dashboard, so their
numbers never diverge from `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts`:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --json                    # StatusReport JSON on stdout
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html [--out <path>]     # self-contained page, default .blackhole/.tmp/status.html
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --data <dir>              # row files <dir>/<id>.json (also the row source of --db-batch)
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch <dir> [--versions <dir>]  # <dir>/writes.json: the one ArtifactData batch of the Claude Data dashboard
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --stale-check             # exit 1 + the refresh command when state is newer than the last recorded refresh
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --record-refresh <file>   # records <file>'s mtime as the last refresh, after a successful refresh
```

All accept `--campaign-dir` and `--no-gh`. `--json`, `--html`, `--data`, `--db-batch`, `--stale-check` and `--record-refresh` are mutually exclusive,
`--out` requires `--html` and `--versions` requires `--db-batch`.

`--data <dir>` writes one JSON array of flat rows per dataset, all derived from the `StatusReport`
(`scripts/lib/campaign-status/data.ts`, `STATUS_DATASET_IDS`):

| Dataset | Rows |
|---------|------|
| `overview` | One: `title`, `headline`, `headline_source`, `state_kind`, `last_activity_at`, `stale_after_hours` (the one `STALE_AFTER_HOURS`, so the page computes stale when it is opened), `generated_at`, `forge_checked`, `decisions_skipped` (journal records that failed the decision-record contract, counted never drawn), and the `stage_counts` |
| `moves` | `text`, `url`, `ref` per item of `moves` |
| `blockers` | `text`, `tone`, `source` |
| `board` | `stage`, `ref`, `kind`, `issue`, `title`, `status`, `tone`, `url`, `stream`, `decisions` (non-route decision records naming the card's issue) per card |
| `streams` | `stream`, `done`, `in_review`, `left`, `next` |
| `scope` | `kind` (`In`, `Parked`, `Deferred`, `Blocked upstream`, `Out`), `text`, `reason`, `date`; empty when no scope is recorded |
| `config` | `key`, `value` |
| `decisions` | The decision journal (`decision-journal.ts`), newest first, capped (`decision-rows.ts`): `id`, `kind`, `at`, `actor`, `issues`, `prs` (comma-joined), `text`, `reason`, `outcome`; security findings and store locators never appear |
| `links` | `label`, `url` |

The page (`${CLAUDE_PLUGIN_ROOT}/templates/status-dashboard/index.html`) reads these and nothing else; a contract test
(`dashboard-template.test.ts`) fails when it names a dataset or field the generator does not
write. Publishing it is `status-page.md`'s job.

`--json` emits the `StatusReport` type (`scripts/lib/campaign-status/types.ts`, the one
definition of the shape; bump `schema_version` on a breaking change):

| Field | Content |
|-------|---------|
| `schema_version`, `generated_at` | `1`, ISO time of the render |
| `campaign` | `repo`, `scope` (`milestone`, `labels`), `started_at`, `queue_refreshed_at` |
| `state` | The banner (additive): `kind` (`running` \| `waiting_on_you` \| `idle` \| `done` \| `stale`), `underlying` (the kind without the stale override), `reason`, `last_activity_at`, `stale_hours`, `next_action`. `done` = no active issue; `running` = the checkpoint names a worker or an issue is in flight (a PR delivered at LGTM is not work in flight); `waiting_on_you` = nothing runs and the owner has an item or a PR to merge; `idle` = otherwise. `kind` is `stale` when the newest of `checkpoint.refreshed_at` / `campaign.queue_refreshed_at` is older than `STALE_AFTER_HOURS` (2 h, `scripts/lib/campaign-status/staleness.ts`) or neither parses, and it wins over every other kind. `next_action` is the first owner item's note (gate token removed; its next step when the note is empty), else "Review and merge PR #N", else what fits the state: nothing to do while it runs or when no issue is active, else to check that the campaign runs, or to look at what the open issues wait for |
| `alerts` | Loud lines (additive), each `{kind, message}`: `stale_state` when the newest state write is older than `STALE_AFTER_HOURS` (the banner's rule, one helper), `page_never_published` when `status_page.enabled` is not `false`, the host publishes an artifact (`run-context.json` `context.host.value` is `claude`) and `.blackhole/status-artifact.json` is absent or parses without a non-empty string `url` (a file that fails JSON parse raises `corrupt_state` instead, never `page_never_published`), `corrupt_state` when a state file such as `run-context.json` or `status-artifact.json` exists but fails JSON parse (one alert per file, naming it). Empty when all is well |
| `checkpoint` | `turn`, `refreshed_at`, `last_completed_phase`, `notes` (`## Notes` lines), `active_workers` (the bullets of `## In-flight workers`, without the bullet; an empty marker such as `none`, a sentence and a wrapped line are no worker) |
| `forge` | Open issue/PR counts and `ok`/`error`, as on the dashboard's **Forge** line |
| `counts` | `queue` (`active`, `done`, `in_flight`, `blocked`, `ready`, `unclassified`, `by_status`) and `ledger` (`open`, `block`, `warn`, `note`, `deferred`) — the dashboard's **Queue** and **Ledger** lines |
| `queue_health` | `healthy` \| `stalled` \| `degraded` |
| `ready_to_merge` | Open PRs that wait on the owner to merge, each a status item plus `pr_url`: delivered at LGTM, or held by the low-risk merge gate (`notes` start with `needs-chef`, `merge-risk.md`; the item then carries `held_for`, the categories the note names). Additive; `schema_version` stays `1`. A delivered item is ready when its queue entry is `in-flight`, has a `pr`, and its `notes` start with `delivered-at-LGTM` — the `leave-open` marker `phase-loop.md` § Merge protocol writes only after LGTM, no conflict and CI green. Read offline from `queue.json`, no forge call. `pr_url` is `https://github.com/<repo>/pull/<n>` (GitHub) or `https://<host>/<repo>/pulls/<n>` (Gitea, host from the origin remote); `null` when the URL cannot be built (GitLab, unknown Gitea host, non-`owner/name` repo): the item stays, and the page shows its number without a link |
| `waiting_on_owner` | Blocked items only the owner can clear (`awaiting-*`, `blocked-escalated:`, or the owner-gate pending label); an item with a PR also carries `pr_url` |
| `in_flight`, `in_review` | In-flight items split by `phase: review`, each `{issue, title, phase, status, pr, notes, next_step}` |
| `blocked` | Groups `{waits_on, owner, count, issues}`; `waits_on` is the `awaiting-*` token, the owner-gate pending label, `blocked-escalated`, `merge-order-cycle`, `dependency`, `overlap`, `merge-conflict` or `other` |
| `ready` | The ready set |
| `blocked_classes` | The non-owner part of `blocked` regrouped by reason class (`class`, `label`, `count`, `issues`), in display order: `tracking_issue`, `dependency`, `merge_conflict`, `overlap`, `sequenced_phase`, `other`, `another_lane`; each class also carries `attention` (true when a non-lane item's note starts `owner:` or says `needs-owner`; the page renders that class open). Every non-owner blocked issue is in exactly one class. Classified once by `classifyBlocked()` in `blocked-classes.ts` (re-exported by `report.ts`), first match wins: a foreign-lane label (`in-progress:*` / `agent:*` whose lane is not `claude` or `blackhole`, the lanes the contributor contract gives the campaign; no config key declares them), then a note saying `tracking issue`, then `in sequence`, then a merge-conflict or overlap wait, then a dependency (unmet `depends_on`, or a note starting `dependency`/`upstream` or saying `depends on`), else `other`. Additive; `blocked` is unchanged |
| `unclassified` | Active items whose `status` is missing or not a documented value, so no other list holds them; `next_step` names the valid values. Additive; counted in `counts.queue.unclassified` and shown on the dashboard's **Queue** line when non-zero |
| `untracked_prs` | Open forge PRs no queue entry's `pr` names (`{pr, title}`, lowest first): work opened without an issue, such as a trunk fix or a dependency bump. Taken from the open-PR list the `forge` counts already fetch, so no extra call; `null` when that list was not fetched (`--no-gh`, forge failure), never an unchecked `[]`. Additive |
| `recently_done` | Newest merged/closed items, highest PR then issue number first (the queue holds no merge time), at most 5 |
| `ledger_open` | Every open finding, BLOCK first then most recent (`id`, `vcode`, `severity`, `summary`, `issue_ref`) |
| `ledger_manual_triage` | How many of `ledger_open` are parked as `manual-triage` (`findings-ledger.md`): no rule could settle them, so each needs a look (`phase-loop.md` § Ledger cleanup on merge). Additive |
| `budget` | The usage-budget panel (`scripts/lib/campaign-status/budget.ts`): `probed`, `reason` (why not probed, else `null`), `age_seconds`, `five_hour_pct` and `five_hour_resets_at` (`null` when the plan has no current five_hour window), `weekly_pct`, `resets_at` (the weekly reset), `workers_allowed`, `verdict` and `verdict_reasons` (`workersAllowed()`, or `unavailable` with `parallel_max` when `usage_budget` is off or invalid), and `forecast` (`{pct_per_hour, reaches: [{pct, at}]}`, one entry per distinct weekly threshold, `at` `null` when not reached before the reset; `null` without a weekly window), `source` (`rate-limit-cache`, or `null` when not probed) and `windows` (the windows the reading shows, `five_hour` only when the plan has one). Times are ISO 8601. `target_at_reset` is `usage_budget.weekly.target_at_reset` (`null` when unset or invalid), shown as a **Weekly target** row. With no reading, `probed: false` and every number `null`; the page says `usage not probed`. Additive |
| `run` | The Run panel (`scripts/lib/campaign-status/run-state.ts`): `route` (`run-context.json`'s `host`, `pattern`, `state_store`, `question_channel`, `forge_channel`, `missing`, `refreshed_at`, `worker_cap` (`null` when uncapped); `null` when the file is absent or has no route), `decisions_mode` (`decisionsMode()`: `park` unless the config opts into `ask`), `retired_sleep_mode` (a retired `sleep_mode` block is still in `config.json`, ignored), `parked` (decisions in `pending-decisions.json`, `null` with `parked_error` when the file is unreadable) and `coordination` (`usage_budget.coordination`, `null` with `coordination_invalid` when `usage_budget` is invalid). Its rows are `RUN_ROW_KEYS`: Run route, Decisions (`park · 3 waiting — run /blackhole decide`, then `retired sleep_mode ignored` while that block remains), Coordination, Doc carry (`doc_carry`: artifacts promised vs staged vs carried, `null` when docs governance is off, `doc_carry_error` when a manifest is unreadable), Docs lifecycle (`doc_lifecycle`: archivable/skipped deprecated-doc counts from `planArchive` and open `docs-lifecycle: archive` task number, the `doc-health.json` figures with `stale` when that file is missing, incomplete or older than 2 days, `null` when docs governance is off or `documentation/` is absent, `doc_lifecycle_error` when unreadable), and from `parallel` (`parallel-rows.ts`): Parallel workers (running now, what the last wave aimed at and the limit that set it), Worker slots (shared slots per account and host; another host is a hash) and Lanes (this lane, and the issues each other lane or session holds). Additive |
| `pr_sizing_escape` | Post-merge BLOCK findings on merged grouped vs singleton PRs since campaign start (`grouped` / `singleton` buckets with `merged_prs`, `post_merge_regressions`, `escape_rate`), over the merged PRs the forge returned (the newest 300); all null when they were not read. Additive |
| `pending_decisions` | The parked owner decisions (`id`, `question`, `recommended` option label, `waiting_items`, `gate`, `created_at`), most-blocking first as the decide round asks them (`wakeBatch`); empty when none is parked or the file is unreadable. The **Decisions waiting for you** panel shows their count and `run /blackhole decide`. Additive |
| `worker_context` | The runtime worker-context report from `.blackhole/worker-context.json` (`scripts/worker-context-report.ts --record`), or `null` when none is recorded: `recorded_at`, `workers`, `unattributed` (workers with no issue number in the file name, the `.meta.json` `name` or its `description`), `median_first_turn_tokens`, `roles` (`spawns` and `median_first_turn_tokens` per role), `merged_prs`, `spawns_per_merged_pr` and `respawns` (`total`, `warm`, `cold`: a same-role respawn on an issue within the 5-minute cache TTL of the previous worker's last turn is warm). The `overview` dataset carries it as `worker_median_first_turn_tokens`, `worker_spawns_per_merged_pr`, `worker_respawns`, `worker_respawns_warm`, `worker_respawns_cold` and `worker_context_recorded_at`, and none of them when nothing is recorded. Additive |
| `agent_wait` | CI wait of the pull requests merged in the 7 days before `generated_at`, from `.blackhole/agent-wait.json` (ADR-143): `median_ms` (`null` when none has a number, never 0), `pull_requests` (those with a record), `without_reading` (those whose wait could not be read). A merged pull request the forge sync has not recorded yet is in neither count. `null` when the file is absent or cannot be read. The dashboard's **CI wait (7 days)** line. Additive |
| `issues_per_pr` | Issues closed per merged pull request (`scripts/issues-per-pr.ts` prints the same by day): `target` (2), `week` (`merged_prs`, `issues`, `ratio`, `closing_none`, `closing_several` for the last 7 UTC days, today included; `null` when the list of pull requests was not read or does not reach back that far, with the cause in `not_read`), `days` (when the list was cut inside the 7 days, only those that start after the cut), and `opened_since`: when it is set, the list was cut there and a pull request opened earlier is not counted, even if it merged in the 7 days. The dashboard's **Issues per merged pull request (7 days)** line, the last row of the `budget` dataset, and the `--html` page's Host and environment section. Additive |
| `host` | `pace` (the pace line or `null`) and `notes` (host notes; none are produced today) |
| `scope_record` | `recorded` and the `entries` of `config.json` `campaign_scope` (`kind`, `text`, `set_at`, optional `reason`, `refs`, `filter`); malformed entries are dropped. Additive |
| `decisions` | The decision journal as `DecisionRow`s, newest first (`id`, `kind`, `at`, `actor`, `issues`, `prs`, `text`, `reason`, `outcome`), with `decisions_skipped` the count of records that failed the contract. Additive |
| `headline` | `{text, source}`: the checkpoint's `## Headline` (`checkpoint`), else one sentence from the stage counts (`generated`). Additive |
| `blockers` | `{text, tone, source}`: the checkpoint's `## Blocking the run` lines, matched on a heading that starts its line (`none` ⇒ empty), else the failing or conflicting PRs, the three largest blocked reason classes and, offline, a "forge not checked" line. Additive |
| `forge_checked` | True when the forge counts and the PR signals were read this render; false under `--no-gh` or a forge failure. Additive |
| `board` | One card per queue entry, per `untracked_prs` entry and per merged campaign PR no entry names (a `done` card): `stage` (`ready`, `review`, `active`, `blocked`, `you`, `todo`, `parked`, `done`), `ref` (the PR when there is one), `kind`, `issue`, `pr`, `title`, `status`, `tone` (`ok`, `warn`, `bad`, `info` or empty), `url`, `stream`. Placed by `board.ts`: done; a non-`in` scope entry naming it (parked, or blocked for `blocked_upstream`); an undocumented status; an owner gate; in flight without a PR (`active`); an open PR by its signal (conflict or failing CI ⇒ blocked; LGTM, or a delivered-at-LGTM marker, with green CI ⇒ ready; otherwise review), or by the queue with "CI not checked" when there is no signal; a CI read that failed says "CI not checked" and a review read that failed says "review not checked", each keeping the other facts; blocked; ready ⇒ `todo`. Additive |
| `stage_counts` | `done`, `in_review` (`ready` + `review` + `active`), `on_you` (the length of `moves`), `blocked`, `parked`, `not_started` (`you` + `todo`), `total`. Additive |
| `moves` | `{text, url, ref}`: PRs delivered at LGTM or held for the owner, then owner gates, then other ready PRs. Additive |
| `streams` | Per workstream (`status_page.streams`, `config-template.md`): `done`, `in_review`, `left` (not parked), `next` (the first card still to move). Additive |
| `links` | The forge's PR, issue and CI pages (GitHub, or Gitea with a known host), then `status_page.links` (http(s) only). Additive |
| `config_rows` | Merge mode, PR sizing, CI mode, autonomy, concurrency, verification, issue filter, kaizen and plugin version, read from `config.json`. Additive |

The text dashboard prints the same `alerts` lines above its output, and `--html` prints them on stderr (stdout stays the page path). `--html` leads with a state banner (turn, state, last activity relative and in UTC, the owner's
next action), then the sections of `status-page.md` § Page layout (headline, board counts and quick links; **Your move**; **Blocking the run**; the five-column **Stage board**; **Decisions**; **Workstreams**; **Scope**, **Config**), then **In progress**, **Waiting on you** (PRs ready to merge with their links, and
owner gates), **Waiting on something else** (non-owner blocked items by reason class: one visible line per class with its count and first 3 issue numbers, the full list with each item's note in a folded native `<details>`; then, when non-empty, an **Unknown queue status** class (`unclassified`, rendered open) and an **Open PR with no queue entry** class (`untracked_prs`), both built by `elseClasses()` in `report.ts`),
**Up next**, **Recently done**, and a native `<details>` holding host, checkpoint notes and open
findings. A stale state is shown as `STALE` so a frozen page never looks live.

Every string comes from campaign state, and issue titles are untrusted: `--html` escapes each
value, inlines its CSS (theme tokens with a dark-mode block, readable at ~400px) and loads
nothing from the network. Its only links are anchors (`target=_blank rel=noopener`, http(s) URLs only): the quick links, the
moves and board cards, and the `Open PR` / `Files changed` anchors of **Waiting on you**. Publishing it is `status-page.md`'s job.

## When to print (REQUIRED)

| Event | Who | Action |
|-------|-----|--------|
| Campaign start (before spawning orchestrator) | `coordinator` | Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts` → print **full** output to user |
| Orchestrator background turn completes (idle notification) | `coordinator` | Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts` → print **full** output, then resume orchestrator if work remains — fires only when orchestrator has cleared its in-flight worker barrier and ended its turn |
| User asks `status` / `@blackhole status` | Coordinator or orchestrator | Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts` → print full output; do not spawn workers |
| Intake files a GitHub issue | `coordinator` | Print one line: `📋 Filed #N — <title> (milestone <M>)` then re-run status if campaign is active |
| Orchestrator ends turn | `orchestrator` | Ensure checkpoint written; coordinator prints dashboard on notification |

### When to publish the status page

Skipped entirely when `status_page.enabled` is `false`. Procedure and per-harness view:
`status-page.md`.

| Event | Who | Action |
|-------|-----|--------|
| Campaign start | `coordinator` or main-chat orchestrator | Claude Code: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch` → create the Data dashboard once (saves `.blackhole/status-artifact.json`); elsewhere `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html` → publish |
| Every checkpoint write | `orchestrator` | Claude Code: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch` → one `ArtifactData` batch updates the row documents of the same dashboard; else `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html` → refresh the `Blackhole status` canvas / rewrite the local file (`checkpoint-protocol.md` § Write order, step 5) |
| Main chat hands the turn back with workers in flight (Pattern C) | main-chat orchestrator | Same refresh as a checkpoint write |
| User asks `status` | Coordinator or orchestrator | Print the dashboard as above, then refresh the page |

**Do not** collapse the dashboard to a one-line confirmation. Users rely on the main
chat for campaign overview.

## Dashboard sections

The status script emits markdown with:

1. **Header** — scope (milestone/labels), orchestrator turn, queue `refreshed_at`
2. **Counts** — the report's `headline` and stage board counts, the owner's moves, the recorded
   scope (the header's scope label when none is recorded), the three newest decisions and a **Usage budget**
   section (5-hour % only with a five_hour window, weekly % and reset, workers allowed, the
   `weekly X% reached around HH:MM` forecast, or `usage not probed`), a **Run** section (run
   route, decisions mode with its waiting count and the decide hint, coordination) and, when any
   is parked, **Decisions waiting for you (N) — run /blackhole decide**, then forge open issues/PRs, queue active/done/in-flight/blocked/ready, ledger
   severities, and a **Queue health** verdict (`✓ HEALTHY` / `⚠ STALLED` / `✗ DEGRADED`) computed
   from forge availability plus the blocked/in-flight counts already shown here. Scoped
   deliberately narrow: it says nothing about doc-tree health, which is a
   separate signal read elsewhere.
3. **In-flight** — table: issue, phase, PR, notes
4. **Blocked** — one line per owner gate (`awaiting-*`, `blocked-escalated:`, the owner-gate pending label) with its note, then one line per reason class: label, count, first 3 issue numbers and "and N more". `classifyBlocked()` (`scripts/lib/campaign-status/blocked-classes.ts`) also fills `blocked_classes`, so counts match `--json`
5. **Ready** — Pareto-ready issue numbers
6. **Routing** — per active issue carrying a `route{}`: the **planned** conditional chain
   `Handle → [research?] → [investigate?] → [analyze?] → [brainstorm?] → [design-gate?] → Plan(tier) → Implement → Review([security?])`
   with the current phase bracket-marked (`▸…◂`) and per-flag confidence (`split/design/plan/sec`).
   This is planned-path + current-position, **not** an actual-history traversal (`route{}` carries
   no transition log). `research`/`investigate`/`analyze` render as conditional route-driven steps
   (handled by the `investigator` agent's research/investigate/analyze sub-modes); `brainstorm`
   always adds `design-gate`, and `design-gate` also appears when `needs_design` is unset or false
   but design confidence is below 70. Omitted when no active issue carries a route. Capped at 10
   issue blocks with a `…and N more` line beyond that.
7. **Waves** — execution waves from a topological sort on `depends_on`, behaviorally identical to
   `queue-dag.md` § Steps 4-5 (Wave 0 = no unsatisfied deps; Wave N = deps placed in prior waves;
   merged/closed deps count as satisfied). Dependency cycles surface in an **Unresolved** line,
   never silently dropped. Omitted when there are no active issues. Capped at 10 `Wave N` lines
   with a `…and N more` line beyond that.
8. **Completed** — merged/closed in queue, newest (highest issue number) first, capped at 10 with a `…and N more` line beyond that
9. **Issues filed** — ledger rows with `deferred_to_issue` (discovery filings), newest (highest issue number) first, capped at 10 with a `…and N more` line beyond that
10. **Ledger open** — top open V-code findings, capped at 10 with a `…and N more` line beyond
    that.
11. **Active workers** — from checkpoint `## In-flight workers` section

## Coordinator turn flow (with visibility)

```
Orchestrator turn completes (notification)
  ↓
Coordinator: bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts → print full dashboard to user
  ↓
If queue work remains and not blocked on user: resume orchestrator
  ↓
END TURN
```

## Anti-patterns

- "Turn 5 complete" with no dashboard
- Resuming orchestrator without printing status when user has not seen progress
- Replacing dashboard with subagent `user_visible_high_level_summary` only — summary is a teaser; dashboard is SSOT for chat
- Orchestrator ends turn with `## In-flight workers` populated — campaign stalls; workers complete but no agent triages (`multitask-mode.md` § Cursor Pattern B — Background worker barrier)

## References

- Phase 0 dashboard: `SKILL.md`
- Checkpoint: `checkpoint-protocol.md`
- Forge sync one-liner: `forge-sync.md` § sync summary (orchestrator logs; coordinator runs full status)
- Phase label transitions: non-fatal `phase-label.ts` warnings (`phase:*` add/remove/comment errors) are a notes-only WARN (the `phase-label.ts` report line and the dashboard notes; no findings-ledger row and no V-code: the label is self-healing, the next transition or the stray-`phase:*` hygiene sweep rewrites it, so a row would stay `open` with nothing left to fix) surfaced on the dashboard without blocking the wave (`forge-sync.md` § Phase labels)
<!-- GENERATED by scripts/build.ts from src/references/coordinator-dashboard.md — do not hand-edit -->
