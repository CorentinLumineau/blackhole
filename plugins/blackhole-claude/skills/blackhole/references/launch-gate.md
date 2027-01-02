# Launch Gate — Executive Summary Before the First Spawn

The launch gate shows the owner, on one screen, what a `run` or `catchup` will do, what it will cost and where
to watch it, then asks one question per section. `catchup` mode uses the same gate with its own Pacing row (§ Catchup form). It replaces the raw config print the routine
resume confirmation gate used to show. The trigger conditions and the full 6-step form stay in
`coordinator.md` § Bootstrap preflight; this file owns the gate's body. On Pattern C the main chat
runs it (`claude-code-native.md` § Bootstrap gate ownership).

## When it runs

`run` and `catchup` modes only; every other mode loads config with no gate (`coordinator.md` § Bootstrap
preflight lists them).

| Bootstrap | What the gate does |
|-----------|--------------------|
| Routine resume (the 6-step form is skipped) | The full gate below: summary, probe, one Accept / Adjust per section |
| First bootstrap, post-campaign restart, explicit reconfigure, missing `merge_mode` | The form asks every section, so after its step 6 print the summary once and ask nothing more |

Bootstrap order, every `run` start:

1. The target check (§ Target check). It writes nothing and needs neither the run context nor
   the state branch; a Stop answer ends the bootstrap here, before any write.
2. Resolve the run context (`run-context.md`); on `state_store: branch`, pull the state branch. A
   `warn:` line saying the running plugin is older than an installed version, or that an installed
   mercure is newer than the reviewed one, is part of its output: restate it verbatim, never drop it.
   For the mercure line, then run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/mercure-drift-issue.ts --campaign-dir .blackhole`,
   which files at most one upstream issue per mercure minor on the plugin repo and always exits 0.
3. Peer detection (ADR-057, `multitask-mode.md` § Peer campaign registry): run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/peer-campaigns.ts heartbeat --turn 0` (add `--host-session <id>` on a host
   with a cross-session transport), so a peer bootstrapping at the same moment sees this one.
   The heartbeat stays the required bootstrap step: the state writers (`record-route`, `record-review`,
   and `campaign-record` `scope`, `decision`, `park`, `resolve`) also register a host-scoped session after
   a write, as a safety net only. Such an implicit record is never released and stays live for the
   40-minute lease, or longer on the same host while its recorded host process is verified alive
   (`liveness: "pid-verified"`).
   The summary's Peers row then reads `detect` itself. On a non-zero exit, restate its stderr
   line and stop the bootstrap before any spawn: a peer could not see this session, or would see
   incomplete claims. Exit 1 is an unresolvable git common dir, a worktree path or host a peer
   could not read, a record that could not be written (one line naming the errno code and the registry directory),
   or a `queue.json` or `config.json` that could not be read (one line naming it; the record is still written); exit 2 is a usage error.
4. The 6-step form when a `coordinator.md` trigger condition holds.
5. Migrate the config (§ Config migration), when `.blackhole/config.json` exists.
6. The summary and the status-page probe (§ Probe procedure). A headless `run --unattended` has its
   flags checked here and prints the effective config (§ Headless run).
7. The questions (§ Questions), unless print-only (§ Print-only mode).
8. The rest is `coordinator.md`'s, in its order: publish or refresh the status page, then
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts` before the spawn (a non-zero exit stops it), then spawn or resume the
   orchestrator.

## Config migration

A `run` or `catchup` start whose `.blackhole/config.json` exists runs, after the form (when it runs) and before the summary:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/config-migrate.ts --campaign-dir .blackhole
```

The form writes a first bootstrap's `config.json`, so by now it exists. The script reads
`src/references/retired-config-keys.json` (`config-template.md` § Retired config keys) and:

- removes each retired key, so the config carries nothing the run ignores;
- moves a retired owner value to its registered successor key (`successors`), never overwriting a value
  the successor already holds;
- records any other non-default owner value in its report line (`removed <key> (was <json>)`) before
  removing it, so an owner choice is never dropped silently; a value equal to the key's fixed default
  (`defaults`) is removed without one;
- adds each registered new setting (`added`) that is absent, never overwriting an owner value.

It never reads, writes or defaults `merge_mode`, `repo`, `target_branch` or `forge`: an unset
`merge_mode` is still the form's question, or the print-only refusal. A migration that changes the
file first snapshots the original to `.blackhole/archive/config-<UTC yyyymmdd-hhmmss>.json`, then writes
the result atomically with a read-back check; a second run changes nothing.

