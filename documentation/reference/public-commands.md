---
type: reference
summary: "The commands another tool may run: inputs, JSON output fields, exit codes, schema_version and how long an old version is supported"
status: current
review_trigger: "on a change to a public command's flags, output or exit codes"
created: 2026-12-23
last_updated: 2026-12-28
related:
  - documentation/reference/state-schemas.md
---

# Public commands

These are the scripts another tool may run. Every other script, flag and output is private and may change
in any release. Run one as `bun run <plugin root>/scripts/<name>.ts`. The state files a tool may read are
listed in [state-schemas.md](state-schemas.md).

## Version and compatibility window

Each JSON output carries an integer `schema_version`, per command. One rule covers all five commands,
the one `schemas/scaling.json` states for `scale.ts`:

- An added key keeps the version. A reader ignores keys it does not know and accepts the versions it was
  written for.
- A removed, renamed, retyped or redefined key or exit code raises the command's `schema_version`. The old
  form stays for at least one minor release, beside the new one.
- Output without `schema_version` comes from a release older than this document.

`scripts/public-commands.test.ts` pins each shape and fails on any change to it, an added key included.

## Unsupported host

`pace-floor.ts` and `usage-budget.ts` exit `3` on a `--host` value they do not know, print nothing on stdout
and name the accepted values on stderr. Test the exit code, not the message. Releases older than this
document exit `2` with a message containing `--host must be`.

## `pace-floor.ts`

The catchup pace line.

- Inputs: `--usage <file>`, `--cache <path>`, `--host <name>`, `--group <name>`, `--config <path>`,
  `--now <epoch s>`, `--weekly-target <pct>`, `--five-hour-target <pct>`.
- Output, one line, `schema_version` 1: `status` (`ok`, `unreadable`, `no-weekly`), `floor_pct`,
  `elapsed_h`, `target_pct`, `shortfall_pct`, `used_pct`, `five_hour_pct`, `five_hour_line_pct`,
  `five_hour_target_pct`, `five_hour_gap_pct`, `resets_at`, `plan`, `source`, `reason`. A value that was not
  read is null.
- Exit: `0` on every status, `2` on bad input, `3` on an unsupported host.

## `usage-budget.ts`

The usage gate: may workers start, and how many.

- Inputs: `--parallel-max <n>`, `--usage '<json>'` or `--usage-file <path>` or `--cache <path>`,
  `--host <name>`, `--group <name>`, `--config <path>`, `--now <epoch s>`, `--floor <pct>`,
  `--pinned-floor`, `--weekly-target <pct>`, `--five-hour-target <pct>`, `--no-spawn-at <pct>`,
  `--stop-workers-at <pct>`, `--ci-capacity '<json>'` or `--ci-capacity-file <path>`, `--slot-cap <n>`,
  `--slots-dir <path>`. `--floor` or `--parallel-max` is required.
- Output, one line, `schema_version` 1: `verdict` (`GO`, `NO-SPAWN`, `STOP-WORKERS`, `NO-NEW-STARTS`,
  `STOP-CAMPAIGN`, `PACE-WAIT`, `SKIP`, `unavailable`), `workers`, `reasons`, `wake_at`, `hours_to_reset`,
  `weekly_fit`, `five_hour_pct`, `weekly_pct`. With `--floor`: `floor_pct`. With a `scaling` config block, a
  CI reading or a slot cap: `fit`, `ci` (the reading: `idle_runners`, `queued_jobs`, optional
  `busy_runners` and `queue_allowance`; or null), `free_slots`.
- Exit: `0` on any verdict, `2` on bad input, `3` on an unsupported host.

## `peer-campaigns.ts detect`

Which other campaign sessions work in this clone. Reads only. Its `heartbeat` and `release` subcommands are
private.

- Inputs: `--campaign-dir <dir>`, `--issue <n>` or `--issues <a,b,c>`.
- Output, `schema_version` 1: `verdict` (`solo`, `peers`, `unknown`), `reach` (`clone`, `clone+forge`),
  `unreadable`, `unreadable_files`, `peers[]` (`session`, `worktree`, `host`, `host_session`, `role`,
  `manager_session`, `turn`, `heartbeat_at`, `claims`, `campaign_dir`, `heartbeat_age_minutes`, `liveness`
  (`lease` or `pid-verified`), `names_me`, `coordinated`). With `--issue` or `--issues`: `forge_peers[]` (`issue`, `held_by`), `forge_checked`,
  `forge_failed`.
- Exit: `0` with a verdict, `1` when the git common dir or `config.json` cannot be read, `2` on bad input.

## `initiative-design.ts`

The initiative proposal for the queue's ready issues, and the writes after owner sign-off.

- Inputs: `--campaign-dir <dir>`, `--initiative <id>`. To write: `--apply --activate` (with `--topic <t>`,
  `--perpetual`, `--brief <file>`, `--stop-rules <file>`, `--drain <file>`) or `--resume` (with `--brief`,
  `--stop-rules`). `--extend` needs `--initiative` and goes with `--apply --activate` or with nothing.
- Output, `schema_version` 1:
  - proposal: `candidates`, `milestones[]` (`id`, `issues`, `touch_paths`, `depends_on`, `pr`, `status`,
    `topic`, `priority`, `effort`, `unscored`, `budget` with `ok` and `findings`), `excluded[]` (`issue`,
    `reason`), `cycles`;
  - `--apply`: `applied`, `initiative`, `milestones` (ids), or the proposal when nothing could be applied
    because of a cycle or an over-budget milestone;
  - `--resume`: `resumed`, `initiative`, `was`;
  - `--extend`: the proposal, with `milestones[]` holding the new ones only, and `extended[]` (`id`, `added`,
    `issues`, `touch_paths`, `depends_on`, `budget`);
  - `--extend --apply`: `applied`, `initiative`, `milestones` (ids), `extended[]` (`id`, `added`), `created`
    (ids of the new ones), or the proposal when nothing could be applied. With nothing to add, `applied` is
    false and the queue is not written.
- Exit: `0` done, `1` when the proposal has a cycle or an over-budget milestone, a write is refused or
  `--extend` meets a `done`, `paused` or plan-file initiative, `2` on bad input, an unknown initiative with
  `--extend` included.

## `scale.ts`

How many workers to run now.

- Input: `--input '<json>'` or `--input <file>`, `$defs.input` of `schemas/scaling.json`.
- Output, one line, `schema_version` 1: `$defs.decision` of the same schema.
- Exit: `0` with a decision, `2` on a missing or invalid input.

## `lib/state-write-guard.ts`

Checks a new state file before the caller renames it over the live one. It prints no JSON.

- Inputs: `--tmp <path> --entity-key <key>` with `--live <path>` and `--allow-shrink`, or `--check <file>`.
- Exit: `0` accepted, `1` refused (reason on stderr), `2` on bad input.
