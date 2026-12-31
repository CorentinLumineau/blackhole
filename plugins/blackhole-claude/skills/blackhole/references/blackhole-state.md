# Blackhole State

## Protocol SSOT

Campaign protocol state lives **only** under `.blackhole/*`:

- `config.json` — campaign configuration
- `queue.json` — issue phase, status, DAG
- `findings-ledger.json` — V-code findings
- `plans/<issue>.md` — plan artifacts
- `staged/<issue>/` — durable artifact staging area (see § Staging (ADR-021 D1) below)
- `archive/` — rotated ledger snapshots and pre-mutation `queue.json` snapshots

The following are **not** blackhole protocol state:

- `.agents/orchestrator/`, `.agents/worker_*/`, `.agents/explorer_*/` — ephemeral session handoff dirs
- All build-output trees (`.cursor/`, `.claude/`, `skills/`, `.agents/build/`, etc.)

Full harness-wide rule: `blackhole-protocol.md` § Campaign state vs. agent handoff dirs.

Mutations to `.blackhole/queue.json` and
`findings-ledger.json` MUST follow these rules.

Every queue `status` and `phase`, its transition owner and its forge claim label: `work-state-machine.md`.

## Paths

| File | Purpose |
|------|---------|
| `config.json` | Campaign config (see `config-template.md`) |
| `queue.json` | Issue phase, status, DAG (gitignored) |
| `findings-ledger.json` | V-code findings (gitignored) |
| `plans/<issue>.md` | Plan artifacts (gitignored) |
| `staged/<issue>/manifest.json` | Durable artifact staging manifest (gitignored, see § Staging (ADR-021 D1)) |
| `archive/` | Rotated ledger snapshots and pre-mutation `queue.json` snapshots (gitignored) |
| `doc-health.json` | Doc-tree health signal, own tree or a consumer `--repo-root`, including the advisory `lifecycle_debt` count and the resolved doc contract (`doc_contract`, `doc_contract_hash`) (travels on the state branch, see § Doc-Health Signal) |
| `plugin-update.json` | Advisory release-tag signal comparing the running plugin with the newest `v*` tag from `git ls-remote --tags` (gitignored, see § Plugin-Update Signal) |
| `pace-log.jsonl` | Per-spawn-round pace/resource/gh-budget verdicts, planned batch, the accepted wave's size (`effective`) and the worker count with its reason (`scale`, `schemas/scaling.json`; the next wave grows from it), newest 200 lines (gitignored, written by `scripts/pace-log.ts` and, on every `scripts/wave-plan.ts check`, automatically (`--no-pace-log` opts out), diagnostic only) |
| `decisions.jsonl` | What the campaign decided on its own and why: one line `{ts, initiative_id, action, reason, actor, refs, base}` per activation, claim, pause, resume, re-plan (a new design, an extension, or an issue leaving a milestone), demotion, reprioritization, merge, pull request closed unmerged, released milestone, finished milestone or initiative, refused move and ended worker run (`refs.seconds`, from its `dispatch` stamp to the triage that cleared it). Append only and never rotated. Written by the write guard from the difference between two versions of `queue.json` (`scripts/lib/decision-events.ts`), so never write a line by hand; `initiative_id` is `null` outside every initiative (gitignored; travels on the state branch). Read it with `campaign-status.ts activity` |
| `usage-history.jsonl` | Weekly usage readings (`observed_at`, `used_percentage`, `resets_at`, and the optional `account`, the writer's `accountKey`: `BLACKHOLE_ACCOUNT`, else a digest of the config dir; a row from before the key was stamped omits it), one per (`observed_at`, `account`), newest 200 lines (gitignored, appended by `scripts/usage-probe.ts`, read by the status page's Pace row) |
| `wave-receipt.json` | The approved set of the last `scripts/wave-plan.ts check --proposal` that exited 0 (`receipt_id`, `inputs_digest`, `units`, `actions`, `held`, `slots`, `at`), written into every covered campaign dir; per machine, the spawn gate's receipt (V-WAVE-01) |
| `wave-plan.json` | The last wave `scripts/wave-plan.ts plan --write` printed (`planWave`), per machine, diagnostic scratch beside `pace-log.jsonl`; never queue state (gitignored, stays local) |
| `worker-context.json` | Runtime worker cost: median first-turn cache creation per role, spawns per merged PR, fix-round respawns split cache-warm/cold (gitignored, per machine, written once a day by the forge sync and by `scripts/worker-context-report.ts --record`, read by `campaign-status.ts`) |
| `agent-wait.json` | CI wait of each merged pull request, one reading per issue and pull request (`schemas/agent-wait.json`); a cache of the forge's run records, written by `scripts/forge-sync.ts` at most 10 pull requests a turn (gitignored, per machine) |
| `run-context.json` | What this run can do and the route resolved from it, rewritten at every bootstrap and resume (see `run-context.md`) |
| `owner-decisions.json` | `{"decisions": [{date, text, refs?}]}` (rows with `refs` may also carry `nonce` or `releases`, see `state-branch.md`) — the owner's answers and scope/priority instructions, appended only by `scripts/campaign-record.ts decision` (gitignored; travels on the state branch; see `status-page.md` § What the orchestrator records) |
| `pending-decisions.json` | `{"next_id", "decisions": [{id, question, options, recommended, evidence?, blocks, gate?, created_at}]}` — owner questions parked for `/blackhole decide` (by default, `decisions.mode`), written only by `scripts/campaign-record.ts park`/`resolve` through the write guard (entity key `decisions`; gitignored; travels on the state branch; see `decision-parking.md`) |
| `status-artifact.json` | `{url, kind, created_at, template_version, template_sha256, last_probe?}` of the campaign's one published status page; the optional `last_probe` (`{at, ok, url, reason?}`) is the launch gate's reachability probe, written only by `scripts/status-probe.ts record` (**tracked** — commit it, un-ignore it with `!.blackhole/status-artifact.json` under a `.blackhole/*` ignore, so every session and machine redeploys the same link; see `status-page.md`) |
| `decide-baseline.json` | `{at, done, weekly_pct}` — when the last `/blackhole decide` round ran, the issues done then and the weekly usage % then; the next round's report measures against it. Written only by `scripts/campaign-record.ts decide` (gitignored; travels on the state branch; see `decision-parking.md` § Decide round) |
| `.tmp/keep-awake-hold.json` | `{pid, tool, started_at, identity}` of the keep-awake inhibitor a running campaign holds on a local host, written and removed by `scripts/campaign-record.ts keep-awake` (a record at the retired `.tmp/sleep-hold.json` is moved here on first read; gitignored, local only; see `keep-awake.md`) |
| `.tmp/status.html` | Latest rendered status page, rewritten by `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --html` (gitignored, local only) |
| `usage-stale-aborts.jsonl` | One sanitized row (`at`, `age_seconds`, `max_age_seconds`, `reason`, `host`) per explicit usage file that failed closed as stale; rolling 30 days, newest 200 lines (gitignored, local only — never pushed to `blackhole/state`, appended by `scripts/lib/usage-source.ts`) |

