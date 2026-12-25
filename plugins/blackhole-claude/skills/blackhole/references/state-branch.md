# State Branch

Campaign state (`queue.json`, `findings-ledger.json`, the checkpoint, plans, staging) lives in
`.blackhole/` on the main clone's disk. Claude Code cloud sessions, Project threads, Cursor Cloud
agents and CI runners reclaim that disk when the session ends, so a campaign there would restart
from nothing. Run context routes those runs to `state_store: branch`
(`run-context.md`); it does the same for a linked git worktree on a host whose disk persists,
where several slots share one repository and need one shared copy of state. This file says what
that means. Decision:
`documentation/decisions/ADR-049-branch-state-store.md`.

## Push at every turn end

After the checkpoint write order (`checkpoint-protocol.md` § Write order, step 4), from the main
clone:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/state-branch.ts push --message "chore(state): turn <orchestrator_turn_id>"
```

It commits the state files to the `blackhole/state` branch on `origin`, on top of the branch's
current tip, and pushes it. It never touches the working tree, the index or the checked-out
branch, and it adds no commit when nothing changed.

### Merge and retry

Each worktree records the `blackhole/state` tip it last pulled or pushed in
`.blackhole/.tmp/state-branch-base` (local only, never pushed). When the remote tip differs from
that base, when no base is recorded (a worktree that never ran `pull`), or when the push is
refused and the remote tip has moved meanwhile, the push fetches the latest tip and merges `queue.json` (by issue
key), `findings-ledger.json` (by finding `id`), `pending-decisions.json` (by `PD-` id) and
`owner-decisions.json` (row by row) against the recorded base before committing, then retries, at most 3 times; a push that meets another push's ref lock waits and retries within the same bound. Entities that only the remote holds are kept,
a field changed on one side wins, and an entity (an issue removed with `--allow-shrink`,
findings rotated to `archive/`) or a field deleted on one side stays deleted unless the other side
edited it. In a queue entry, `initiative` with `milestone_id`, and `group_id` with `group_lead` and
`group_members`, each count as one field. With no base, the merge is two-way and cannot see
deletions, so what only one side holds is kept.
Two machines can give one id to two different findings (or routing decisions). Both rows are kept: the remote one keeps the id,
and the local one takes the next free id and adds its old one to `renumbered_from`.
`owner-decisions.json` keeps every row of both sides, each side in its own order, interleaved by date, a row both hold
once. The merge decides nothing about holds: the reader does (`holdInForce`, `scripts/lib/hold-rulings.ts`), from what
each release row saw. A hold carries a `nonce`, and a release recorded by `campaign-record.ts` lists in `releases` the
holds its own copy had in force; it acts on its own `refs` only. A `Hold` on a PR or BR card, recorded in the text only (`saysHold`), releases nothing and is never in force for `holdInForce`; only `merge-approval.ts` counts it, against a yes. A number is held while a hold on it is released by no row: a release
releases it when dated later, or on the same day when `releases` names it, so a hold recorded elsewhere that day stays
held until a slot that has pulled it releases it. A same-day release without `releases` (hand-written, or recorded
before the field existed), and an undated one, release the holds listed before them. A merge keeps the order one slot
wrote, but such a row can end up listed after another slot's same-day hold and release it; record the hold again to
hold the number. A parked question answered or removed on either side leaves `pending-decisions.json`, its `blocks` are the
union of both sides, and `next_id` only grows. The same question with the same options parked under two ids is one
row: with the same `evidence` the published row, which keeps its id and date; with different `evidence` (an initiative
paused again for another reason) the row asked later, and an answer to the earlier id does not settle it.
One question both copies minted under one id with different `evidence` follows the same rule after the local row, or
its recorded answer, took the next free id with `renumbered_from`: the published id keeps its reason. `resolve` stores
the `evidence` it answered (empty for a question parked without one), and an answer settles only a question with that
reason; an answer without the field (an older one) settles any. An id a merge left parked with another reason than this copy had is refused by
`resolve` until `decide` has listed it (a forced pull replaces the local copy and says nothing). Once another copy has
answered it, `resolve` takes only a refusal. An id that an answered question has left takes none, as two questions can
have had it: `resolve` records nothing and names the current id. A refusal of either
of two ids a merge split that way counts against an approval of the other one given for the same item that day or before, and
`apply-owner-approval.ts` refuses an id while the other one is still parked. A row without `refs` is about any item.
Items another slot added to a question that was answered without them are parked again under a new id: the
recorded answer and its `refs` are never widened.
Two different questions minted under one `PD-` id are both kept: the local one is renumbered, in the parked list
and in its recorded answer, with `renumbered_from`. A `PD-` id already quoted outside the state files (a comment,
a commit message) still names the published question.
`park` and `resolve` print the id as it stands after their publish. Each clone notes in `.tmp/pd-shown.json` which
question an id stood for when it was printed, when the forge sync minted it, and when a merge renumbered it (the
former and the new id, also when both copies parked one question under two ids): `resolve` syncs first and, like
`apply-owner-approval.ts`, refuses an id that now names another question, recording nothing. A note for
another question is replaced only by `decide`, and `park` mints no id noted here: where a merge leaves a question under an id
last told for another one, `resolve` refuses that id until `decide` has listed it (`park` and a fast-forward also say so).
An unreadable `pd-shown.json` counts as empty, and it is ignored for an approval whose `refs` name the PR unless the noted question concerns that PR too.
`decisions.jsonl` keeps every line of both sides, in time order, on a push and on a pull, also with `--force`. Every other file follows the same rule as a whole: the side that changed it since the base wins, a file changed on both sides
keeps the local copy, and one deleted here leaves the branch unless the remote changed it. A file that is gone from the branch is
kept here and returns with the next push, because an older build or a recreated branch drops files nobody deleted: to
delete one for good, delete it on every machine. What the push takes from the remote is also written to the local
`.blackhole/`, and the tip it merged is recorded, so a push that fails can be repeated. With no base, only files missing
here are taken. `queue.json`, `findings-ledger.json`, `owner-decisions.json`, `pending-decisions.json` and `decisions.jsonl`
missing here are restored from the branch, never deleted from it. A push is refused while a file the branch holds is behind a symlink here.
The merged queue and ledger must pass `state-write-guard.ts`; a refusal stops the push with its reason. A push is also
refused when `queue.json`, `findings-ledger.json` or a decision file does not parse, or the queue or ledger is empty
while the branch tip still holds entries. That check
judges neither queue transitions nor the wave receipt, which bound the local writes the merge combines.
Stop and report it after the retries are spent.

## Pull before reading state

On bootstrap (right after run-context resolution) and on every resume, before reading
`.blackhole/`:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/state-branch.ts pull
```