Restate every `config migrated: …` line verbatim at the top of the launch summary, one per change; the
single line `config: up to date` needs no restatement. Exit `1` (unreadable or invalid `config.json`;
nothing was written): restate its stderr line and stop the bootstrap before any spawn. `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts` `D-CONFIG-03` stays as the backstop for a retired key that is still present.

## Target check

A start with no scope argument resolves the campaign from the working directory, which may not be
the repository the owner meant. Before any write, run:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts target [--stated <repo>] [--json]
```

It runs first, ahead of the run context and the state-branch pull (both write under `.blackhole/`). It prints `Target: <owner/repo> · <absolute campaign dir>`: `config.json`'s `repo`, else the
origin remote of the campaign's repository (the whole path after its host, so a GitLab nested group
stays whole; an origin with no host, a local path or `file://`, gives `no repo`), so it works
before a first bootstrap and before the state branch is pulled. Restate that line
first. Pass `--stated` when the host gives the session a title, or the owner's request states
another intent, that names a repository: the bare name, `owner/repo` or its URL as written there.
Naming that repository is a judgment, so pass nothing when the title names none.

- Exit `0`: no stated target, or it names the resolved repository. Continue.
- Exit `3`: it names another one. Ask the one question its `--json` `card` carries, **Continue
  here** or **Stop**, before anything else runs. Continue here goes on and,
  once the run context is resolved, records the answer as a decision; Stop ends the bootstrap with
  nothing written.
- Exit `2`: usage error.
- Exit `1`: `config.json` exists but is not valid JSON. Restate its one stderr line and stop the
  bootstrap; the owner fixes the file.

The summary heading repeats the target, `## Launch summary — <owner/repo> · <campaign dir>`, and
`--summary --json` carries it as `target`.

## The summary

Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --summary` and print its output; never hand-format the table. Its flags,
rows and `--json` shape are documented once, in `coordinator-dashboard.md` § Command (Launch summary). The
gate adds two steps of its own:

- Before the summary, refresh the Budget row's usage source on hosts that have one. On a Claude
  cloud or Remote session, pipe the newest `rate_limit_event` from `list_events` to
  `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage-probe.ts --from-events -` (`run-context.md`, Claude usage sources). On
  Cursor there is no source, so the row reads `not probed: cursor: no readable usage source,
  usage-aware pacing not applied` and, with `usage_budget` on, its consequence is `Usage not
  probed: workers are sized from parallel_max (<n>).`
- The summary shows every top-level `config.json` block, or names it. Pacing, Autonomy, Resource policy and
  Wave scheduling are display-only rows, and **Other config** lists by name, never by value, every key no
  row shows, so no config reaches a run unseen. Which row claims which key is `LAUNCH_ROW_CLAIMS`
  (`scripts/lib/campaign-status/launch-config-rows.ts`).
- The Roadmap row needs the order the run will follow, so print the summary only after the bootstrap
  re-score (`forge-sync.md` § Score on ingest and re-score). It names the top 5 issues in
  `scripts/lib/pareto-order.ts` order (merge actions and open PRs that still need work first, held entries named with their reason) and how many scores the re-score wrote this run (scored since the
  sync's `refreshed_at`). It is display-only: no question, and an unscored issue reads `unscored`.
- The summary carries the same plugin-version warning as a `> ` line under its heading, in every
  mode including print-only; it never becomes a question.
- The summary also carries one `Release contract:` `> ` line (`releaseContractLine`): `declared` with the version-bump model, PR trailer names, hold-path count and release doc, `undeclared` with the release evidence found in the repo (path names only, never assumed), or `invalid` with the `release.*` key-path error. It states the defaults that apply when nothing is declared (no PR trailer, no version bump by the plugin, no changelog edit). Display-only; to change a declared or invalid contract, edit `release` in `config.json`. While `release` is undeclared and the recent history was readable, the `Release contract` row below follows as a question.
- Restate the bootstrap backlog-hygiene report line (`Backlog hygiene: released N, closed N, relabelled N, …`, `forge-sync.md` § Backlog hygiene) under the summary, like the plugin-version `> ` line (display-only, no question).
- Also run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts config-summary` once: the coordinator's docs-governance drift guard
  copies its `Docs governance` lines verbatim into the spawn text.

## Catchup form

`/blackhole catchup` (`phase-catchup.md`) runs this gate with the full config, and the pacing preset
(`catchup` block, `config-template.md`) pre-fills what the run gate leaves to `usage_budget`:

