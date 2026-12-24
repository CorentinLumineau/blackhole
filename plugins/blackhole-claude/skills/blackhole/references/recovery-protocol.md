# Recovery Protocol — Mixed-Issue Worktrees & Stashes

Binding recovery procedure for polluted git worktrees and mixed-issue stashes that violate one-PR-per-issue (`V-BRANCH-02`). Complements `checkpoint-protocol.md` (queue/checkpoint layer) with a decision tree for dirty worktrees holding changes from multiple issues.

See also: `phase-implement.md` (worktree naming), `queue-dag.md` (wave scheduling after split), `queue-dag.md` (`route` object schema), `findings-ledger.md` (`routing_decisions` audit trail), `documentation/decisions/ADR-004-adaptive-phase-routing.md` (source ADR for §8 and the interrupted state in §6(d)), `orchestrator-runtime.md` § Error Classification (Transient / Permanent / Partial-Corruption — sole taxonomy, not restated here).

§4's decision tree below operationalizes the **Partial/Corruption** path specifically for dirty worktrees and mixed-issue stashes — it does not redefine the taxonomy.

---

## §1 Problem

Campaign workers operate in isolated worktrees (`<scratchpad>/wt-<issue>` on branch `${lane}/issue-<issue>`, or `blackhole/issue-<issue>` with no lane; under `route.worker_isolation`, an Agent isolation worktree under `.claude/worktrees/` (`phase-implement.md` § Blocked worktrees), read every `wt-<issue>` below as that directory). When a session crashes, compacts, or an implementer edits outside touch-path scope, a single worktree may accumulate uncommitted changes or commits spanning **multiple** issues. That violates `V-BRANCH-02` (one issue per branch/worktree) and `V-SCOPE-02` (touch-path boundaries).

Recovery must restore the **one-issue-per-worktree** invariant before any `implementer` is (re)spawned.

---

## §2 Detection

Run at orchestrator turn start and during compaction recovery (after reading checkpoint):

**Ownership first.** Only a path `git worktree list` (run in this clone) shows is this campaign's
to recover. Any other `wt-<issue>` directory, including one under the same scratchpad, may hold
another project's work: `scripts/worktree-path.ts` exits 1 on it, and no row of §4 applies. Never
stash, reset, commit in or remove it; report the path to the owner.

```bash
git worktree list
git -C <scratchpad>/wt-<issue> status --porcelain
git -C <scratchpad>/wt-<issue> stash list
git fetch --prune origin
git -C <scratchpad>/wt-<issue> log --oneline HEAD --not --remotes=origin
```

**Dirty** when:

- `git status --porcelain` is non-empty for the worktree, **or**
- stash entries reference the worktree path or carry recovery tags (`recovery-issue-<N>`, `recovery-abort-wt-<issue>`, `recovery-plan-missing-<N>`).

**Unpushed** when the `log` command prints a commit: no branch on the remote holds it. A clean `status` does not show it, and
`@{u}` is unset on most campaign worktrees, so it is no proof. A failed fetch or `log` counts as unpushed.
Run the claim check first: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/claim.ts --check <N> --campaign-dir <abs .blackhole> [--lane <pinned>]`. On `LOST`
another campaign took the issue over: do not push, keep the worktree and use §7 with its path in the note. Do the same when the
check itself fails (exit 1, no verdict). Wherever a page calls for this push, both count as a refused one. Any other answer goes on.
Once its worker has ended (the harness shows the stopped task as ended, or the session that ran it is gone), push it with

`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/push-recovered.ts --issue <N> --worktree <abs worktree> --campaign-dir <abs .blackhole> --worker-stopped`

and never by hand. It pushes only the issue's own branch and only the commits made since that branch was created, never with
force, after the secret scan (`bash "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/gitleaks-scan.sh <start> <head>`) of that range. Exit 1 is a refusal with its `reason`
(`foreign-commits`, `start-unknown`, `not-fast-forward`, `other-push-url`, `secret-found`, …): push nothing, keep the worktree, and use §7
with its path and the reason in the note. Do the same for a worker not known to have ended, and for `pushed-behind`: the worktree
got a commit during the push, so its worker has not ended. Git does not record who made a commit: one the owner made by hand
on the issue branch is pushed with the worker's.

---

## §3 Map uncommitted files to issues

Before choosing abort vs split vs cherry-pick, build a file→issue map:

1. Collect dirty paths from `git status --porcelain` (and `git diff --name-only` for unstaged).
2. For each in-flight issue `#N` in `queue.json`, load:
   - `.blackhole/plans/issue-N.md` → `## Touch-Paths`
   - `queue.json` → `issues.*.touch_paths`
