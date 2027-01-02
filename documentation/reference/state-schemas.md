---
type: reference
summary: "Published JSON Schemas for the campaign queue, findings ledger, session heartbeat and lifecycle: where to find them, version rule, read-only use, and how to tell an issue is held"
status: current
review_trigger: "on a change to schemas/ or to the queue, ledger or session record fields"
created: 2026-12-22
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
---

# State schemas

Blackhole publishes JSON Schema 2020-12 files for the state other tools may read, and one data file, `schemas/lifecycle.json`, that lists the state machines (`documentation/reference/lifecycle.md` shows them as diagrams).

| Schema | Describes |
|---|---|
| `schemas/queue.json` | `<repo>/.blackhole/queue.json`: issues, initiatives, milestones, claims |
| `schemas/findings-ledger.json` | `<repo>/.blackhole/findings-ledger.json`: findings and routing decisions |
| `schemas/campaign-session.json` | `<git common dir>/blackhole/campaigns/<session>.json`: one heartbeat per campaign session |
| `schemas/agent-wait.json` | `<repo>/.blackhole/agent-wait.json`: CI wait of each merged pull request, per issue |
| `schemas/scaling.json` | the input and the answer of `scripts/scale.ts`: how many workers may run, and why |
| `schemas/initiative-plan.json` | `<repo>/documentation/milestones/<name>/plan.json`: the plan of one initiative and the result of each milestone, committed by pull requests |
| `schemas/deviations.json` | `<repo>/documentation/reference/deviations.json`: differences from a reference that were chosen on purpose, committed by pull requests |
| `schemas/lifecycle.json` | every state machine of the campaign as data: states, final states and allowed moves |

Each file sits at the root of this repo and at the root of every bundle that ships templates, so an
installed plugin carries the schema of its own version.

## Version rule

`schema_version` and `backward_compatible_since` are integers at the root of each schema. A reader
written for version N can use a schema whose `backward_compatible_since` is N or lower. The state files
themselves carry no version, so read it from the schema of the installed plugin. Adding an
optional field or an enum value raises `schema_version` only. Removing or renaming a field, or
changing its meaning, raises both.

Objects stay open: a reader ignores keys it does not know. Old ledger rows can use spellings that
nothing writes now. `legacy_aliases` beside a field maps the known ones to their current value.

## Read only

Only a blackhole campaign writes the state files. Another tool reads them and never edits them. A missing file means
that no campaign has run here, not that something is broken.

The deviation journal and the initiative plan file are no state files: they change by pull request, like any document. A
missing journal means that no deviation is recorded, a missing plan file that the campaign designs its own initiatives.

## Is a campaign running?

Yes when a session record's `heartbeat_at` is at most `lease_minutes` old (40), or (on the same
host, when `host_pid` is set) when the recorded host process is still running and verified by its
command (`host_pid_cmd`), start time (`host_pid_started_at`), or session argv (`liveness:
"pid-verified"`). Records cover the worktrees of one clone. A campaign in another clone or on
another machine does not appear.

## Is an issue taken?

An issue is taken when its `status` is neither `merged` nor `closed`, and at least one of these holds:

- `status` is `in-flight`
- `dispatch` is an object
- `pr` is a number
- `initiative` and `milestone_id` name a milestone whose `status` is `pending` or `in-flight`
- `labels` has an entry that starts with `in-progress:` or `agent:`
- `notes` starts with `another session:`, `another lane:` or `open PR:`

The rule can report an abandoned issue as taken: releasing a milestone claim removes the forge label
but leaves `initiative` and `milestone_id` in the queue. The last two can name a holder outside this campaign. The queue is a local cache, so check the
issue's labels on the forge before you start work on it.

## Drift

`scripts/state-schemas.test.ts` fails when a status, phase, severity, role or trigger list differs
from its constant in the code, when a documented queue, initiative, milestone or finding field is missing from its schema,
or when an example fixture stops validating. Other fields are not checked: update their schema by hand.
