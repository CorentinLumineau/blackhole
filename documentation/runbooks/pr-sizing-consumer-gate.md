---
type: runbook
summary: "Consumer CI contract for grouped PRs under wave_scheduling.pr_sizing milestone mode"
status: current
review_trigger: "on change to wave_scheduling.pr_sizing or merge-gate consumer verification"
created: 2026-12-04
last_updated: 2026-12-11
---

# PR sizing — consumer CI contract

Blackhole can group ready issues into one plan, one implementer chain and one pull request when
`wave_scheduling.pr_sizing` resolves to **effective `milestone`** (`bun run scripts/doctor.ts`,
check `D-PRSIZING-01`). Bigger PRs are allowed only when the consumer repository attests that its
gate can catch regressions the wider diff might hide.

The monorepo rollout that defines the consumer-side gate lives at
[CorentinLumineau/monorepo#6110](https://github.com/CorentinLumineau/monorepo/issues/6110).

## What the consumer must run

For a **grouped** pull request (more than one `Closes #N`, or queue `group_members` length ≥ 2):

1. **Affected-test lane** — CI runs tests impacted by the combined diff, not only the lead issue's
   touch-paths. Set `consumer_gate_ready: true` in `.blackhole/config.json` only after this lane
   ships.
2. **Criterion-tagged tests** — each acceptance criterion the PR closes must map to at least one
   automated test the gate executes. Declare the tag convention as `ac_tag_pattern` (a `RegExp`
   source string). Example: `\\[US-[A-Z]+-\\d+#\\d+\\]` on test names or descriptions.
3. **Optional tiers** — `gate_tiers` names the suites the gate runs for grouped PRs (for example
   `unit`, `integration`, `e2e`). Absent means the campaign documents tiers only in the consumer
   repo; blackhole does not inspect CI configuration.

Singleton PRs (`mode: issue`, or effective `issue`) keep today's per-issue gate. Grouping never
relaxes review: `group-check.ts` and the reviewer still refuse a batch whose plan or diff mixes
separately-revertable concerns (`issue-splitting.md`).

## Config attestation (not detection)

The plugin cannot read a consumer's CI. These keys are **declared**, not detected:

| Key | Meaning |
|-----|---------|
| `consumer_gate_ready` | The affected-test lane for multi-issue PRs is live |
| `ac_tag_pattern` | AC tag regex compiles; unset keeps effective mode at `issue` |
| `gate_tiers` | Named suites the consumer runs for grouped PRs |
| `batch_verify` + `batch_gate_allows` | Opt-in batched verification at merge (`merge-gate.md` § 9) |

Rollback: set `mode: issue` — dispatch returns to one issue per PR regardless of other flags.

## Escape-rate signal

`bun run scripts/campaign-status.ts --json` includes `pr_sizing_escape`: post-merge BLOCK findings
on merged grouped PRs vs singletons since `campaign_started_at`. Use it to compare whether bigger
PRs regress more often once grouping is enabled; it is advisory and never blocks a merge.
## Initiative milestones

An initiative milestone PR (branch `initiative/<id>-m<n>`, queue entries carrying `initiative` and
`milestone_id`) is graded by the same per-PR contract as a grouped PR above: the affected-test lane,
`consumer_gate_ready` and `ac_tag_pattern` attestations are unchanged and nothing here relaxes them.

To compare milestone PRs against singleton PRs, export the merged PR facts and run the reader:

```bash
gh pr list --state merged --limit 200 --json number,title,headRefName,additions,deletions,changedFiles,mergedAt,body,statusCheckRollup > prs.json
bun run scripts/pilot-comparison.ts --prs prs.json
```

The table reports lines, files, issues, review rounds (`rounds_to_lgtm`, else `review_iteration`),
CI reds (final-state `FAILURE` checks on the PR head, not retries) and post-merge BLOCK findings per
group, then the `pr_sizing_escape` rates. A fact the inputs do not carry renders `n/a`, never `0`.
The reader writes nothing and has no state of its own.

Without `--prs` the reader takes the merged PRs from the configured forge instead of a file:

```bash
bun run scripts/pilot-comparison.ts --campaign-dir .blackhole
```

It reads `repo` and `forge` from `<campaign-dir>/config.json` (default `.blackhole`) and the queue and
ledger from the same directory (`--queue` and `--ledger` still override), then prints the same table
and `pr_sizing_escape` footer. For each merged PR (at most the last 300) it reads the PR once for
lines and files and its checks once for CI reds (failed check runs), serially: about 5 to 6 REST
calls per merged PR on GitHub (the checks read re-reads the PR and pages check runs, statuses and
workflow runs) and about 3 on Gitea, so a full run spends up to roughly 1800 of GitHub's 5000
hourly calls. GitHub and Gitea report lines and files; GitLab does not, so those two columns render
`n/a` there, as does any column whose per-PR reads all failed. When some per-PR reads fail, the
sums cover only the PRs that were read and one stderr line says how many failed. A missing `config.json`, a config without `repo` or a failed PR-list read exits 1
rather than printing an empty table.

### One pilot against its period

An initiative whose milestone PRs merged from other heads (for example `claude/<slug>-m<N>`) is not
recognised by the `initiative/` prefix alone. Name it, optionally with a window:

```bash
bun run scripts/pilot-comparison.ts --initiative backlog-sweep-2026-12 [--since <ISO>] [--until <ISO>]
```

`--initiative <slug>` counts a merged PR as the pilot when its head is `[<lane>/]<slug>-m<N>` or a queue
entry with that `initiative` points at it. `--since` and `--until` bound `mergedAt` (inclusive); with
`--initiative` and neither flag the window is the pilot PRs' first to last merge. Singletons are the
merged PRs in the window that are neither the pilot's nor another initiative's. The table opens with a
line naming the initiative and the window, and the JSON carries it as `scope`. The forge adapter cannot
filter by date, so the window is applied client-side to the newest 300 PRs (`--read-cap <n>` changes it)
and the header says so; only the PRs inside the window get the per-PR reads. When the listing is full
and its oldest merged PR is newer than the window start (for a derived window: no PR older than the
oldest pilot PR was listed), PRs inside the window were never read, so the reader exits 1 and names
`--read-cap` instead of printing low counts. Without these flags the output is unchanged.

The table is evidence only. It does not change `wave_scheduling.pr_sizing.mode` and records no
owner decision; the owner reads it before deciding whether to leave `mode: issue`.

### Per-initiative budgets

`wave_scheduling.pr_sizing.initiatives.<initiative-id>` may override `max_loc`, `max_files` and
`max_issues` for that initiative's milestone PRs. Each value is a positive integer bounded by a hard
ceiling: `1200` lines, `24` files, `20` issues. Without an override a milestone keeps the fixed budgets of
`600` lines, `12` files and `3` domains, has no limit on its number of issues and may hold `60` acceptance
criteria (`MILESTONE_BUDGETS`), so `max_issues` here only makes milestones smaller. The plan of a
milestone of one issue is measured against the global `max_criteria` (`12`) for its tasks, as an advisory
only: R6 refuses a unit of two or more issues, never one issue. A
value above its ceiling, a non-integer, or any other key under an initiative is refused, never
clamped. `bun run doctor` reports the refusal as `D-PRSIZING-01` with the exact key path, for
example `wave_scheduling.pr_sizing.initiatives.<id>.max_files: exceeds hard ceiling 24, got 30`.
`mode` and its default are untouched. `sizingForIssue` in `scripts/lib/pr-sizing.ts` (over
`sizingForInitiative`) resolves a unit's effective budgets from its lead queue entry: the override is
enforced by `wave-plan` R6, `group-check` and `plan-quality-gate --budget` for a lead entry that
carries `initiative`, and a lead without one keeps the global budget. `merge-batch` reads no budget
(only `batch_verify` and `batch_gate_allows`), so overrides never change its plan. `initiative-design
--initiative <id>` reads the override of that initiative; the generic `proposeGroups` pass keeps the
global budget.