3. Match each dirty file against globs (simple prefix/glob match). Prefer plan `## Touch-Paths` when present (more specific than queue globs).
4. Build map: `{ issue: [files...] }` plus `unmapped: [files...]`.
5. If `unmapped` is non-empty → default **abort or coordinator gate** — do **not** spawn implementer until resolved.

When ambiguous overlaps occur (one file matches multiple issues), escalate to coordinator (§7).

---

## §4 Decision tree: abort vs split vs cherry-pick

| Situation | Action |
|-----------|--------|
| All dirty files map to **one** issue `#N` and worktree is `wt-N` | **Resume** — clean staging if needed, re-spawn implementer |
| Dirty files map to **multiple** issues, changes are **uncommitted** only | **Split** — per-issue partial stash or `git add -p` by touch_paths; park non-target files in stash tagged `recovery-issue-<N>`; one issue at a time |
| Dirty files map to multiple issues but include **commits** on wrong branch | **Cherry-pick** — identify commits per issue (`git log --oneline`), cherry-pick onto the head branch of each issue's open PR, else its own branch (`${lane}/issue-N`, or `blackhole/issue-N` with no lane) in correct worktrees |
| Unmappable files, corrupted state, or wrong base branch | **Abort** — `git stash push -u -m "recovery-abort-wt-<issue> <ISO8601>"` or discard if user approves; check for unpushed commits before removal exactly as §6(c) — `--force` bypasses git's own dirty-tree refusal, not this check; `git worktree remove --force` (§6(c) for the exact standalone/literal-path form); reset queue issue to `ready` / re-plan |
| Worktree branch PR already merged | **Stale cleanup** — see Example (c); check for unpushed commits before removal; no cherry-pick unless unmerged commits remain |

Enforcement gates: `V-BRANCH-02`, `V-WORKTREE-01`, `V-SCOPE-02`.

---

## §5 Orchestrator checklist before re-spawning implementer

After crash or compaction recovery, **complete this checklist** before spawning `implementer`:

1. Complete `checkpoint-protocol.md` compaction steps (read checkpoint, forge sync, validate JSON).
1b. Run §9 artifact-vs-queue drift scan for every `status: in-flight` issue; heal stale
    worker state before any worker spawn (router, planner, implementer, reviewer).
2. Run `git worktree prune` + `git fetch --prune` (`V-WORKTREE-01`).
2a. At session start and resume, after the fetch so `origin/<target>` is current, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merged-branch-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root> [--lane <lane>]` (§6(c)); copy any `failed` entry into `notes`.
2b. For every in-flight issue with a `route` object present in `queue.json`, run §8
    Route staleness check before any dispatch decision (planner, investigator, or
    implementer) for that issue. Skip when `route` is absent.
3. For each in-flight implement issue: run §2 detection.
4. If dirty: execute §3 map + §4 decision tree — **do not spawn** until worktree matches single-issue scope.
5. Confirm plan artifact exists at `{repo_root}/.blackhole/plans/issue-N.md` and planner returned `status: ready`. **Track-agnostic**: a `skip`-track rationale record (4-line Objective / Touch-Paths / Why-no-plan / Rollback, ADR-004 — `skip` track ships in issue #94) at this same path satisfies this check identically to a Quick or Standard plan — the check is existence-only (`V-PLAN-01`), it has never inspected `track`, and must not start now.
5b. Confirm no interrupted research/investigation state exists (§6 Example (d)) — if
    `route.needs_research` or `route.needs_investigation` is true and the evidence
    artifact is absent, respawn `investigator` before proceeding to plan or
    implement dispatch.
6. Confirm `queue.json`: `phase: implement`, `status: in-flight` or `ready` as appropriate.
7. Log recovery action in `campaign-checkpoint.md` Notes (e.g. `Recovery: split stash wt-11 → #11 + #13`).
8. Only then spawn `implementer` with `<PLAN_CONTEXT>`.
   A warm fix-round `SendMessage` continuation (`orchestrator-delegation.md` § Fix-round continuation (SendMessage)) replaces this spawn but not steps 2-4: it still needs a clean single-issue worktree on the pushed head.

---

## §6 Examples

### (a) Plan missing

Queue shows `#N` with `phase: implement` but `.blackhole/plans/issue-N.md` is absent.

This is file-*absence*, not track-mismatch — a `skip`, `quick`, or `standard` artifact at that path all count as present (see §5 step 5).

