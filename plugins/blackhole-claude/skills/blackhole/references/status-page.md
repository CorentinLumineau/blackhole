# Status Page — One Live View of the Campaign

The owner checks campaign state on one page instead of asking the agent. The page is fed by
`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --json` (the same counts as the text dashboard, `coordinator-dashboard.md`
§ Status page) and published to **one** place per harness. It never gets a second link. Claude
Code shows a live Data dashboard fed by one `ArtifactData` batch (`--db-batch`); `--html` is the Cursor and local-file view.

Gated by `config.json` → `status_page.enabled` (`config-template.md`). When it is `false`, skip
everything below; the text dashboard is unaffected.

## When to refresh

| Event | Who |
|-------|-----|
| Campaign start, after bootstrap and before the first spawn | `coordinator` (Pattern B) or the main-chat orchestrator (Pattern C) |
| Every checkpoint write — `checkpoint-protocol.md` § Write order, step 5 | `orchestrator` |
| The main chat hands the turn back while workers are still in flight (Pattern C) | main-chat orchestrator |
| `status` mode / the owner asks for status | whoever runs `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts` |

A refresh is cheap and idempotent: regenerate, then update the existing view. Online it reads the
forge counts, then two adapter reads per open PR the board shows (`prView` for the review label and
mergeability, `prChecks` for CI; at most `PR_SIGNAL_CAP` = 15 PRs,
`scripts/lib/campaign-status/pr-signals.ts`), then the merged PRs (`prList`, newest 300, or 1,500: see the limits below). All of it
goes through the forge adapter of the configured forge (`github`, `gitea` or `gitlab`), so a Gitea
campaign gets the same page as a GitHub one. CI comes from each forge's own source: check runs and
commit statuses on GitHub, the jobs of one pipeline on GitLab, and on Gitea the combined commit
status of the PR's head commit (Gitea has no per-PR CI command, so it is read through the REST API).
On GitLab the page follows GitLab's own order: the newest merge request pipeline that tested the head
commit counts (one that ran on the head itself, or a merged-results or merge-train pipeline built from
it), and the newest branch pipeline only when there is none. The jobs of a branch pipeline that does
not count are not read, so `merge_ready.required_checks` cannot name them. When pipelines exist but
none tested that head, CI reads as running; so does a manual job that nobody started, unless it is
allowed to fail. A finished check passes only when it succeeded, was neutral
or was skipped, so a timed-out or stale one fails CI. A PR on which nothing ran (no check at all, or
every one skipped) reads as "no CI", never as green; skipped checks beside one that still runs read
as running.

The reads are independent. `--no-gh` reads nothing from the forge and every PR card says "CI not
checked". A PR whose CI read fails keeps its review verdict and conflict check and says "CI not
checked"; one whose review read fails keeps its CI and says "review not checked"; only a PR whose
reads both fail has no signal. The review verdict is the PR's `ai-review:*` label, the one verdict
the merge gate also reads (`merge-gate.md`); the page does not read formal reviews, and no config
key names another review label.

Merged PRs make two things. A campaign PR merged since `queue.json` `campaign_started_at` that no
queue entry names is a done card in its workstream. A queue entry names its merged PR by `pr`,
or, with no `pr`, by a merged PR that closes its issue (`Closes #N` in its body); that PR is matched to
the entry and not counted a second time. The page renders each entry from its queue status: the forge
sync, not the page, writes a merged or closed linked PR into `queue.json` (`forge-sync.md` § 5). Known limits:

- Only the newest 300 PRs are read, or the newest 1,500 when 300 do not reach back the 7 days of the
  issues-per-pull-request line, so a campaign with more merged PRs than that since it started shows
  the newest. When the longer read fails, the newest 300 stand and the line says "not read".
- Without `campaign_started_at` no unnamed PR is counted, because nothing bounds it.
- When `config.json` sets `scope_labels`, an unnamed merged PR counts only if it carries every one
  of them (the same matcher the sync uses, `issueMatchesScope`); a PR whose forge channel reports
  no labels is kept. `scope_milestone` is not applied to PRs, because a pull request row carries no
  milestone, and there is no author filter.
- Closing references are read from the PR body only; the forges' own linked-issue fields are not.

