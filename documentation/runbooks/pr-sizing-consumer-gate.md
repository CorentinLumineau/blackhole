---
type: runbook
summary: "Consumer CI contract for grouped PRs under wave_scheduling.pr_sizing milestone mode"
status: current
review_trigger: "on change to wave_scheduling.pr_sizing or merge-gate consumer verification"
created: 2026-12-04
last_updated: 2026-12-04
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