**Action:** Do **not** spawn implementer. Set `phase: plan`, `status: ready`; spawn `planner`. If worktree has dirty files, stash with `recovery-plan-missing-N` or abort worktree per §4.

### (b) Mixed-issue stash

`wt-11` is dirty with files mapping to #11, #13, and #10 touch_paths.

**Action — Split:**

```bash
git stash push -m "recovery-11" -- <paths-for-11>
# repeat per issue
```

Pop stash in the correct `wt-<issue>`; spawn implementers one wave at a time, respecting touch_paths conflicts (`queue-dag.md`).

### (c) Stale worktree after PR merge

`gh pr view` shows PR for `blackhole/issue-11` merged; `wt-11` still exists.

The session-start and turn-end sweep `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merged-branch-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root>` applies these refusals itself through `assessWorktreeRemoval` (dirty tree, unpushed commits, lock, active claim, ignored campaign state, main and caller cwd), and also removes stale `wt-*` worktrees without deleting any branch: on a merged or gone branch (a worktree whose HEAD is an ancestor of the merged PR head counts), and detached ones whose HEAD is reachable from `origin/<target>`. It runs only while a campaign runs: on a machine with no campaign, run it with `--dry-run`, read the JSON, then run it live. Run it with `--dry-run` first whenever unsure.

**Action — check before removing, then Abort/cleanup:**

`git worktree remove` only refuses on a dirty working tree — it does not refuse on
committed-but-unpushed history. A merged PR proves the *pushed* commits landed; it says nothing
about commits made in the worktree after the last push (a post-push rebase, a follow-up commit).

No hook enforces this check (ADR-061): Claude Code auto mode prompts before a destructive removal,
and the push-first rule is the prose below. Run the manual check yourself before every removal.
When the worktree's branch has no upstream configured (`--no-track`, this campaign's own
worktree-creation convention — #516), `@{u}` below has nothing to resolve; compare against the ref
the branch was pushed to instead (`git ls-remote origin refs/heads/<branch>`).

Check first:

```bash
git -C <scratchpad>/wt-11 log @{u}..HEAD
```

- **Non-empty** — refuse the removal. Cherry-pick the missing commits onto a fresh branch (the
  commits stay reachable by SHA as long as the worktree/branch still exists) before removing the
  worktree, then re-open or update the issue's PR if the missing work is still needed.
- **Empty** — safe to remove:

```bash
git worktree remove <scratchpad>/wt-11
```

Prune branch; the forge sync sets queue `#11` to `merged`, `phase: done`.

### (d) Research/investigation artifact missing

Queue shows `#N` with `route.needs_research` or `route.needs_investigation` true,
`computed_at_phase`/`phase` indicating the evidence-gathering step is in progress
(`phase: handle`, `status: in-flight`), but no corresponding artifact
(`issue-N-research.md` or `issue-N-investigation.md`) exists on disk.

**Action:** Mirrors (a) Plan missing. Do **not** proceed to plan-mode dispatch.
Respawn `investigator` for the missing sub-mode (`research` or
`investigate`) — the interrupted evidence-gathering step must complete before the
downstream flags it feeds (`needs_design`, `plan_mode`, `security_review_required`,
per `documentation/decisions/ADR-004-adaptive-phase-routing.md` "Re-route checkpoints") can be trusted. If the worktree/stash state
is also dirty, resolve per §4 first.

---

## §7 Coordinator escalation

When abort vs split is non-obvious or data-loss risk exists:

1. Set `status: blocked`, `notes: awaiting-recovery-approval` in `queue.json`.
2. Delegate to `coordinator` with the file map table from §3.
3. Do not spawn implementer until coordinator clears the gate.

---

## §8 Route staleness check (ADR-004)

Applies only when the `queue.json` issue entry has a `route` object present
(`src/references/queue-dag.md` `### \`route\` object`). Absent `route` = pre-ADR-004
behavior — skip this section entirely, no staleness check applies.

**Rule** (ADR-004 "Recovery protocol (extended)"): on every resume — crash recovery,
compaction recovery, or a fresh orchestrator turn picking up an issue with an existing
`route` — before dispatching *any* worker (planner, investigator, or implementer) for
that issue, verify the route is not stale:

1. Recompute the current issue body hash via `scripts/compute-body-hash.ts` (or
   `computeBodyHash` directly, `scripts/lib/body-hash.ts`) — see `queue-dag.md` §
   `body_hash` algorithm for the exact convention.