A failed refresh is reported in one line and never blocks the turn: the checkpoint is the SSOT, this
page only shows it.

## What the orchestrator records

Everything the page shows is derived from campaign state, so nothing on it is typed by hand. Four
facts come from the owner or the orchestrator; each has one home (ADR-052):

| Fact | Home | Written by | When |
|------|------|-----------|------|
| Headline (one sentence) | checkpoint `## Headline` | orchestrator | every checkpoint write |
| Blocking the run (one line each) | checkpoint `## Blocking the run` (`none` when nothing blocks) | orchestrator | every checkpoint write |
| Scope (in, parked, deferred, blocked upstream, out; date and optional reason) | `config.json` → `campaign_scope.entries` | the coordinator (Pattern B) or the main-chat orchestrator (Pattern C), with `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope` | the launch configuration gate, and every owner scope change |
| Owner decisions (journal source; the Decisions panel reads the journal, not this file directly) | `owner-decisions.json` | the coordinator (Pattern B) or the main-chat orchestrator (Pattern C), with `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts decision` | every owner answer to a gate, and every scope or priority instruction |

In Pattern B the orchestrator records only an answer given to it directly, never one the
coordinator relayed, so each answer is written once (`clarify-gates.md` § Chat feedback intake,
item 6). Only the record script writes these two files (atomic, checked, a repeated call changes
nothing, and re-recording an entry keeps its place and date):

```bash
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope --kind in --text "Open issues in milestone v2.0" --filter
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope --kind parked --text "Theme editor" --refs 111 --reason "another team owns it"
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts decision --text "Park the theme editor: another team owns it" --refs 111
```

`--filter` marks the line the launch gate writes for the issue filter, and replaces the previous
one when the gate runs again. An entry naming `--refs` takes those issues from older entries, so
re-including a parked issue moves it. A missing headline or blocker section is not an error: the
page then shows one generated from the counts (what waits on the owner, how many are in review,
what blocks most), and a campaign with no recorded scope shows its issue filter (`all open issues` when none is set).

