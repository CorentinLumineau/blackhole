# Status Page — One Live View of the Campaign

The owner checks campaign state on one self-contained HTML page instead of asking the agent. The
page is rendered from `StatusReport` (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --json`, the same counts
as the text dashboard in `coordinator-dashboard.md` § Status page) into a single local static file
(`.blackhole/.tmp/status.html`) via `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html`.

Gated by `config.json` → `status_page.enabled` (`config-template.md`, default `true`). When it is
`false`, skip `--html` generation and stale-check refresh; the text dashboard and `--json` are
unaffected.

## When to refresh

| Event | Who |
|-------|-----|
| Campaign start, after bootstrap and before the first spawn | `coordinator` (Pattern B) or the main-chat orchestrator (Pattern C) |
| Every checkpoint write — `checkpoint-protocol.md` § Write order, step 5 | `orchestrator` |
| The main chat hands the turn back while workers are still in flight (Pattern C) | main-chat orchestrator |
| `status` mode / the owner asks for status | whoever runs `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts` |

A refresh is cheap and idempotent: regenerate `.blackhole/.tmp/status.html` atomically. Online it
reads the forge counts, then two adapter reads per open PR the board shows (`prView` for the review
label and mergeability, `prChecks` for CI; at most `PR_SIGNAL_CAP` = 15 PRs,
`scripts/lib/campaign-status/pr-signals.ts`), then the merged PRs (`prList`, newest 300, or 1,500
when 300 do not reach back 7 days). All reads go through the configured forge adapter (`github`,
`gitea` or `gitlab`). On GitLab, the newest merge request pipeline that tested the head commit
counts, falling back to the newest branch pipeline only when none exists. A finished check passes
only when it succeeded, was neutral or was skipped; a PR with no checks (or only skipped checks)
reads as "no CI", never green.

The reads are independent. `--no-gh` reads nothing from the forge and every PR card says "CI not
checked". A failed CI read keeps the review verdict and conflict check; a failed review read keeps
CI. The review verdict is the PR's `ai-review:*` label (`merge-gate.md`); formal reviews are not
read.

Merged PRs make two things: a campaign PR merged since `queue.json` `campaign_started_at` that no
queue entry names becomes a done card in its workstream, and a queue entry without `pr` matches a
merged PR whose body closes its issue (`Closes #N`). Limits: newest 300 merged PRs (1,500 for the
7-day issues-per-PR ratio); without `campaign_started_at` no unnamed PR is counted; `scope_labels`
filters unnamed merged PRs (`scope_milestone` does not apply to PRs); closing references are read
from PR bodies only.

A failed refresh is reported in one line and never blocks the turn: the checkpoint is the SSOT,
this page only shows it.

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
item 6). Only `scripts/campaign-record.ts` writes these two files (atomic, validated, idempotent):

```bash
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope --kind in --text "Open issues in milestone v2.0" --filter
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope --kind parked --text "Theme editor" --refs 111 --reason "another team owns it"
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts decision --text "Park the theme editor: another team owns it" --refs 111
```

`--filter` marks the line the launch gate writes for the issue filter and replaces the previous
one. An entry naming `--refs` takes those issues from older entries. A missing headline or blocker
section falls back to a generated summary from the counts, and an unrecorded scope shows the issue
filter (`all open issues` when none is set).

Derived, never recorded: card stages, workstreams (`status_page.streams`, `config-template.md`;
one stream `All work` when absent), quick links (the forge's PR, issue and CI pages, plus
`status_page.links`), and config rows (`config.json`, plugin version, and Roadmap).

## Refresh procedure

0. The forge sync records runtime worker cost once a day, whatever `status_page.enabled` says. To
   record it on demand, run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/worker-context-report.ts --transcripts <host transcripts dir> --record`
   (writes `.blackhole/worker-context.json`, which the status view reads; skip when no transcript
   directory is known).
1. With no `queue.json` yet (a fresh checkout holding only `config.json`), run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-sync.ts` first (`forge-sync.md` § Queue builder script).
2. Render the static HTML page:
   ```bash
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html
   ```
   This writes `.blackhole/.tmp/status.html` atomically (override with `--out <path>`), escapes
   every state value, loads nothing from the network, and prints the output path on stdout. Print
   the path once per session (`📄 Status page: .blackhole/.tmp/status.html`); later refreshes
   rewrite the same file silently.