- Run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --summary --mode catchup [--usage-file <path>] [--parallel-max <n>] --json` instead of the plain
  summary. The rows are the run's 14, with the run's Pacing row swapped for the catchup's **Pacing**: the usage reading against the weekly line (`line 57.32% (107 h / 168 h × 90%) · gap 10.32 pts`: hours elapsed of the week times the weekly target) and, when the reading has a five_hour window, the 5-hour line (`5h 30% · line 40% (150 / 300 min × 80%) · gap 10 pts`, else `5h: none on this plan`), the reserve, the 5h caps, the lane and `override: none` or the flags in force. The Budget row judges by `workersAtFloor` (autoscaled from the smaller gap under the pace lines by default, with resource and gh-budget gates remaining the cuts; or capped by `--parallel-max`), failing closed to `0 workers (fail-closed)` when usage is unreadable.
- Every value stays adjustable for this invocation only, as in a run: re-print the summary with
  `--weekly-target <pct>`, `--five-hour-target <pct>`, `--floor <pct>`, `--no-spawn-at <pct>`, `--stop-workers-at <pct>`, `--lane <name>` or `--parallel-max <n>`. Nothing
  writes `config.json`; the flags are pinned in the spawn text of this invocation and its wakes only, and the next invocation starts from the defaults again. (`run` mode is unchanged.)
- Unreadable usage, or a reading with no weekly window, reads as fail-closed on the Pacing row: the
  catchup skips rather than spends.
- A catchup is single-account until lane claims land: `lane unset` is shown, not enforced.

## Probe procedure

The Status page row says whether the stored page opens from this account. A stored URL that no
longer opens must surface before the first spawn, not on the first failed refresh.

1. Skip the probe when `status_page.enabled` is `false`, when the host publishes no artifact, or
   when `.blackhole/status-artifact.json` is absent (the row then reads `never published`).
2. When the summary's Status page row carries `probe_needed.url`, probe that URL: an
   `ArtifactData` `list` of `datasets` on it.
3. Record the result into `status-artifact.json`'s `last_probe` (`{at, ok, url, reason?}`) with
   the recorder (`scripts/status-probe.ts`):

   ```bash
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/status-probe.ts record --ok
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/status-probe.ts record --fail --reason "<why>"
   ```

   `--url` defaults to the stored `url`. It writes atomically, keeps every other key, and leaves
   an unchanged, still-fresh probe alone (`PROBE_FRESH_MINUTES`). Exit `2` (usage error, or a
   missing, malformed or url-less file) leaves the file untouched.
4. Re-run the summary so the Status page row shows the probed state.

A failed probe offers, before the first spawn: reuse another artifact (pick one from `Artifact`
`action: "list"`) or publish a new page. A page whose `template_version` is behind the template
also offers "Refresh template". Never delete the stored page to reset it (`status-page.md`).

## Questions

One Accept / Adjust question per adjustable row (Budget with no usage limit asks Set usage caps / Run with no limit instead), at most 4 per card. Scope, Merge, Budget and
Kaizen and staging (and Pacing in a catchup) are always adjustable, and so is Status page unless the host publishes no
page: with the contract declared a full gate is 2 cards, or 1 card when the Status page row reads `none on this host`. The `Release contract` question is added only while `release` is undeclared and the recent git history was readable, which makes 5 questions (2 cards) with no status page and 6 (2 cards) with one. Rows: 14, or 15 with the Release contract row after Kaizen and staging.
Print the summary (the CLI output, unedited) as chat text in the body of the answer immediately before the cards, then
send the cards the `--json` output returns; every option carries its own description. Each question stands alone (it names
the row and its consequence), and each question's first option carries the compact `preview` the CLI returns (that row's
label and current value), never the whole table, warnings or target. Do not strip or widen it. Accept keeps the
row as shown. Adjust opens only that row's form steps, never the whole form:

| Row | Adjust opens |
|-----|--------------|
| Scope | Step 1 (scope and the targeted-issues preview) |
| Order | Display only: bugs first, then Pareto order; stacking is always on |
| Merge | Step 2, then step 3 when the answer is gated batch |
| Pacing (catchup) | The weekly or 5-hour target, the floor, the 5h caps or the lane, for this invocation only; `config.json` is untouched |
| Pacing (run) | Display only: `usage_budget` absent, disabled or on, its thresholds, the pace gate's max age and where the reading came from |
| Budget | Step 4 (`parallel_max`, then the usage caps: `enabled`, the 5-hour stop line, the weekly target; in `catchup` mode, set a per-invocation `--parallel-max <n>` cap or adjust 5h caps and pace targets); a stale or missing reading is refreshed with `usage-probe.ts`, then the summary re-runs |
| Status page | Reuse the stored page, reuse another, publish new, or refresh template |
| Kaizen and staging | Step 5 |
| Release contract | Asked only while `release` is undeclared: Confirm writes the proposed block (current `version_bump`, the PR trailers found in the last 50 first-parent commits), Edit opens a form for the block and writes it, Keep undeclared writes nothing and asks again next launch. Both writes go through `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts release-contract --answer <confirm\|edit\|keep> [--release-json <json>]`, which validates the block and keeps every other key |
| Autonomy, Resource policy, Wave scheduling | Display only: edit the block in `config.json` to change it |
| Other config | Display only: the key names no row shows; never a value |
| Peers | Display only (the configured role, or `solo (no live peer in this clone)`; the summary also runs the forge leg (`detect --issues <a,b,c>`, `reach: "clone+forge"`) for the issues in flight and the Roadmap row's first ready ones, at most 10, skipped with `--no-gh`: `solo (no live peer in this clone; forge clear for #a, #b)`, `no live peer in this clone; another lane holds #N (<holder>) on the forge`, or `unknown (forge unreadable for #N; no live peer in this clone)` on a forge failure, never `solo`; without the forge leg `detect` carries `reach: "clone"` and the row claims no more than the clone), unless a live peer is not yet coordinated with this session, or `unknown (N unreadable: <files>)` / `unknown (N unchecked sessions: <ids>)` (the process list could not be read): then the peer question below. When `usage-history.jsonl` holds readings from two or more weekly windows observed within the 40-minute peer lease and no lane is set (`catchup.lane` or `--lane`), the value ends with `; N accounts read usage with no lane set: set catchup.lane per account`; the note never changes the verdict, options or unattended start |
| Decisions | Display only: `decisions.mode` (park by default, or ask), the decisions waiting for `/blackhole decide`, and a retired `sleep_mode` block, named and ignored. Nothing on this row makes the gate print-only |

With `merge_mode` unset the Merge card has no Accept option (R-002): the owner must pick one.

The Peers question has no Accept option either: a live peer campaign in this clone is never
ignored, and this session never starts as `solo` beside it.

- **Stop**: run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/peer-campaigns.ts release`, then end the bootstrap.
- **Join as peer**: offered only when an uncoordinated live peer gives a manager to join (a host
  listed in `claude-code-native.md` § Cross-session budget transport records `host_session`). The
  option names it: a live `manager` record, else the manager a live peer follows, else a solo
  peer's `host_session`; coordinated peers are never a join target. Never offered while a live
  peer names this session as its manager (`names_me`): joining would leave that peer's slot
  requests unanswered. Write
  `usage_budget.coordination.role: peer` and `manager_session: <that id>` as step 6 does, then
  continue.
- **Take over after drain**: release, spawn nothing, and re-run the gate on the next resume. It
  starts once `detect` finds no live peer (the record is released, or its 40-minute lease lapsed
  and no verified same-host process still runs it).

Unreadable records fail closed: a registry entry whose mtime is within one lease of now and that
is not a regular file, cannot be parsed, is another version, or is dated beyond one lease ahead
reads `unknown (N unreadable: <file names>)` and is asked about like a live peer, with Stop and
Take over only. The owner can remove a named file from `<git common dir>/blackhole/campaigns/`.

Release on every refusal too. A waiting session that kept its record would block the other side's
next bootstrap.
After the adjusted steps, write the answers as step 6 does (atomic write, one decision record per
answer), re-print the summary, and continue the bootstrap order.
With no usage limit (`usage_budget` invalid, no reading, or no current usage window; stop lines stay active even when `enabled` is `false`, and a catchup
is excluded because it fails closed) the Budget question begins `No usage limit:` and offers `Set usage
caps` then `Run with no limit`, not Accept; `Set usage caps` opens the Budget Adjust form, and its
answers become the `usage_budget` block `campaign-status.ts usage-caps` prints.

## Print-only mode

Print-only mode applies when this invocation is `--unattended`
(`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --summary --unattended …`), or the run context has no
question channel (its route reports questions `none`, e.g. a headless run). `--unattended` is
per invocation and never stored: a forgotten flag cannot silently skip the next interactive gate,
and no config makes the gate print-only. Default parking (`decisions.mode`,
`decision-parking.md`) never does either: on an interactive start the gate is owner-initiated, so
its questions are asked directly (ADR-059 D5). This is how a scheduled catchup runs:
`--unattended`, summary printed, every row accepted, then the `--floor` gate decides. `run --unattended`
is the headless form of a `run` (§ Headless run).
The gate then prints
the summary, asks nothing and never waits. It does not park its rows either: the
`coordinator.md` 6-step form does not run, and nothing is parked through `askOrPark()`
(`decision-parking.md` § The choke point), so the gate leaves no pending decision behind, with one
exception, the peer question:

- every row counts as accepted;
- the target check exits `3` or `1`: refuse to start, with its two lines, and write nothing; never run a
  campaign on a repository the stated target does not name;
- `merge_mode` unset: refuse to start, with one line, `merge_mode is unset; print-only mode cannot
  ask for it (R-002)` — never pick a merge mode for the owner. For `run --unattended` this is coded:
  `campaign-status.ts` exits `4` with that line on stderr (§ Headless run);
- a live peer that is not yet coordinated, unreadable peer records or unchecked sessions (the Peers row
  offers a question): refuse to start and release this session's record. When the invocation is `--unattended`, first
  park the peer question for the decide round. The question text and the option set are always the same,
  so a re-park on the next scheduled start merges into the pending decision instead of failing (`park`
  refuses the same question with a different option set). Join is always listed; the evidence
  says whether it applies, and the row's details (worktree, turn, heartbeat age, unreadable files)
  go in `--evidence` only:
  `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts park --gate peers --question "Another campaign may be running
  in this clone: stop, join it, or take over after it drains?" --options "Stop|Join as peer: only
  when the evidence names a manager to join|Take over after drain" --recommended "Take over after
  drain" --evidence "<the Peers row value>; join: <id, or none>"` (`none` whenever the row offers no
  Join). A Join answer when the evidence
  says `join: none` is treated as Take over. With no question channel and no `--unattended` flag, refusing
  is enough;