Derived, never recorded: the stage of each card (queue state, the scope entry naming it, and the
PR's review label, CI and mergeability when the forge is read), the workstream of each issue
(`status_page.streams`, `config-template.md`; one stream when absent), the quick links (the
forge's PR, issue and CI pages, plus `status_page.links`) and the config rows (`config.json`, the
plugin version, and the Roadmap row — the same top ranks and held lines as the launch summary).

## Refresh procedure

0. The forge sync records the runtime worker cost once a day, whatever `status_page.enabled` says, from the
   transcripts of this checkout and of the agent worktrees inside it. To record it now, or for sessions started
   elsewhere (the record names their folder, the one of the last such run, and the daily refresh reads it again together with its own):
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/worker-context-report.ts --transcripts <the project's host transcripts directory> --record`
   (median first-turn context, spawns per merged PR, fix-round respawns; the report writes
   `worker-context.json`, which the status view reads). Skip it when no transcript directory is known: the view then shows no worker figures.
1. Render the view for this harness. Claude Code publishes a live **Data dashboard** fed by
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch .blackhole/.tmp/status-batch [--versions <list out_dir>]` (a `writes.json` of at most 50 store-document writes
   plus the per-doc files it points at, derived from the same `StatusReport` as `--json`, so the counts never diverge;
   it reuses `--data`'s row writer, so the row files are also in `status-batch/rows/`); every other
   harness renders `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html`, which writes `.blackhole/.tmp/status.html` (override
   with `--out <path>`) and prints the path. `--html` escapes every value and loads nothing from
   the network. With no `queue.json` yet (a fresh checkout holding only
   `config.json`), run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-sync.ts` first: it builds the queue and an empty ledger from
   the forge (`forge-sync.md` § Queue builder script).
2. Update the single view for this harness — the first matching row wins:


### Claude Code (Artifact tool present)

One Data dashboard per campaign, laid out by `${CLAUDE_PLUGIN_ROOT}/templates/status-dashboard/index.html` (resolve it
from the plugin root (`$BLACKHOLE_PLUGIN_ROOT`; the repo root when self-hosting)). Its datasets are `overview`, `moves`, `blockers`, `board`,
`streams`, `scope`, `config`, `decisions`, `links`, `budget` (the usage-budget rows, `budgetRows()`, then the issues per merged pull request of the last 7 days), `run` (`runRows()`: run route, decisions mode with its waiting count, coordination role) and `pending` (the parked owner decisions; `STATUS_DATASET_IDS`; the ids and fields:
`scripts/lib/campaign-status/data.ts`). The page works STALE out in the reader's browser from
`overview.last_activity_at` and `overview.stale_after_hours` (the one `STALE_AFTER_HOURS`), so a
dashboard nobody refreshes stops saying running by itself; "x min ago" is computed when it is
opened. Read `.blackhole/status-artifact.json`. Its shape is `{"url": "<claude.ai artifact link>",
"kind": "data", "created_at": "<ISO8601>", "template_version": <n>, "template_sha256": "<hex>"}`;
`template_sha256` (the SHA-256 of the `files/index.html` text last written) is absent on a
dashboard published before template version 3. An optional `last_probe` (`{at, ok, url,
reason?}`) records whether the stored URL opened from this account at the last launch
(the launch gate probes it before the first spawn of a `run`); only `scripts/status-probe.ts record` writes it, and every
other step keeps it as is.

- **File absent** (first publish for this campaign): create the dashboard **once** from the
  Data artifact type (`Artifact` `action: "quickstart"`, `intent: "other"`, then publish with the
  returned `type_url`, a `title` and `auto_open: "after_first_write"`). Then:
  1. `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch .blackhole/.tmp/status-batch` (no `--versions`:
     the store is empty, so every document is created).
  2. In one `ArtifactData` `batch`: pass `writes.json` as `writes` unchanged, plus `dash/meta`
     (`{title}`) and `files/index.html` (`{text}` = the template; build the JSON for `file_path` with
     `bun -e 'console.log(JSON.stringify({text: await Bun.file(process.argv[1]).text()}))' <template>`).
  3. Write `{url, kind: "data", created_at, template_version, template_sha256}` to
     `.blackhole/status-artifact.json` (atomic `.tmp` + `mv`, `blackhole-state.md` § Write
     protocol); `template_version` is the template's `<meta name="bh-template-version">`,
     `template_sha256` the hash of the text written (`bun -e 'console.log(new Bun.CryptoHasher("sha256").update(await Bun.file(process.argv[1]).text()).digest("hex"))' <file>`).
     Print the link once.
- **File present, `kind: "data"`** (every checkpoint). Do not print the link again. A refresh is
  one `ArtifactData` batch: no uploads, no deletes.
  1. Pin the versions: `ArtifactData` `list` of `datasets`, then of `data/team/status-rows`, each
     with `out_dir` set to one directory (`.blackhole/.tmp/status-versions`); also `get`
     `files/index.html` and `dash/meta` when this refresh writes them.
  2. Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch .blackhole/.tmp/status-batch --versions .blackhole/.tmp/status-versions`.
     It writes one row document per dataset every time, and a `datasets/<id>` document only when
     the listing lacks it or it still points at a legacy source (`kind: "file"`), so an existing
     dashboard migrates on this refresh; a document already in the listing carries its
     `if_version`. It exits 1, writing nothing it should not, when a document is over 240 KB, the
     refresh needs more than 50 writes, or the documents total more than about 1,000,000 bytes;
     report that in one line and keep the old page serving, never split or trim the rows.
  3. In **one** `ArtifactData` `batch`, pass `writes.json` as `writes` unchanged, plus the
     `files/index.html` write when step 4 rewrites the page (its `if_version` from the `get`).
     On a version conflict, re-read that document and redo that one write; never retry blind and
     never overwrite. Documents of ids no longer in `STATUS_DATASET_IDS` and the legacy
     uploaded row files are left alone; the page no longer reads them.
  4. `files/index.html` is rewritten only when the template's `bh-template-version` differs from
     `status-artifact.json`'s `template_version`; decide its text before the step-3 batch.
     Re-read the stored file first: a person may
     have saved hand edits with the page's editor, and they are merged, never clobbered.
     - Its SHA-256 equals `status-artifact.json`'s `template_sha256`: nobody edited it; write the
       new template as is.
     - It differs, or `template_sha256` is absent (a page published before template version 3):
       treat the difference from the template it was built on as hand edits. Write the new
       template with each edit carried over where the element it changed still exists (a style
       rule, a label, an added section), keep the stored text in
       `.blackhole/.tmp/status-page-before-v<new version>.html`, and tell the owner in one line
       which edits could not be carried over.
     After the batch, update `template_version` and `template_sha256` in `status-artifact.json`.
- **File present without `kind`/`template_version`** (a hand-made dashboard or the old static
  page): leave its page and datasets alone, tell the owner once, and ask before adopting the
  template (the batch above, with the stored `url`).
- Never create a second dashboard once the file exists, and never delete it to "reset" it. If
  the stored URL can no longer be opened, tell the owner and ask before replacing it. A failed
  batch is reported in one line and the old datasets keep serving.

### Any other harness, or no artifact/canvas tool

Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html`, then print the path once per session (`📄 Status page: .blackhole/.tmp/status.html`).
Later refreshes rewrite the same file silently.

3. After the view is updated, record the refresh:
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --record-refresh <the file step 1 wrote: status-batch/writes.json, or status.html>`.
   It stores that file's mtime in `.blackhole/status-refresh.json` (per machine, never committed), and
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --stale-check` exits 1 with the refresh command while
   `queue.json`, `findings-ledger.json`, `owner-decisions.json`, `pending-decisions.json`, `config.json` or
   `campaign-checkpoint.md` is newer than it. A failed refresh is never recorded.

## Page layout

Top to bottom, the sections of the Data dashboard (`${CLAUDE_PLUGIN_ROOT}/templates/status-dashboard/index.html`) and
of `--html` (`scripts/lib/campaign-status/html.ts`), both from one `StatusReport`, so the owner
sees at a glance where the run stands and what to do:

1. **Header** — `<campaign> · <state> · state changed <age> · page refreshed <age>` (state `running` / `waiting on you` /
   `idle` / `done`, or `stale` when the newest of the checkpoint and queue write times is older
   than `STALE_AFTER_HOURS`, `staleness.ts`; the Data dashboard decides this in the reader's
   browser, against the time it is opened), `· forge not checked` when the forge was not read,
   the headline, one progress bar, six counts (done, in review, on you, blocked, parked, not
   started) and the quick links
2. **Your move** (numbered, each a link: PRs delivered at LGTM or held for the owner first, then
   owner gates, then other PRs ready to merge; a ready PR that closes several issues is one line; then, when a `concept-approval` decision is parked, an
   unnumbered `awaiting your concept approval: N` line and one linked row per decision, linking its evidence URL
   when it holds one, else the issue page; `concept_approvals` in `--json`, rows of the `moves` dataset with a
   `kind` column; nothing renders at N = 0 and `on_you` still counts only the numbered moves; "Nothing is waiting
   on you.") beside **Blocking
   the run** ("Nothing blocks the run.") and **Decisions waiting for you** (a count, then each
   parked question, most-blocking first, with its recommended answer, then `Answer them all with
   /blackhole decide`; `pending-decisions.json`, read with `decision-parking.md`'s helpers)
3. **Stage board** — five columns: in review (`ready`, `review`, `active`: work in flight
   without a PR yet), blocked, not started (`you`: an owner gate, `todo`), parked, done. Four
   cards per column, the rest in a native `<details>` "N more". Each card is a link `#ref title`
   and a one-line status whose colour repeats its words: green done, blue in review, orange your
   move, red a conflict, failing CI or a bad queue entry, grey otherwise. A card with decision
   records carries a second line `N decisions` that opens the Decisions panel on that issue
   (an in-page link on the Data dashboard, an anchor on `--html`); none renders at zero.
   Directly below the board sits the **Decisions** panel (the read-time decision journal,
   `scripts/lib/decision-journal.ts`, ADR-083 D7), newest first, one row per record:
   `<date> <kind> <actor> #issues <text> -- <reason> [outcome]`. `route` records are hidden
   unless the `route` kind link is chosen. The Data dashboard has kind links (`all`, `owner`,
   `parked`, `pareto`, `route`, `impl`), an issue filter and a "Show more" button (10 rows,
   then 20 per click) and keeps the view in the page hash (`#decisions?kind=route&issue=12`);
   `--html` ships no script, so it shows the default view (the first 10 non-route rows, the rest
   in a native `<details>`) and says that the filters live on the Data dashboard. A journal row
   that fails the decision-record contract is counted, never drawn, and noted as `N records
   skipped`. The page carries the newest 200 non-route and 100 route rows, text and reason cut
   at 300 characters; rotated decision-log archives are never loaded by the page, only on demand
   through `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/decision-journal.ts --include-archives`. The Decisions panel never passes
   `--include-security-text`, so `V-SEC-*` finding summaries/reasons and any text tied to a
   security-sensitive issue (`isSecuritySensitive(issue, route?)`: `V-SEC-<n>` in title or
   labels, or `security_review_required: true`) stay off it — route rationale (flag-name text
   stays), queue Pareto rationale (the public title stays), parked-decision question and
   evidence, owner decision text and answer, scope entry text and reason, a finding's summary and
   reason (its code stays), and decision-log decision and reason. The roadmap likewise withholds a security-sensitive issue's `Why` rationale and
   owner-table `Waiting for` cell unless `--include-security-text` is passed.
   The same predicate withholds free text on three more panels, each replaced by `details withheld
   (security-sensitive)`: the parked question under "Decisions waiting for you" (and the
   `pending` dataset), the owner and blocked `notes` (Waiting on you, the board card, the
   Waiting-on-something-else list; an `awaiting-*` or `blocked-escalated` gate token stays so the
   owner still sees the gate), and the `summary` of an open finding under "Open findings" (a
   `V-SEC-*` code, or a finding on a security-sensitive issue; its id, code, severity and issue
   stay). Classification reads the raw queue notes, so a gate never changes class because its
   text is withheld. `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --include-security-text` keeps that text in `--json` and the
   text dashboard only; `--html`, `--data` and `--db-batch` are published surfaces and always
   withhold, with or without the flag.
   Who can open the published page is the publishing platform's access control, not a repo control.
4. **Workstreams** — done / in review / left / next per stream. On the Data dashboard a stream
   button above the board, or a row, shows only that stream (no buttons when there is one
   stream); `--html` ships no script, so it has the table without the filter
5. **Scope** (in, parked, deferred, blocked upstream, out; the issue filter, `all open issues` when none is set, when no entry is recorded),
   **Config**,
   **Usage budget** — see below — and **Run**: the run route from `run-context.json` (pattern,
   host, state store, question and forge channels, any missing capability), the decisions mode with
   the waiting count, `run /blackhole decide`, `retired sleep_mode ignored` while that block remains in `config.json`, and the coordination role (solo, manager, or peer of its manager)

Every top-level config block names the dataset that shows it, or `none` with a reason, in
`config-template.md` § Status page coverage (`V-CONFIG-03`): a run feature that adds config adds
its row there, and its panel bumps `bh-template-version`; the row's `Launch summary` cell names the
launch gate row or rows that show the block, or `Other config`. A sub-key no row claims still
appears by name under Other config.

**Usage budget** (`scripts/lib/campaign-status/budget.ts`) reads the host's usage source
(`usage-source.ts`; the host `run-context.json` records, else the environment's; Cursor has none, so
the panel says `usage not probed — <reason>`): on Claude, the rate-limit cache
`pace-gate.ts` and `usage-budget.ts` read (`resolveRateLimitCachePath`: `resource_policy.pace.cache_path`,
else `cache/rate-limits.json` under the host config directory; stale past the pace gate's fixed `600` s max age) and
shows: the **5-hour** % and reset, only when the plan has a current five_hour window (a weekly-only
plan shows no 5-hour row); the **Weekly** % and reset; **Workers allowed** with the
`workersAllowed()` verdict and its first reason (stop lines stay active when `usage_budget.enabled`
is false, returning `GO` with `parallel_max` below them; `unavailable` with `parallel_max` when
`usage_budget` is invalid, as the CLI returns); one **Forecast** row per distinct weekly
threshold (`no_new_starts_at`, `stop_campaign_at`): `weekly X% reached around <day HH:MM UTC>`,
or `not reached before the reset`, from the pace since the weekly window opened at 0%
(`forecastWeekly()`); **Weekly target** (`usage_budget.weekly.target_at_reset`, when set); **Pace**; the reading's age; and **Usage windows**, the windows the reading shows and its source. With no current reading it says
`usage not probed — <reason>`, except when the cache is only older than that max age and still
carries a current weekly window: then it shows that last reading, its age and, with a target, where
the line from 0% at the window start to `target_at_reset` at the reset stands now
(`weekly 21% at Tue 17 Nov 05:54 UTC, 4h 15m old (stale); target line 22.5% now`). Pacing still
treats a stale cache as not probed. Times are UTC, so every host prints the same page.

**Pace** is on every Budget panel, probed, stale or not probed. `weeklyPace()` (`usage-budget.ts`)
reads this session's own rows of `.blackhole/usage-history.jsonl` (the weekly readings `usage-probe.ts` appends, keyed by account; another account's rows are not used) plus the
reading on hand, keeps the readings of the current weekly window, and compares the slope over the
last `PACE_RATE_WINDOW_HOURS` (3) hours (the two newest readings when fewer) with the rate needed
to land on `target_at_reset` at the reset, `(target - used) / hours to reset`: `ACCELERATE` below
0.85× the needed rate, `DECELERATE` above 1.15×, else `ON TRACK`. It also gives the points over or
under the straight line from the window's first reading to the target at the reset:
`Pace: DECELERATE — 3.5%/h now vs 0.6%/h needed; 12 points over the line`. Without a target, with
fewer than two readings in the window, or past the reset it says `Pace: unknown — <reason>`. The
row is visibility only: nothing throttles on it, the usage gate still sizes the rounds. On a cloud
or Remote session the history only grows if the orchestrator probes at every turn and heartbeat
(`run-context.md`, Claude usage sources, step 2).

`--html` keeps its detail sections after these: in progress, waiting on you, waiting on
something else by reason class (`elseClasses()`), up next, recently done, and a closed native
`<details>` with host, checkpoint notes, and open findings. Owner items are re-read against the forge reads of the same run before rendering: an item whose PR merged, whose issue closed, or that no longer carries the configured owner-gate label (`decisions.owner_gate.pending_label`, default `needs-owner`) is dropped, and a read that failed drops nothing (`dropStaleOwnerItems()`). The text dashboard (`dashboard.ts`)
is shorter: it prints the headline, the board counts, your move, the scope, the newest
decisions and a **Usage budget** section (the same rows) above its queue sections, with no card list and no workstreams, and reads the same filtered `waiting_on_owner` list under `### Blocked`.
Among its queue sections, **Merge next** numbers every open PR once, with all the issues it closes (`#1, #2 (PR #50)`), in the order to merge it
(`mergeNextOrder`, `scripts/lib/merge-next.ts`): CI-fix PRs first, then parents, then children,
ordered over stack edges (`effectiveParent`), `depends_on`, `merge_after` and trunk-red parking. A forge-declared dependency (a "blocked by" edge or a stacked base set on the forge) is a `depends_on` edge after the sync (`forge-sync.md` § 6.8), so it shows exactly like a campaign-declared one. A `depends_on` issue that is finished, or that landed outside the queue (`landed_deps`), names no blocker (`unmetDependencies`). The CI-fix tier is
the trunk-red base fixes the `waiting-on-trunk-fix #N` notes name (`trunkFixIssues`). Each line names
its blocker — `waits on #N (stacked on)`, `waits on #N (depends on)`, `waits on #N (merges after)`, `waits on #N (trunk fix)`, `merge_hold`,
`waits on owner/repo#N (cross-repo, …)` (an unmet body line, `forge-sync.md` § 6.7, or a cross-repo edge declared on the PR, § 6.8),
`blocked: <notes>`, `after CI fix #N`, or `none` — and a loop of edges is printed as a `Cycle, not ordered` line instead of being walked.
It sits above "Stacked PR merge order", which it does not replace.
Visual rules: R-006 (`documentation/reference/product-principles.md`).

## State file

`.blackhole/status-artifact.json` is the one state file meant to be committed in a consumer repo
(`blackhole-state.md` § Paths), so every session and machine reuses the same link. On
`state_store: branch` it also travels with the state branch.
<!-- GENERATED by scripts/build.ts from src/references/status-page.md — do not hand-edit -->
