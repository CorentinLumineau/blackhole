# CI pipeline mode

Whether a turn waits for the remote CI of a pull request (`pipeline.ci_mode`, `readCiMode` in
`scripts/lib/ci-watch.ts`). `blocking`, the default, is the CI wait of `phase-loop.md` § Merge protocol
step 2. `async` never waits: the pull request is recorded, the next issue starts, and a later turn reads its CI.

`async` changes when a turn looks at CI, never whether a gate runs. Local checks, the independent review,
the security review, green CI on the exact head, every step of the merge protocol and the owner gates
apply as in `blocking`.

## Implement pass

A worker implements, runs the local checks, opens the pull request and returns. The review starts at once: it
needs no CI. When the review and its fix rounds are done, the turn plans the next wave. Nobody sleeps on CI,
polls it or watches it: no CI-wait poller, no `gh run watch`, no check-in per pull request.

## Drain pass

After the forge sync and before every `wave-plan.ts plan`, also a second plan in the same turn. A worker that pushed since the last
drain left its pull request on the old head's `needs-fix`, and the plan would start a second fix:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/ci-drain.ts --campaign-dir <abs repo-root>/.blackhole
```

It reads each own open pull request once, writes `ci_watch` on its queue entries (`queue-dag.md`) and prints a
report. The wave plan then acts on it:

| `ci_watch.state` | CI of that head | What the plan does |
|------------------|-----------------|--------------------|
| `awaiting-ci` | Running, or not started | Holds the merge as `awaiting-ci`. It takes no worker slot. A review, a fix round or a rebase still runs |
| `ready` | Green | `merge-gate`, once the pull request has its LGTM. The merge protocol reads CI again on the head it merges |
| `needs-fix` | Red | `ci-fix`, before any new issue. A review verdict that asks for changes goes first, as a `fix-round` |
| `merged` | Merged | Nothing. The entry keeps the record |

- Diagnose a red head before its `ci-fix` worker is spawned (`ci-diagnosis.md`). Only a genuine failure gets the worker. After a
  rerun of a failed environment, drain and plan again: the head is `awaiting-ci` once more.
- A watch belongs to one commit. A push starts a new wait, whatever the old head's CI said.
- An owner gate workflow that failed does not make a head red: it waits for a person. The merge gate still refuses it.
- `unread` lists what the forge did not answer for, and heads that moved during the read. Those keep their last state until the next turn. The forge sync
  removes a `ci_watch` of an older head, so that state is never the verdict of a commit the sync knows was replaced.
- A warning that names `merge_ready.required_checks` means skipped checks keep that head waiting until the key is set.
- A head that waits for a check only the target branch runs never gets it. Move that name to `merge_ready.target_required_checks`, and
  leave in `merge_ready.required_checks` a check that runs on every pull request (`config-template.md`).
- `stuck: true` marks a head that has waited two hours (`STUCK_AFTER_MS`). `ci-drain.ts` writes it to `ci_watch.stuck`, so the queue keeps it
  between turns. `drainStep` holds a stuck head as `owner`, so the plan stops resting on `wait-ci` for it: diagnose it
  (`ci-diagnosis.md` § Stuck head), do not wait longer. Only a green or red read or a push clears `stuck`; a rerun that stays pending keeps the head held for the owner.
- `started_meanwhile` names the units started while the head waited, from `pace-log.jsonl`: the evidence that nothing waited.
- `ci_queue` is the runner load (`null` unless `ci_capacity.enabled`). When `queued_jobs` is above `queue_allowance`,
  prefer fewer and larger pull requests for the next units (`queue-dag.md`). The number of open pull requests stays bounded by
  `wave_scheduling.max_open_agent_prs`, and the usage gate already lowers the worker count for a long queue.

## Merge protocol under `async`

Steps 0 to 5 run in their order, with one change to steps 2 and 2.7: read the checks once.

- Green: go on.
- Still running, or a step of this turn just pushed to the branch (a promoted review artifact, a base merge):
  stop this pull request for the turn and take the next one. The next drain pass reads the new head.
- Red: `ci-diagnosis.md`. Where it says to resume the poller after a rerun, end there: the drain reads the rerun.

With `ci_wait: pr-events` (`project-thread-mode.md`), a CI event only wakes the thread. The turn it starts runs the drain pass.

## When only CI is left

`wave-plan.ts plan` prints `rest: wait-ci`: arm one wake in 10 minutes, end the turn, and drain and plan again on
that wake. The campaign is not finished and nothing is parked. This is the only wake `async` arms for CI.

## Turning it off

Set `blocking` or remove the block, then run `ci-drain.ts` once: it removes the `ci_watch` records. Until then the wave plan already
ignores them (`withoutCiWatch`), but the status page and the roadmap still show them.
<!-- GENERATED by scripts/build.ts from src/references/ci-pipeline.md — do not hand-edit -->
