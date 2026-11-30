---
issue: #792
plan_base_commit: b3043f7
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #792

## Objective

The orchestrator's main-clone checkout is created once per campaign and never refreshed. Nothing
in the protocol fast-forwards it after a merge or at turn start, so repo-facts reads (the plugin
cache drift signal, the planner's `plan-quality-gate.ts` reads, the merge-step build-in-main-clone)
can silently operate against a stale tree. This session hit the failure mode directly: the main
clone sat stale for the whole session and only surfaced when a reviewer's independent check
disagreed with what the stale checkout showed, immediately after issue #806/PR #823 changed a
script's own CLI signature. Fix: add a mandatory post-merge freshness refresh to `phase-loop.md`'s
Merge protocol (closes the exact gap that caused the incident), plus a turn-start freshness refresh
in `orchestrator-runtime.md`'s Session resume & recovery sequence as a belt-and-suspenders net for
drift from causes other than blackhole's own merges (e.g. a human pushing to the shared branch
mid-campaign — the scenario issue #792's forge body itself describes).

**Why both, not one** (per `.blackhole/plans/issue-792-analysis.md` § Insertion Points and §
Uncertainty, which deliberately left this open): the post-merge refresh alone only closes the
window opened by blackhole's *own* merges — it does nothing for drift that accumulates before the
first merge of a turn, or drift introduced by an external push. The turn-start refresh alone would
bound staleness to "at most one turn," which is exactly the window the real incident happened
inside (multiple facts-reads occurred within a single stale turn). Neither alone reproduces the
guarantee the other gives; together they bound staleness to (a) immediately after every blackhole
merge and (b) at most once per turn otherwise. Per the dispatch prompt's own steer, the post-merge
step is the mandatory fix (it is the literal moment that caused this session's incident); the
turn-start step is the secondary safety net.

**Ordering fix inside the turn-start insertion**: the analysis note's Scope Map flags the plugin
cache drift signal (`orchestrator-runtime.md` step 4 in the pre-fix numbering) as the **highest**
unmitigated risk — a stale live tree makes a real drift look absent, or an absent drift look
present. So the new turn-start refresh step must run **first**, before drift heal, worktree
inspection, and the plugin-drift-signal scan — not appended after them. This plan renumbers the
existing four steps in that section to 2-5 and inserts the refresh as the new step 1.

## Touch-Paths

- `src/references/phase-loop.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/orchestrator-runtime.md` plus all generated dist trees per
  `scripts/lib/build/targets.ts`

## Documentation Impact

None beyond the two edited protocol docs themselves — this is a protocol-prose fix, not a
code change with a separate consumer doc. The generated dist trees (`.cursor/`, `.claude/`,
`skills/`, `codex-*`, `.agents/build/`, `plugins/`) sync automatically from these two sources per
`scripts/lib/build/targets.ts`; no manual companion-file edit is needed. `ARCHITECTURE.md` is not
touched: see "Active Constraints seeding" below — the analysis note's Architecture Coherence
section is narrative reasoning about why this fix doesn't create a third pattern variant, not a
discrete findings list, so there is nothing to score against the Cross-Cutting Heuristic and
nothing to promote.

## Active Constraints seeding (Step 4, ADR-012 E3 Trigger B)

`.blackhole/plans/issue-792-analysis.md` exists (investigator `analyze` sub-mode). Its
`## Architecture Coherence` section was read in full: it is prose justifying why this issue's fix
is consistent with existing module boundaries (the implementer's point-in-time worktree-creation
freshness and the orchestrator's needed refresh-in-place are different solutions to different
problems), not a list of discrete findings. There is nothing to run the Breadth/Enforcement
stakes/Foreclosure 3-question test against — no finding, no score, no promotion. No
`.blackhole/staged/792/architecture-active-constraint-*.md` file is staged and no matching
manifest entry is appended for this route.

## Task Steps

### Step 1 — `src/references/phase-loop.md`, Merge protocol: new mandatory post-merge refresh

Insert a new step **4.5**, between the existing step 4 (`gh pr merge --squash` + `merged_by`
stamp) and step 5 (`Post-merge: migration apply if schema PR; deploy verify per runbook`).

**Before** (existing steps 4-5, verbatim):

```
4. `gh pr merge --squash` (use `&&` only, never `;`) — immediately after this
   command succeeds, in the **same** atomic `queue.json` write that sets
   `status: merged`, also set `merged_by: blackhole` on the issue (ADR-005 —
   see `merge-gate.md` § 3 for why: this is the sole signal `V-MERGE-01`/
   `V-MERGE-02` attribution relies on; `status: in-flight` alone does not
   indicate blackhole itself performed the merge and must not be used for
   attribution).
5. Post-merge: migration apply if schema PR; deploy verify per runbook
```

**After** (insert step 4.5 immediately following step 4, before step 5):

```
4. `gh pr merge --squash` (use `&&` only, never `;`) — immediately after this
   command succeeds, in the **same** atomic `queue.json` write that sets
   `status: merged`, also set `merged_by: blackhole` on the issue (ADR-005 —
   see `merge-gate.md` § 3 for why: this is the sole signal `V-MERGE-01`/
   `V-MERGE-02` attribution relies on; `status: in-flight` alone does not
   indicate blackhole itself performed the merge and must not be used for
   attribution).
4.5. **Main-clone freshness refresh (issue #792, mandatory)**: immediately after step 4
   succeeds, run `git fetch origin main && git merge --ff-only origin/main` in the
   orchestrator's own main clone. `.blackhole/` is fully `.gitignore`-excluded
   (`.gitignore:2`), so this fast-forward has no path to conflict with campaign state; the one
   remaining hazard is a dirty **tracked** file, against which `--ff-only` fails closed
   (non-zero exit, no merge attempted) rather than corrupting anything. Treat a non-zero exit
   as a blocker: resolve it via the existing turn-start `git status --porcelain` dirty-check
   (`orchestrator.md` § Git & Worktree Hygiene) before continuing this issue's post-merge work
   or dispatching further this turn. This closes the exact gap that caused issue #792's
   incident — a stale main clone silently disagreeing with a reviewer's independent check
   right after a merge — for every facts-read that follows: this turn's remaining
   `bun run scripts/plan-quality-gate.ts` reads, the next issue's build-in-main-clone (step 3),
   and the plugin-drift-signal scan at the next turn start.
5. Post-merge: migration apply if schema PR; deploy verify per runbook
```

**AC**: `phase-loop.md`'s Merge protocol lists a numbered step 4.5 between steps 4 and 5,
containing the exact `git fetch origin main && git merge --ff-only origin/main` command, the
`.blackhole/`-gitignore safety citation, and the non-zero-exit blocker instruction pointing at
`orchestrator.md`'s dirty-check. Verify with:
`grep -A2 '^4\.5\.' src/references/phase-loop.md | grep -q 'git fetch origin main'`.

### Step 2 — `src/references/orchestrator-runtime.md`, Session resume & recovery: new turn-start step 1, renumber existing steps to 2-5

**Before** (existing numbered list, verbatim):

```
1. Run `recovery-protocol.md` **§9** artifact-vs-queue drift heal for all
   `status: in-flight` issues — **before** Wave scheduling and **before** any `Task` spawn.
   Use `scripts/recovery-drift.ts` (`detectArtifactDrift`) to detect drift; apply heal
   mutations (clear stale notes/checkpoint rows, advance phase) before spawning workers.
2. Cross-link **§8** (staleness) and **§9** (drift): staleness forces re-route when
   `route.body_hash` no longer matches; drift advances without re-run when artifacts match
   the current revision and are not stale.
3. Inspect worktrees per `recovery-protocol.md` §2.
4. Refresh the advisory plugin-cache drift signal (issue #800, ADR-030): run
   `bun run scripts/plugin-drift-signal.ts`, existence-gated on `scripts/plugin-drift-signal.ts`
   being present (a consumer repo without the script simply has nothing to run — no error).
   Surfaced on the `bun run status` dashboard when it reports content drift; full mechanism:
   `blackhole-state.md` § Plugin-Drift Signal.
```

**After** (new step 1 inserted first; old steps 1-4 renumbered 2-5, text unchanged except numbers):

```
1. **Main-clone freshness refresh, turn-start safety net (issue #792)**: run
   `git fetch origin main && git merge --ff-only origin/main` in the orchestrator's own main
   clone, before any of steps 2-5 below run. `.blackhole/` is fully `.gitignore`-excluded, so
   this cannot conflict with campaign state; `--ff-only` fails closed (non-zero exit, no merge
   attempted) on a dirty tracked-file working tree. Treat a non-zero exit as a blocker: resolve
   it via the turn-start `git status --porcelain` dirty-check (`orchestrator.md` § Git &
   Worktree Hygiene) before proceeding with this turn's recovery sequence. This runs **first**
   in this list, ahead of step 5's plugin-drift-signal scan specifically, because that scan
   compares plugin-cache content against the live tree — the analysis note's highest-risk,
   unmitigated call site (a stale live tree makes a real drift look absent, or an absent drift
   look present). This step is a secondary net alongside `phase-loop.md`'s post-merge refresh
   (Merge protocol step 4.5): the post-merge refresh closes the window opened by blackhole's own
   merges; this step additionally bounds staleness to at most one turn's worth of drift from any
   other cause (e.g. a human push to the shared branch mid-campaign, or the very first turn
   before any merge has happened yet).
2. Run `recovery-protocol.md` **§9** artifact-vs-queue drift heal for all
   `status: in-flight` issues — **before** Wave scheduling and **before** any `Task` spawn.
   Use `scripts/recovery-drift.ts` (`detectArtifactDrift`) to detect drift; apply heal
   mutations (clear stale notes/checkpoint rows, advance phase) before spawning workers.
3. Cross-link **§8** (staleness) and **§9** (drift): staleness forces re-route when
   `route.body_hash` no longer matches; drift advances without re-run when artifacts match
   the current revision and are not stale.
4. Inspect worktrees per `recovery-protocol.md` §2.
5. Refresh the advisory plugin-cache drift signal (issue #800, ADR-030): run
   `bun run scripts/plugin-drift-signal.ts`, existence-gated on `scripts/plugin-drift-signal.ts`
   being present (a consumer repo without the script simply has nothing to run — no error).
   Surfaced on the `bun run status` dashboard when it reports content drift; full mechanism:
   `blackhole-state.md` § Plugin-Drift Signal.
```

**AC**: `orchestrator-runtime.md`'s § Session resume & recovery numbered list starts with a step 1
containing the exact `git fetch origin main && git merge --ff-only origin/main` command and runs
it ahead of the renumbered step 5 (plugin-drift-signal). Verify with:
`grep -B1 -A3 '^1\. \*\*Main-clone freshness refresh' src/references/orchestrator-runtime.md | grep -q 'git fetch origin main'`
and confirm the plugin-drift-signal step is now numbered 5, not 4:
`grep -q '^5\. Refresh the advisory plugin-cache drift signal' src/references/orchestrator-runtime.md`.

### Step 3 — Rebuild generated dist trees

Run the project's build command (`bun run build`, per `scripts/lib/build/targets.ts`) so the
`.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`, and `plugins/` dist trees pick up
both source edits. **AC**: build exits 0; `git diff --stat` shows corresponding changes in every
generated target tree, none in any tree `targets.ts` does not list for these two sources.

## Sprint Contract

Both AC-bearing task steps above are the definition of done: step 4.5's exact command text lands
in `phase-loop.md`, step 1's exact command text lands in `orchestrator-runtime.md` ahead of the
renumbered plugin-drift-signal step, and the build reproduces both edits into every generated
dist tree with no unrelated tree touched.