Outside `.blackhole/`, the peer campaign registry (ADR-057) lives in the clone's git common dir,
`<git common dir>/blackhole/campaigns/<session>.json`: one heartbeat record per live campaign
session, shared by every worktree of the clone, written only by `scripts/peer-campaigns.ts`. It
is local and never on the state branch; this session's own id is the host session id
(the host-provided session id) where the host sets one, else `.tmp/campaign-session.json`; a
host-scoped session records itself in `.tmp/campaign-last-session.json` (see `multitask-mode.md`
§ Peer campaign registry).

On a machine whose disk does not outlive the session (`state_store: branch`), these files are
also kept on the `blackhole/state` branch: pushed at every turn end and restored on resume
(`state-branch.md`). `archive/`, `hook-events/`, `.tmp/`, `*.tmp` and the per-machine signals
(`run-context.json`, `plugin-update.json`, `pace-log.jsonl`, `usage-history.jsonl`, `usage-stale-aborts.jsonl`, `status-refresh.json`, `worker-context.json`, `wave-plan.json`, `wave-receipt.json`, `agent-wait.json`) stay local.

### Durable vs scratch

- **Durable** (commit when a consumer tracks `.blackhole/`): `config.json`, `status-artifact.json`,
  `plans/`, `staged/`.
- **Scratch** (never commit): `decisions.jsonl`, `archive/`, `hook-events/`, `.tmp/`, `*.tmp`, and the per-machine
  signals listed above. A consumer that commits `.blackhole/` adds `.blackhole/archive/` to its
  `.gitignore`: snapshots copy issue titles verbatim and can be tens of thousands of lines each.

Full schemas: `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/findings-ledger.md`,
`queue-dag.md`.

## Write protocol

**`jq empty <file>` is never sufficient as a write guard on its own — do not reintroduce it as a
simplification.** It exits 0 on a zero-byte file: it detects malformed JSON, not *absent* JSON.
Issue #489 traced a real incident to exactly this gap — a heredoc-authored `jq` program failed to
compile, the shell redirect had already truncated the `.tmp` file to 0 bytes before `jq` ran,
`jq empty` on that 0-byte file exited 0, and the empty file was atomically installed over live
`queue.json`, losing all 98 issue entries. `findings-ledger.json` was untouched only because that
mutation happened not to run in the same incident.

To change only the status or phase of an entry, run `scripts/lifecycle.ts move` (`work-state-machine.md`
§ Transitions): it does the steps below itself.