| Exit | Meaning |
|------|---------|
| `0` | Restored, already matching, or no `blackhole/state` branch yet (a first run) |
| `1` | A local file differs from the branch; nothing was written. The disk may be newer than the last push: keep it unless the user says otherwise, then `--force` takes the branch copy. Also `1`: the tip holds a malformed queue, ledger or decision file, which is never installed (`--force` included). The other files are restored and the message names the last commit where it parses, which may hold entries newer than the local copy; the next push merges the local copy with that one and publishes the result |
| `2` | Malformed call |

## What travels

Everything under `.blackhole/` except `archive/`, `hook-events/`, `.tmp/`, `*.tmp` files and the
signals and logs that describe one machine (`run-context.json`, `plugin-update.json`,
`worker-context.json`, `pace-log.jsonl`, `usage-history.jsonl`, `usage-stale-aborts.jsonl`, `status-refresh.json`, `wave-plan.json`, `wave-receipt.json`),
which the next machine derives again. Restores are byte-for-byte.

## Local-only steps

On `state_store: branch`, the installed plugin cache refresh (`blackhole-protocol.md` § Branch &
Worktree Hygiene) is skipped, said once in the turn.

There is no long-lived plugin cache on such a machine. Transcript recovery
(`recovery-protocol.md`) still runs: it reads transcripts of the current session, which exist on
any machine while that session lasts.
<!-- GENERATED by scripts/build.ts from src/references/state-branch.md — do not hand-edit -->