2. Compare to `route.body_hash`.
3. Check whether a research or investigation artifact for this issue
   (`issue-N-research.md` / `issue-N-investigation.md`)
   exists on disk with a revision/timestamp that postdates `route.revision`'s last bump.
4. **Stale** when either (2) mismatches or (3) is true. Route is **not** stale merely
   because time has passed — only a body change or a newer artifact invalidates it.

**On stale**: do not dispatch. Force a re-route (router agent) before
resuming the chain — never act on flags computed against evidence that no longer
matches reality. This is a hard rule, not best-effort, mirroring the ADR's own
three synchronous re-route checkpoints (`documentation/decisions/ADR-004-adaptive-phase-routing.md` "Re-route checkpoints" table)
but applied defensively on the recovery/resume path specifically, because recovery is
asynchronous and the queue can sit blocked for days — unlike the synchronous
checkpoints, staleness here cannot be assumed away by "no checkpoint fired yet".

---

## §9 Artifact-vs-queue drift

Background workers (router, planner, implementer) finish and persist deliverables, but
the orchestrator never triages — queue rows remain `status: in-flight` with stale
notes/checkpoint worker rows while artifacts already exist (primary cause: Cursor Multitask
idle stall per #151, deferred finding F-00013).

### §9.1 Problem

| Symptom | Queue state | Artifact on disk |
|---------|-------------|------------------|
| Router finished, orchestrator stalled | `phase: handle`, `status: in-flight`, notes reference router/WAVE 0 | `issues.N.route` with `body_hash` |
| Planner finished, orchestrator stalled | `phase: plan`, `status: in-flight` | `.blackhole/plans/issue-N.md` exists |
| Implementer finished, orchestrator stalled | `phase: implement`, `status: in-flight` | `issues.N.pr` set; forge PR open |

### §9.2 Detection

Run at orchestrator turn start, compaction recovery, and session resume — for every
`status: in-flight` issue, **before** spawning workers:

| Worker | Artifact present | Drift signal (queue and/or checkpoint) |
|--------|------------------|----------------------------------------|
| `router` | `issues.N.route` object with `body_hash` | `phase: handle` + notes/checkpoint still reference router/WAVE 0 in-flight |
| `planner` | `.blackhole/plans/issue-N.md` exists | `phase: plan` + `status: in-flight` (no `pr`) |
| `implementer` | `issues.N.pr` set and `gh pr view` shows open PR | `phase: implement` + `status: in-flight` |

When the route is stale (§8), router drift heal is suppressed — staleness forces re-route
instead of advancing on a stale `route`.

### §9.3 Heal actions

Idempotent — safe on second resume:

1. Clear stale `notes` (e.g. `"router initial pass (WAVE 0)"`) and remove completed worker
   rows from `campaign-checkpoint.md` `## In-flight workers`.
2. Transition queue per normal dispatch rules:
   - **Router done** + route not stale (§8): `phase: plan`, `status: ready` (or `blocked` if
     `route.needs_clarification`); do **not** re-spawn `router`.
   - **Planner done**: `phase: implement`, `status: ready` when plan artifact exists and
     planner JSON was `status: ready`.
   - **Implementer done** (open PR): `phase: review`, `status: ready` (or `in-flight` if
     reviewer already spawned — match `phase-review.md`).
   - **Flushed worker** (`blocked` with a note that starts with `partial-flush:`, written before a flush could be `ready`):
     §2's push, then move what follows `disposition=<d>` in the note to `plans/issue-<N>-partial.md`, since a hold phrase in it holds
     the issue. The issue is `ready` for `pushed` or `clean`; else put `awaiting-recovery-approval: ` in front of the note.
3. Log heal in checkpoint Notes: `Recovery: artifact-drift #N <worker> → <next-phase>`.

### §9.4 Idempotency

After heal, drift signals must be absent. A second turn-start pass must **not** spawn
duplicate router/planner/implementer for the same `body_hash`/plan revision. Explicit guard:
skip spawn when artifact + target phase already satisfied.

### §9.5 Non-goal

Does not fix #151 root cause (coordinator/orchestrator wake); complements #152 docs and
optional #154 prevention.

## §10 Dropped worker return recovery

Bidirectional cross-reference: `orchestrator-runtime.md` § Background worker barrier → Triage
specifies the three-case distinction (return arrived / worker signaled completion but no return
/ neither arrived) and the recovery ladder this section documents the evidence for — that section
is the enforcement site, this section is the record.

### §10.1 Failure signature (issue #566)

Observed twice in the same campaign, both read-only `router` batches, both `run_in_background:
true`: **8/8** returns lost turn 7, **7/7** lost turn 8. A per-worker idle/completion
notification (`idleReason: "available"`) arrived for every spawn in both waves — the harness
correctly knew each agent had finished. Only the return **payload** was missing. This rules out a
liveness or notification failure and confirms completion and return-delivery are independent
channels (`orchestrator-runtime.md` § Triage, Three-case distinction).

### §10.2 The three retrieval paths, and their observed outcomes

| # | Path | Observed outcome |
|---|------|-------------------|
| 1 | Task-completion notification payload | **Never carries the return.** Delivers a bare idle/completion signal only — notification and return are independent channels, not a fallback pair |
| 2 | Mailbox / `SendMessage` re-request, addressed by the worker's spawn name | **Cannot recover a dropped return** — re-uses the same delivery channel that failed. Re-requesting a dropped return: **0/7** in the turn-8 dropped-return batch (every agent re-emitted correct JSON; delivery failed again). Instructing a **live** worker to perform new work: succeeds (turn 8: `impl-482` rebase report and `impl-592` WARN response both arrived). Go to rung 3 for recovery; use rung 2 only to message a live worker |
| 3 | On-disk transcript read (`subagents/agent-<agent id>.jsonl` under the session directory; see `orchestrator-runtime.md` recovery rung 1) | **Reliable when the spawn returned an `<agent id>` or the session root is known.** Recovered all 7 route objects verbatim in the turn-8 recurrence, including two agents that had emitted their JSON twice (once originally, once on a rung-2 re-request) — both copies identical and correct. The workers were never at fault; only delivery was |

**Caveat on path 3**: the documented canonical filename is `agent-<agent id>.jsonl`; some Claude
Code sessions still write the legacy `agent-a<name>-*.jsonl` shape (rung 1's one-sentence
fallback). Both are harness internals, not a public upstream contract — if neither matches after
a harness upgrade, the glob returns empty and there is **no automated recovery path** — rung 2
cannot substitute for dropped returns (see rung 2 above). Repair the documented path (file a
fast-follow issue) rather than leaning on rung 2. Path 3 requires no new agent
capability: `router`, `reviewer`, `hunter`, and `investigator` all have `Write`, `Edit` and
`Delete` in `disallowedTools` by design, and this path is an orchestrator-side read of a file the harness itself
already durably persists — it never requires relaxing that boundary.

### §10.3 Recovery ladder

The concrete two-rung procedure (glob + `scripts/validate-worker-json.ts --recover-transcript`,
then `SendMessage` re-request) is specified once, at its enforcement site:
`orchestrator-runtime.md` § Background worker barrier → Triage, "Recovery ladder (case B only,
stop at first success)" — not restated here.