- a failed probe or an unreachable page: say so in one line and continue without the page; the
  next interactive start offers the reuse / publish choice.

## Headless run

`/blackhole run --unattended` runs a campaign with no owner present: the whole launch configuration is
in `config.json`, no question is asked, and the run starts without waiting. It is the print-only mode
above applied to `run`, not a new mode or track. Only the `run --unattended` summary takes the flags
below; a catchup keeps its own (§ Catchup form), and a run flag without `--unattended` is a usage error
(exit `2`), so an interactive gate never silently ignores one.

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --summary --unattended [--merge-mode <immediate|gated-batch|leave-open>] \
  [--scope-milestone <name>] [--scope-labels <a,b>] [--parallel-max <n>] [--stop-workers-at <6-100>] \
  [--usage-budget <on|off>] [--kaizen <on|off>] [--staging <on|off>] [--json]
```

| Flag | Must match |
|------|------------|
| `--merge-mode` | `merge_mode` |
| `--scope-milestone`, `--scope-labels` | `scope_milestone`, `scope_labels` (in any order) |
| `--parallel-max` | the most workers the run may reach: `parallel_max`, or `scaling.cap` (above it only with the usage budget on), or a lower incident cap |
| `--stop-workers-at` | `usage_budget.five_hour.stop_workers_at`, while the `five_hour` window is in use (stop lines stay on with `enabled: false`) |
| `--usage-budget` | `usage_budget.enabled` |
| `--kaizen` | `kaizen.enabled` |
| `--staging` | `docs_governance.enabled` |

Every part of the run reads these settings from `config.json`, so a flag never changes one: it states what
the caller expects. A flag that differs from the key, or from the default of an unset one, refuses the
start with exit `4`, nothing on stdout and one stderr line per flag that names the flag and the key. To
change a setting, edit `config.json`; the launch never writes it. An invalid value, a repeated flag or an
argument `--summary` does not know (`--merge-mode=immediate`, a typo) is a usage error (exit `2`).

Required in `config.json`: a valid `merge_mode` and a `decisions.mode` other than `ask`
(owner questions park for `/blackhole decide`). A missing one, or a missing file, refuses the start the same way, with one
stderr line naming the key; the run never picks a merge mode for the owner (R-002):

- `merge_mode is unset; print-only mode cannot ask for it (R-002)`;
- an unknown `merge_mode`: the line names the value and the valid set;
- `decisions.mode` `ask`: the line names the key.

The refusals above (target mismatch, a live uncoordinated peer, unreadable peer records) still apply.
On success the output carries the effective config: the `Effective config` block, or `effective_config`
in `--json` (the nine launch settings as the run reads them). Restate it verbatim, then continue the
bootstrap order.
<!-- GENERATED by scripts/build.ts from src/references/launch-gate.md — do not hand-edit -->