0. **Tracked-state freshness (every campaign, skip nothing)**: run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/repo-state-guard.ts check` (§ State kind per repo). On a refusal, stop the write:
   pull or rebase the repo as the message says, then restart this protocol from step 1. Every
   script that installs state through `installStateFile` is checked there, before the snapshot;
   the CLI stays for writers that bypass it. The exemptions are `owner-decisions.json` and
   `pending-decisions.json`: their writers stay local-first, and only `decide-round`'s `decide_publish: "direct"` opt-in gates their freshness (by default a stale tracked clone writes both ungated). `forge-sync` parks a landed-PR decision only after the same freshness check as its queue install. Every script writing either file holds `.blackhole/.tmp/decisions.lock` across its read and write; one that cannot get it within 10 s exits non-zero naming the holder.
1. Snapshot the live file to `archive/<file>-<timestamp>.json` before mutating it (queue and
   ledger alike) — recovery must never depend on a scratchpad `.tmp` file surviving by luck.
   `installStateFile` then prunes older snapshots of the same file, keeping the newest 2
   (`BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION`, a positive integer; anything else falls back to 2), so
   `archive/` stays bounded and the pre-mutation snapshot always survives.
2. Write the candidate output to `<file>.tmp`.
3. Validate the `.tmp` file before installing it:
   ```
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/state-write-guard.ts --tmp <file>.tmp --live <file> --entity-key <key> [--allow-shrink]
   ```

   To validate an existing live file in place (bootstrap, `SKILL.md` Phase 0 step 4), use
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/state-write-guard.ts --check <queue.json|findings-ledger.json>`: same
   validator, entity key inferred from the file name, exit 1 on invalid. Without a live file to compare with, a
   `routing_decisions` id held twice is only named on stderr (exit 0). Repair it by giving one of its rows a new id, or, when
   the campaign syncs through a state branch, every one after a `state-branch.ts pull` (a merge would bring the old pair back). This is
   the one change allowed to a written row. Keep `created_at`: an issue's live route is its newest row by that date. Rows without
   a date go by highest id, so renumber one only where it keeps its place among the rows of its issue.

   **Consumer-repo invocation** (issue #796): `scripts/lib/state-write-guard.ts` does not
   resolve from a consumer repo's root — it lives inside the vendored plugin, not the consumer's
   own `scripts/` tree. Resolve the plugin root the same way
   `scripts/consumer-promote-review.sh` already does for `promote-review-artifact.ts`
   (`implementer.md` § Promote Review Artifact): `BLACKHOLE_PLUGIN_ROOT` env var, else
   `vendor/blackhole`, else `node_modules/blackhole`. From a consumer repo:

   ```bash
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/state-write-guard.ts \
     --tmp <consumer-repo-abs-path>.tmp --live <consumer-repo-abs-path> --entity-key <key>
   ```

   A bare `scripts/lib/state-write-guard.ts` path invoked from a consumer repo's root will not
   resolve (`Module not found` — same failure class as issue #798). See
   `queue-dag.md`'s `--entity-key` shape note above for the array-vs-object detail this
   resolution note does not restate (V-DRY-01).

   `<key>` is `issues` for queue.json, `findings` for the ledger. Exit code is the contract: `0`
   validation passed, safe to install; `1` refused (reason on stderr); `2` malformed usage. The
   guard fails closed (exit `1`) on any of:
   - the `.tmp` file is empty (0 bytes) — the case `jq empty` cannot catch
   - malformed JSON — the one case `jq empty` does catch
   - the required top-level entity key (`issues`/`findings`) is absent
   - the entity count is lower than the live file's, unless the caller passes `--allow-shrink`
     for a legitimate reduction (an issue removed, a ledger rotated to `archive/`) — even with
     `--allow-shrink`, a collapse to exactly zero is always refused; a declared shrink is not a
     declared wipe
   - the entity container type differs from the live file's (`array` vs `object`) — a same-count
     `jq '.issues |= map(...)'` rewrite turns the keyed queue object into an array and passes a
     count check; the reason names both types
   - (`issues` only) an object key that is not a positive issue number
   - (`issues` only) a queue entry carries a `status` or `phase` outside the documented values
     (`queue-dag.md` § Per-issue fields, `QUEUE_STATUSES` / `QUEUE_PHASES` in
     `scripts/lib/campaign-status/queue.ts`); the reason names the entry and the valid values.
     A review in progress is `status: in-flight` with `phase: review`; review is a phase, not a status
   - (`issues` only) a queue entry gains or changes a `dispatch` stamp, turns `in-flight`, or changes `phase` while in-flight, and the `wave-receipt.json` beside the live file (`wave-plan.ts check`, V-WAVE-01) does not authorize it: no readable receipt, a `receipt_id` that does not match the receipt's digest and approved set (an edited receipt), or no unit for that issue (the stamp's role and step too); a non-lead group member rides its lead's unit when that unit lists it in `members` and the member's own `group_members` equals that list, sorted, and only for turning in-flight or a phase change, never for a stamp. Judged for integrity and membership, never freshness. A first write (no live file), a merge of two copies of the state (`state-branch.md` § Merge and retry), a pure forge-sync advance (in-flight implement to review, gaining its `pr`, with no other change than the `pr_facts` of that PR, the fields the sync derives from the issue (`RECONCILE_KEYS`) and its bare `needs-chef` note set or cleared), a phase change on an entry that already carries a live stamp, a cleared stamp, an entry leaving in-flight, an unchanged entry and a live status or phase outside the enums are never bound; the refusal names the entry, the transition and `wave-plan.ts check` (V-WAVE-02)
   - (`issues` only) a queue group is incoherent: `group_id`, `group_lead` or `group_members` partially present, `group_lead` outside `group_members`, a duplicate or non-positive member, a `group_members` entry absent from the queue (dangling), or a member carrying another `group_id`, `group_lead` or `group_members` than the lead's (divergent). Judged on the written queue whether or not the entry changed (`queue-dag.md` § Per-issue fields, `group_id`)
   - (`issues` only) the optional root-level `initiatives` section or an entry's `initiative` / `milestone_id` is incoherent: the section is not an object, or an initiative is not an object, lacks a non-empty `topic`, has a `status` outside `proposed`, `active`, `paused`, `done`, a malformed `brief`, `stop_rules`, `resumed_at` or `failed_prs`, a `pause_reason` missing while `paused` or present otherwise, or lacks a non-empty `milestones` array; a milestone is not an object, has a missing or duplicate `id`, a `status` outside `pending`, `in-flight`, `merged`, `closed`, an empty, non-positive-integer or duplicate `issues` list, malformed `touch_paths`, `pr` or `depends_on`, or a `depends_on` that names itself, an unknown milestone or forms a cycle; an entry carries only one of `initiative` and `milestone_id`, names an unknown initiative (or the queue has no `initiatives` section) or milestone, or is not listed by that milestone's `issues`. Judged on the written queue whether or not the entry changed; a milestone may list an issue not yet in the queue (`queue-dag.md` § Root-level fields, `initiatives`)
   - (`findings` only) a ledger row carries a `status` outside `LEDGER_STATUSES` (`findings-ledger.md`)
     that is new or changed against the live row with the same `id`; a legacy value left unchanged
     passes, so the ledger stays writable until `scripts/migrate-ledger-schema.ts` rewrites it
   - (`findings` only) a ledger row with `status` `wrong`, `intentional` or `not-worth` requires a non-empty single-line
     `reason` (`isOutcomeReasonMissing`, shared with V-LEDGER-01); `resolution` or `notes` alone do not satisfy it. Judged
     only when the row is new or its `status` or `reason` changed against the live row with the same `id`
   - (`findings` only) an id of `findings` or `routing_decisions` is held by more rows than in the live file. A
     duplicate the live file already holds passes, so the ledger stays writable
4. Only on a passing validation, atomically install: `mv <file>.tmp <file>`.
5. Bump `refreshed_at` on every mutation.
6. Idempotency: dedup ledger by `(vcode, file, line, issue_ref)` before append.

## Single-writer invariant

The orchestrator is the sole writer of `queue.json` and `findings-ledger.json`. Workers
spawned as part of a parallel batch (e.g. a router wave, `orchestrator-runtime.md` § Background worker
barrier) never write either file directly — each worker computes and returns its result as
JSON, and the orchestrator applies mutations serially, one completed worker at a time, post-barrier
(`orchestrator-runtime.md` § Triage), even though the batch itself ran in parallel. This closes the
lost-update race that a direct-write-per-worker protocol would otherwise create (concurrent
read-before-either-writes on the same counter/array — issue #224). File locking (`flock`) and
optimistic retry/CAS were considered and explicitly deferred in favor of this invariant, because
the documented single-orchestrator-per-campaign topology (`multitask-mode.md` already forbids a
second live orchestrator) closes the race without new locking/CAS machinery.

## Staging (ADR-021 D1)

Thinking-time agents (`planner` Design Track, `investigator`'s `analyze`/`investigate`
sub-modes) cannot commit into `documentation/` — no PR branch exists yet at Phase 2
(`documentation/decisions/ADR-021-durable-artifact-staging.md` D1). They instead write into
`.blackhole/staged/<issue>/`, a durable staging area the orchestrator passes to the agent as an
**absolute repo-root path** at spawn time — the same convention `phase-implement.md` § "Plan
artifact paths (worktree rule)" already uses for the plan file
(`{repo_root}/.blackhole/plans/issue-N.md`), because these agents may run before any worktree
exists. `phase-plan.md`, `phase-handle.md`, and `orchestrator-dispatch.md` each point back to
this section for that absolute-path-passing convention rather than restating it.

Gated by `docs_governance.enabled`, the same switch as `artifact-contract.md`: when it resolves to
`false`, no staging write happens and no manifest entry is appended.

**Scratch-file naming (issue #911)**: every heredoc-authored write under this staging
convention — including the plan file itself (`{repo_root}/.blackhole/plans/issue-N.md`) —
computes its full destination path first, writes the heredoc body to
`<that-full-destination-path>.tmp`, then atomically `mv`s it into place. This makes
cross-issue scratch-file collision impossible by construction, not by agent discipline: two
concurrently running agents each resolve a destination already namespaced by issue
(`.blackhole/staged/883/…` vs `.blackhole/staged/909/…`, or `plans/issue-883.md` vs
`plans/issue-909.md`) — their `.tmp` intermediates can never share a path, unlike a generic,
unnamespaced scratch name (a bare `/tmp/scratch.md` chosen by convention rather than derived
from the destination — the failure this replaces). The `.tmp` suffix is
**extension-suffixed** (`foo.md.tmp`), never **extension-replaced** (`foo.tmp.md`): a replaced
suffix still ends in `.md` and would be picked up by any wholesale `*.md` directory glob — the
same `<file>.tmp` convention § Write protocol above already uses for `queue.json`/
`findings-ledger.json`, reused rather than reinvented (`V-INT-03`). No partial-write hazard:
the one consumer that globs a staged tree wholesale,
`scripts/checks/adr-supersession.check.ts`'s `fs.readdirSync(plansDir).filter(n =>
n.endsWith('.md'))`, never matches a `<name>.md.tmp` file, and both
`carry-staged-artifacts.ts` and the reviewer's Staged Artifact Carry Audit resolve
`staged_path` from `manifest.json` entries directly, never by directory glob — a stray `.tmp`
left by a dead or interrupted agent is inert everywhere.

**Secondary control — content verification before `mv`**: this naming rule closes the
*collision* failure mode (two agents choosing the same destination); it does not close a
*content* failure mode where an agent resolves the wrong destination outright (e.g. a
copy-paste error naming issue #883's directory while holding #909's content — same symptom,
different cause). Before every such `mv` into `.blackhole/`, grep the `.tmp` file for its own
issue number and for the absence of any other issue's number — a stated obligation on the
writing agent (`planner`, `investigator`), not left to individual judgment.

### `.blackhole/staged/<issue>/manifest.json`

```json
{
  "issue": 465,
  "updated_at": "2026-08-06T18:00:00.000Z",
  "entries": [
    {
      "route": "design",
      "sub_mode": null,
      "produced_by": "planner",
      "declared_at": "2026-08-06T17:55:00.000Z",
      "staged_path": ".blackhole/staged/465/ADR-021-durable-artifact-staging.md",
      "target_path": "documentation/decisions/ADR-021-durable-artifact-staging.md",
      "target_kind": "new_file"
    },
    {
      "route": "design",
      "sub_mode": null,
      "produced_by": "planner",
      "declared_at": "2026-08-06T17:55:00.000Z",
      "staged_path": ".blackhole/staged/465/decisions-index-row.md",
      "target_path": "documentation/decisions/INDEX.md",
      "target_kind": "append_row"
    },
    {
      "route": "design",
      "sub_mode": null,
      "produced_by": "planner",
      "declared_at": "2026-08-06T17:55:00.000Z",
      "staged_path": ".blackhole/staged/465/architecture-active-constraint.md",
      "target_path": "ARCHITECTURE.md",
      "target_kind": "append_row"
    },
    {
      "route": "analyze",
      "sub_mode": "analyze",
      "produced_by": "investigator",
      "declared_at": "2026-08-06T17:40:00.000Z",
      "staged_path": ".blackhole/staged/465/analysis-durable-artifact-staging.md",
      "target_path": "documentation/audits/analysis-durable-artifact-staging.md",
      "target_kind": "new_file",
      "summary": "Evidence pass for issue #465's durable artifact staging design"
    },
    {
      "route": "plan",
      "sub_mode": null,
      "produced_by": "planner",
      "declared_at": "2026-08-06T17:58:00.000Z",
      "staged_path": ".blackhole/staged/465/plan-durable-artifact-staging.md",
      "target_path": "documentation/plans/plan-durable-artifact-staging.md",
      "target_kind": "new_file",
      "summary": "Implementation plan for durable artifact staging (ADR-021)"
    },
    {
      "route": "review",
      "sub_mode": null,
      "produced_by": "implementer",
      "declared_at": "2026-08-12T18:00:00.000Z",
      "staged_path": ".blackhole/staged/465/review-durable-artifact-staging.md",
      "target_path": "documentation/reviews/review-durable-artifact-staging.md",
      "target_kind": "new_file"
    }
  ]
}
```

The `design` triple above stages an ADR body, its `documentation/decisions/INDEX.md` row, and
(when the Cross-Cutting Heuristic promotes a finding, `planner-tracks/04-design-track.md` §4.8 Trigger A) an
`ARCHITECTURE.md` `## Active Constraints` bullet — issue #474. The `analyze`/`investigate` entry
stages an investigator-authored note carrying its own `summary` field directly on the `new_file`
entry (issue #832, ADR-031 Phase 2) — the root **documentation/INDEX.md** row is reproduced
automatically at carry time from that field rather than hand-appended from a paired staged
`append_row` fragment (the pre-#832 shape retired issue #490/ADR-021 D2 introduced). `planner.md`
Step 4 Trigger B stages the analogous `ARCHITECTURE.md` entry for the `analyze`/`investigate`
route (not shown above for brevity — same shape as the `design`-route `ARCHITECTURE.md` entry,
with `route: "analyze"`, `sub_mode: "analyze"`, `produced_by: "planner"`). The `plan` entry
(issue #445, ADR-021 D3) stages the durable plan body with its own `summary` field the same way;
the `review` entry is staged by `implementer` at merge-readiness from `findings-ledger.json`, not
by `reviewer` (ADR-021 A2). `plan` and `review` extend the `route` enum; `implementer` extends
`produced_by` — see the field table below.

| Field | Values | Notes |
|---|---|---|
| `issue` | number | Matches the `<issue>` directory name |
| `updated_at` | ISO8601 | Bumped on every append |
| `entries[].route` | `analyze` \| `investigate` \| `design` \| `brainstorm` \| `plan` \| `review` \| `runbook` \| `research` \| `hunt` | Matches `artifact-contract.md`'s route→artifact table; `brainstorm` is reserved for schema completeness — it is **not** populated yet (brainstorm already has its own working `.blackhole/plans/issue-N-brainstorm.md` → docs-only-implementer mechanism, untouched here); `plan` and `review` are ADR-021 D3 durable promotion routes (issue #445); `runbook` is docs_impact/ops touch-path staging (issue #689); `research` is the ADR-033 durable-research-notes route (issue #807), targeting `documentation/investigations/research-{concern-slug}.md`; `hunt` is a hunt report on an issue the wave filed, targeting `documentation/audits/hunt-<kind>-wave-<n>.md` |
| `entries[].sub_mode` | `research` \| `investigate` \| `analyze` \| `null` | Set by `investigator` entries: `research` now targets `documentation/investigations/research-{concern-slug}.md` (ADR-033, issue #807) — it is no longer forbidden; also set to `"analyze"` by `planner`'s Step 4 Trigger B entries (issue #474), since those derive from an investigator analyze note even though `planner` stages them; `null` for `planner`/design/plan/review entries otherwise |
| `entries[].produced_by` | `planner` \| `investigator` \| `implementer` \| `orchestrator` | Which agent staged the artifact; `implementer` is review-artifact-only (generated at merge-readiness per ADR-021 A2, issue #445); `orchestrator` stages hunt reports, through `scripts/stage-document.ts` |
| `entries[].declared_at` | ISO8601 | When the entry was staged |
| `entries[].staged_path` | string | Repo-relative path under `.blackhole/staged/<issue>/` |
| `entries[].target_path` | string | Repo-relative target path. Usually under `documentation/`, per `artifact-contract.md`'s route table. For `target_kind: append_row` this is `documentation/decisions/INDEX.md` (`design` route, `planner-tracks/04-design-track.md` §4.8) or `ARCHITECTURE.md` **at the repo root** — not under `documentation/` — for the Active Constraints append (`design`/`analyze` routes, `planner-tracks/04-design-track.md` §4.8 Trigger A / Step 4 Trigger B, issue #474). `documentation/INDEX.md` is no longer a valid `append_row` target for any route (issue #832, ADR-031 Phase 2) — the root index is regenerated automatically at carry time instead |
| `entries[].target_kind` | `new_file` \| `append_row` | Tells the carry-step whether to copy a whole file or append a row fragment to an existing file (`documentation/decisions/INDEX.md`) or bullet list (`ARCHITECTURE.md` `## Active Constraints`) |
| `entries[].summary` | string, optional | Set on a `new_file` entry in place of the retired paired root-INDEX `append_row` entry (issue #832, ADR-031 Phase 2) — `rewriteInvestigatorFrontmatter` writes it onto the promoted investigator note's own frontmatter; a `plan`-route entry's plan body already carries its own `summary` in lifecycle frontmatter, so this field mirrors that value rather than introducing a second source of truth. `documentation/INDEX.md`'s row for the promoted doc is then reproduced automatically from this frontmatter field at carry time (`doc-index-generate.ts`'s `buildDocIndexRows`) |

Enforced by `scripts/checks/staging-schema.check.ts`.

### Write protocol extension

Same atomic `.tmp` + `mv` read-modify-write as § Write protocol above, applied to
`manifest.json`. `scripts/stage-manifest.ts` is the sole writer: `append` validates the entry,
refuses an existing zero-byte or unparseable manifest, and renames a `.tmp` into place, so no
producer ever redirects into the live file. The carry step exits 1 on such a manifest and the
implementer stops rather than skipping it. Each producer (`planner`, `investigator`) appends only its own entries and never
mutates another producer's row; `waive` adds a `waiver_reason` to the entries of an issue closed without a pull request (`phase-loop.md` step 2.6). The first producer for an issue creates the file as the object
shown above, `{issue, updated_at, entries: [...]}`, never a bare array of entries; every entry
carries `declared_at`. A manifest of any other shape is refused by every reader
(`scripts/lib/carry-staged-artifacts.ts` `loadManifest`) with an error naming this shape.
This is **not** covered by § Single-writer invariant above — that invariant is scoped to
`queue.json`/`findings-ledger.json` only. Concurrency safety here instead comes from `planner` and `investigator` never running for the same issue in the same phase
(design-track `planner` runs in Phase 2; `analyze`/`investigate` `investigator` runs in Phase 1 or
at escalation — never overlapping for one issue), so there is no lost-update race to close.

### Consumers of this section's manifest schema

- The **carry-step** that copies staged artifacts into their `documentation/` targets and commits
  them inside the PR is implemented at `implementer.md` § Carry Staged Artifacts (D2) — this
  section only documents the manifest shape that step consumes.
- The **reviewer audit** that diffs the staged manifest against the PR to detect a declared but
  never-carried artifact is implemented at `reviewer.md` § Staged Artifact Carry Audit
  (`V-AUTO-02`, BLOCK) — this section only documents the manifest shape that audit consumes.
- **Post-merge sweep**: `scripts/staged-promotion-sweep.ts` re-checks every staged entry against the merged trunk (read-only). The carry allowlist is `documentation/**` and root `ARCHITECTURE.md`; a plan with `package_root` adds that package's own two families via `--package-root`.
- **Resolved gap (issue #474 follow-up, closed by #557)**: `implementer.md` § Carry Staged
  Artifacts' `append_row` idempotency guard originally keyed off "the row's `path` column
  value" — a table-row assumption that did not generalize to the `ARCHITECTURE.md`
  `## Active Constraints` bullet target added above, which has no table or `path` column.
  `implementer.md` now dedups that target by the `(ADR-{NNN})` / `(analyze: issue #N)` citation
  suffix the near-duplicate checks in `planner-tracks/04-design-track.md` §4.8 Trigger A and `planner.md` Step 4 Trigger B already
  uses — reused, not reinvented.
- **Mechanized (issue #715, R-10)**: the carry-step's shape guard, `target_kind` dispatch,
  9-row frontmatter rewrite, and both `append_row` dedup discriminators above are implemented at
  `scripts/carry-staged-artifacts.ts` / `scripts/lib/carry-staged-artifacts.ts` — `implementer.md`
  § Carry Staged Artifacts now states only the search-before-write judgment and the invocation
  line, not the mechanical logic itself.
- **Two-root resolution (issue #760)**: the carry-step resolves each entry's `staged_path`
  against `--staging-root` (default `--repo-root` when omitted) and `target_path` always against
  `--repo-root` — this manifest's own fields are unchanged (both remain repo-relative strings);
  only the CLI's read-time root differs from its write-time root, since `staged_path` lives in
  the main clone and `target_path` must land in the PR worktree.

## Ledger obligations

- Append before orchestrator ends turn
- `deferred` without `deferred_to_issue` is invalid
- Increment `next_id` when adding `F-NNNNN` ids (`state-write-guard.ts --live` refuses a reused id or a new id not below `next_id`)

## Queue obligations

- `in-flight` set when worker spawned; clear on merge or blocker
- At most one `migration_slot: true` in `in-flight`
- Promote `blocked → ready` only when dependencies satisfied and user gates pass

## Sync

**Native auto-sync** — reconcile with forge automatically (see
`forge-sync.md`). Never ask the user to run sync. Runs at: Phase 0 bootstrap,
start of every orchestrator turn, Phase 5 loop, before parallel batch scheduling.
Fix drift before spawning workers.

## State kind per repo

Every campaign has this, a single-repo one as the one-repo case and a multi-repo one once per repo.
A repo's `.blackhole/` is one of two kinds. `tracked`: committed on the repo's target branch. `local`: gitignored. A declared `state_kind` on a repo entry wins;
otherwise `detectStateKind` calls it `tracked` when `git ls-files -- .blackhole` is non-empty and
`local` when it is empty.

Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/repo-state-guard.ts check` before a state write. With no flags it checks the
current directory and reads `repo` and `target_branch` from `.blackhole/config.json`; `--repo`,
`--path`, `--target-branch`, `--kind tracked|local` and `--remote <name>` override. For a `tracked`
repo it fetches only that branch and refuses (exit 1) when `origin/<branch>` has commits touching
`.blackhole/` that HEAD lacks, with `Refusing to write tracked .blackhole state in <repo>: it is <n>
commit(s) behind origin/<branch>. Run bun run "<plugin root>/scripts/repo-state-guard.ts" fast-forward
--target-branch <branch> --remote origin in <path>, then retry.` (a diverged branch is told
`git pull --rebase origin <branch>`, since there is nothing to fast-forward). A
fetch failure also refuses, since an unverified state is not a fresh one, and so does every guarded write while
`config.json` does not parse, since the branch to compare with is then unknown. Uncommitted edits and
origin commits on other paths never count as behind. A `local` repo is never fetched and never
refused. `doctor` reports the same result as a `state-kind` row at every start: a checkout that is
behind is a BLOCK, so it does not launch, and a failed fetch is a WARN. This is not
the `state_store: local | branch` axis (ADR-049), which says whether the disk outlives the session.

A main clone is refreshed with `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/repo-state-guard.ts fast-forward`, never a bare
`git merge --ff-only`, which refuses once upstream changes a state file the clone has modified. The
command moves HEAD to `origin/<target_branch>` and keeps every uncommitted `.blackhole/` file the
incoming commits also change. `queue.json`, `findings-ledger.json` and `decisions.jsonl` are merged
entry by entry (`Merged local and incoming state`). The incoming copy is normally this clone's own
checkpoint, taken after the old HEAD, so for the queue and the ledger the local entry wins whole and
only ids that neither the local copy nor the old HEAD holds are added; a 3-way merge against the old
HEAD runs only when the incoming `refreshed_at` is later than the local one. In both cases an issue
either copy finished stays finished. Where the combined queue would break a group or an initiative
reference, those fields are taken whole from one copy, or dropped when neither fits (`settleCoupled`);
each such choice is printed. `owner-decisions.json` and `pending-decisions.json` are merged as a pair,
under the decisions lock, by the rules of `state-branch.md` § Merge and retry with the old HEAD as the
base: every ruling of both sides is kept, a question answered on either side leaves the parked list,
a `PD-` id minted here for another question is renumbered in both files, and each renumbering is printed. A decision file
with no local change keeps the incoming copy, apart from a parked question answered here. Any other file, or one
whose merger refuses it, keeps the local copy (`Kept local state`). The pre-run local copies stay
under `.blackhole/.tmp/ff-backup-*`, printed before any file moves; a run that finds the `PENDING`
marker of a killed one refuses and names its directory. It exits 1 with nothing changed on a diverged
branch, a state file whose staged and unstaged versions differ, or a conflicting dirty file outside
`.blackhole/`.

## Doc-Health Signal

`scripts/forge-sync.ts` refreshes `.blackhole/doc-health.json` when it is missing, incomplete or a
day old (`scripts/lib/daily-signals.ts`), so no turn step runs it (`doc-governance.md` § Doc-Tree
Health Signal). It does so when the repo has a `documentation/` directory and is either the plugin's
own tree or a consumer with `docs_governance.enabled` resolving `true`; otherwise it is inert. A failed refresh is one
line on stderr, never a failed sync. A file older than 2 days or without `lifecycle_debt` is stale: the
status view prints its age, and a step that reads it refreshes it first.

By hand, and for every other `campaign.repos[]` root:
`bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doc-health-signal.ts --repo-root <abs consumer root>`;
it reads the consumer tree and writes only that repo's `.blackhole/doc-health.json`. The consumer pass is advisory and
read-only; the blocking `V-DOCHEALTH-01/02/04` stay Scope-1, and `reviewer.md` §
Doc-Governance Judgment Audit still judges a consumer tree at review time.

The signal also publishes the resolved doc contract (`doc-governance.md` § Doc Contract):
`doc_contract: {source, path, schema_version, fellBackBecause}` and `doc_contract_hash`, a sha256 of
the contract content alone (`hashDocContract`), so the same content from another source hashes
equal. The previous `doc-health.json` is the last-seen store: when its `doc_contract_hash` is
present and differs, `detail` gains one `V-DOCHEALTH-03: doc contract changed (<old> -> <new>,
source <source>)` entry for that run only. A non-null `fellBackBecause` adds a
`doc contract fell back` entry on every run until its cause is gone. A first run, or an unreadable previous file, is silent.

`doc_debt: "yes"` is visibility only: no ledger append, no phase gate. `V-DOCHEALTH-03` stays
advisory. `lifecycle_debt` is likewise advisory visibility, except that post-merge `phase-loop.md` § Ledger cleanup on merge records one deferred ledger row per repo root when it is `> 0`. Full rationale for this turn-start mechanism over a literal `SessionStart` hook:
`doc-governance.md` § Doc-Tree Health Signal, "Always-On Channel" (`V-DOC-05` — not restated
here).

## Plugin-Update Signal

Same cadence as § Sync above — start of every orchestrator turn (ADR-063 M10).

Refresh `.blackhole/plugin-update.json` via `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/plugin-update-signal.ts`
(`--campaign-dir` defaults to `.blackhole`; `--plugin-root` defaults to the installed plugin
checkout; `--remote <url>` overrides the tag source). The script compares the running plugin
version with the newest `v*` tag from `git ls-remote --tags`. The remote is, in order:
`--remote`, the `BLACKHOLE_PLUGIN_REPO_URL` env var, the plugin root's `origin` when the root
is a git toplevel with that remote, else the project's own repository URL (a
marketplace-installed plugin cache has no `origin`). The lookup runs with
`GIT_TERMINAL_PROMPT=0`, a 5 s timeout and fails open: offline or ls-remote failure writes
`behind: false`, prints no advisory line, and the CLI prints `plugin_update=unavailable`
instead of `plugin_update=current`; a running version that cannot be read prints
`plugin_update=unknown`. `bootstrap` also refreshes the file when
`run-context.ts` writes `run-context.json` (not with `--no-write`).

The advisory line is one sentence: `update available: X -> Y; <update step> at the next wave
boundary`, the step following the install layout (`/plugin update` then `/reload-plugins`, `git pull`
in a clone, the README Cursor copy commands, or `npx skills add`). Never applied mid-wave. The file also carries `host_install` (`running`, `newest`, `newest_source`, `behind`, `installed_versions`, `cached_versions`, `warning`): sanitized host plugin-directory install drift, readable inside a sandbox that cannot see the home directory and holding no host paths. It is informational only; the top-level `behind` and `detail` stay release-tag only. Visibility only: no ledger
append, no phase gate. `campaign-status.ts` surfaces `detail` on the launch summary (`warnings`
and `--json`) and on the status page Plugin row when the file is present.

## Worktree & Branch obligations

- Run `git worktree prune` and `git fetch --prune` before creating a new worktree or branch.
- Before removing a worktree — post-merge cleanup included, not only the mergeable-release
  boundary — check `git -C <worktree> log @{u}..HEAD` is empty, then issue the removal itself as a
  standalone command with a literal absolute path (no variable, no chained call, no trailing
  redirect). Full guard, rationale, and procedure: `blackhole-protocol.md` § Branch & Worktree
  Hygiene (Removal safety refusal); `recovery-protocol.md` §4/§6(c).
- Verify worktree directories are clean and removed from disk after worker tasks finish. Do not leave orphaned worktree directories in the scratchpad.

Note: `config.json`'s `docs_governance` block is a kill switch for companion-file,
docs-impact-routing, and write-governance state mutations. Any future feature that
reads or mutates state under this block's scope must check `docs_governance.enabled`
(and the relevant sub-flag) before acting. The absent-block default is defined once, in
`config-template.md`'s `docs_governance.enabled` row and contract note — this file does
not restate it (V-DRY-01, issue #477).

## State Protection Posture

Under ADR-065 and ADR-081, no blocking PreToolUse hook guards `.blackhole/` writes. Because workers
legitimately write plans, designs, and staged artifacts inside `.blackhole/`, OS-level sandbox
protection (`sandbox.filesystem.denyWrite` plus matching `permissions.deny` `Edit` rules
in user or managed settings) targets only the single-writer state surface (`queue.json`,
`findings-ledger.json`, `config.json`, `owner-decisions.json`, `pending-decisions.json`,
`decide-baseline.json`, and `archive/`).

`scripts/doctor.ts` (`D-SANDBOX-01`, `WARN` only, evaluated via `scripts/lib/state-protection.ts`)
reports the resolved posture across the anchored campaign and live ADR-057 clone peers:

- `kernel-protected` — `sandbox.enabled` is `true`, `allowUnsandboxedCommands` is `false`, and
  both `denyWrite` and `permissions.deny` cover every concrete single-writer path. A deny rule counts
  only in a form that Claude Code applies to the path: `Edit(//<absolute path>)` or `Edit(~/<path>)`.
  With one slash the path is relative to the settings file, and a `Write(<path>)` rule is never matched.
- `detect-only` — sandbox is off, misconfigured, or missing any state path; ADR-065's
  validated-install detection and snapshot recovery remain active.
- `unavailable` — host or harness provides no Claude Code built-in OS sandbox; `detect-only`
  posture holds.
<!-- GENERATED by scripts/build.ts from src/references/blackhole-state.md — do not hand-edit -->