### §10.4 Terminal case — both rungs fail

When rung 1 (transcript recovery) and rung 2 (`SendMessage` re-request) both fail for a worker:
classify **Permanent** (`orchestrator-runtime.md` § Error Classification), append an entry to the
existing Failed-Approaches Log (`checkpoint-protocol.md` § Failed-Approaches Log) naming the
worker and both failed recovery attempts, tag `notes: lost-respawned`, and re-spawn the worker
fresh — never leave the issue silently stuck `in-flight` past this point.

## §11 Repairs of the forge sync

Every forge sync repairs what a lost session left behind (`scripts/lib/lifecycle-repair.ts`), after
the reconcile rows of `forge-sync.md` § 5. The summary line names each repair.

| State found | Action |
|-------------|--------|
| `dispatch` stamp with no sign of life for 2 h (the stamp, a change in the issue's worktree, a change on its PR), or for 10 min once the process of the session that wrote it is gone | Clear the stamp; with no PR also `status: ready`. `phase`, branch, worktree and PR stay, so the next worker continues |
| `in-flight` with no stamp, no PR and no worktree | Unchanged. When no worker of this session holds it, move it with `scripts/lifecycle.ts move` |
| Finished entry whose issue is open again | Unchanged, `merged` and `closed` are final. Read what the person wrote, then file the rest as a new issue |
| Every issue of a milestone finished, dropped or moved away | Milestone `merged` when one of them merged, else `closed` |
| `in-flight` milestone with no issue worked on, no open PR and no claim label of this campaign left | Milestone `pending`, free to claim again |
| Every milestone of an active initiative over | Initiative `done`; a `perpetual` one stays `active` and the summary line asks for a new design once an issue is free (`phase-handle.md`); one with an improvement loop stays `active` |
<!-- GENERATED by scripts/build.ts from src/references/recovery-protocol.md — do not hand-edit -->