3. After the write succeeds, record the refresh:
   ```bash
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --record-refresh .blackhole/.tmp/status.html
   ```
   It stores that file's mtime in `.blackhole/status-refresh.json` (per machine, never committed).
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --stale-check` exits 1 with the `--html` refresh command
   while `queue.json`, `findings-ledger.json`, `owner-decisions.json`, `pending-decisions.json`,
   `config.json`, or `campaign-checkpoint.md` is newer than the record (and exits 0 when
   `status_page.enabled` is `false`). A failed refresh is never recorded.

## Page layout

Top to bottom, the sections of `--html` (`scripts/lib/campaign-status/html.ts`), all derived from
one `StatusReport` (`--json`) per ruling R-006 (`documentation/reference/product-principles.md`):

1. **State banner & overview** — campaign name, turn, state (`RUNNING` / `WAITING ON YOU` /
   `IDLE` / `DONE`, or `STALE` when the newest of checkpoint and queue write times is older than
   `STALE_AFTER_HOURS` = 2 h, `staleness.ts`), last activity relative and UTC, static render
   timestamp with the `STALE_AFTER_HOURS` threshold, owner next action, headline, one progress bar
   (done vs total scope), six stage counts (done, in review, on you, blocked, parked, not started),
   `· forge not checked` when offline, and quick links (`status_page.links` + forge pages).
2. **Your move** beside **Blocking the run** (two-column layout on desktop, stacking on narrow
   screens): numbered links in Your move (PRs delivered at LGTM or held for the owner first, then
   owner gates, then other ready PRs; multi-issue PRs collapse to one line; followed by parked
   `concept_approvals` when non-zero, without inflating `on_you`), beside Blocking the run; then
   **Decisions waiting for you** (`pending-decisions.json`, most-blocking first, with `Answer them
   all with /blackhole decide`).
3. **Stage board** — five columns laid out side by side as pale panels with plain bordered cards:
   in review (`ready`, `review`, `active`), blocked, not started (`you`, `todo`), parked, done.
   Four cards per column, the rest in a native `<details>` "N more". Cards with decision records
   carry an `#decisions` anchor showing the count.
4. **Decisions** — the read-time decision journal (`scripts/lib/decision-journal.ts`, ADR-083 D7),
   newest first, showing the first 10 non-route rows with the rest in a native `<details>` (route
   records and archives are omitted from the HTML default view; run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/decision-journal.ts --include-archives` for archived decisions, or add
   `--kind route` for route records — also supporting `--since`, `--issue`, `--pr`, `--actor`,
   `--text`). Skipped malformed records are
   counted, never drawn. Status reports (`--json` and `--html`) are capped at the newest 200
   non-route and 100 route rows (300 chars per text/reason). Security-sensitive free text
   (`isSecuritySensitive(issue, route?)` or `V-SEC-*` findings) is always withheld in `--html`
   (`details withheld (security-sensitive)`); `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts
   --include-security-text` unlocks it only in `--json` and the text dashboard.
5. **Workstreams** — done / in review / left / next table (`status_page.streams`), **Scope**,
   **Config**, **Usage budget** (below), and **Run** (route, decisions mode and waiting count,
   coordination role, doc carry, docs lifecycle, parallel workers/slots/lanes).
6. **Detail sections** — In progress, Waiting on you (PRs ready to merge with Open PR / Files
   changed links, and owner gates after `dropStaleOwnerItems()`), Waiting on something else grouped
   by reason class (`elseClasses()`), Up next, Recently done, and a collapsed `<details>` with Host
   and environment, Recent events, PR sizing escape rate, and Open findings.

Every top-level config block declares its status-page section (or `none` with a reason) and its
launch summary row in `config-template.md` § Status page coverage (`V-CONFIG-03`,
`scripts/checks/status-coverage.check.ts`).

**Usage budget** (`scripts/lib/campaign-status/budget.ts`) reads the host's usage source
(`usage-source.ts`: rate-limit cache `resource_policy.pace.cache_path` else `cache/rate-limits.json`
under the host config directory; stale past 600 s) and displays 5-hour %/reset (when present),
Weekly %/reset, Workers allowed + `workersAllowed()` verdict (stop lines stay active when
`usage_budget.enabled` is false, returning `GO` with `parallel_max` below them; `unavailable` with
`parallel_max` when `usage_budget` is invalid), Forecast rows for weekly thresholds, Weekly target
(`usage_budget.weekly.target_at_reset`), **Pace** (`weeklyPace()` over
`.blackhole/usage-history.jsonl` comparing 3 h slope against `(target - used) / hours to reset`:
`ACCELERATE` < 0.85×, `DECELERATE` > 1.15×, else `ON TRACK`; visibility only), reading age, and
Usage windows. Stale caches with a current weekly window display their last reading and target line
while pacing treats them as not probed. All times are UTC.

The text dashboard (`scripts/lib/campaign-status/dashboard.ts`) prints a compact markdown view
(headline, board counts, moves, scope, newest decisions, Usage budget, Run, queue sections, and
**Merge next** via `scripts/lib/merge-next.ts` above "Stacked PR merge order") from the same
`StatusReport`.
<!-- GENERATED by scripts/build.ts from src/references/status-page.md — do not hand-edit -->
