---
type: reference
summary: "Published JSON Schemas for the campaign queue, findings ledger and session heartbeat: where to find them, version rule, read-only use, and how to tell an issue is held"
status: current
review_trigger: "on a change to schemas/ or to the queue, ledger or session record fields"
created: 2026-12-22
last_updated: 2026-12-22
related:
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
---

# State schemas

Blackhole publishes JSON Schema 2020-12 files for the state other tools may read.

| Schema | Describes |
|---|---|
| `schemas/queue.json` | `<repo>/.blackhole/queue.json`: issues, initiatives, milestones, claims |
| `schemas/findings-ledger.json` | `<repo>/.blackhole/findings-ledger.json`: findings and routing decisions |
| `schemas/campaign-session.json` | `<git common dir>/blackhole/campaigns/<session>.json`: one heartbeat per campaign session |

Each file sits at the root of this repo and at the root of every bundle that ships templates, so an
installed plugin carries the schema of its own version.

## Version rule

`schema_version` and `backward_compatible_since` are integers at the root of each schema. A reader
that knows version N can read a file whose `backward_compatible_since` is N or lower. Adding an
optional field or an enum value raises `schema_version` only. Removing or renaming a field, or
changing its meaning, raises both.

Objects stay open: a reader ignores keys it does not know.

## Read only

Only a blackhole campaign writes these files, through its write guard. Another tool reads them and
never edits them. A missing file means that no campaign has run here, not that something is broken.

## Is a campaign running?

Yes when a session record's `heartbeat_at` is at most `lease_minutes` old (40). Records cover the
worktrees of one clone. A campaign in another clone or on another machine does not appear.

## Is an issue taken?

An issue is taken when its `status` is neither `merged` nor `closed`, and at least one of these holds:

- `status` is `in-flight`
- `dispatch` is present
- `pr` is a number
- `initiative` and `milestone_id` are both set
- `labels` has an entry that starts with `in-progress:` or `agent:`
- `notes` starts with `another session:` or `another lane:`

The last two can name a holder outside this campaign. The queue is a local cache, so check the
issue's labels on the forge before you start work on it.

## Drift

`scripts/state-schemas.test.ts` fails when an enum differs from the constant the write guard uses,
when a field documented in the references is missing from a schema, or when an example fixture stops
validating.
