---
type: reference
status: current
review_trigger: "on orchestrator turn"
created: 2026-09-02
last_updated: 2026-09-03
---

# Campaign Checkpoint

## Status

Turn 18. `main` at `2f0224f1`, `bun run verify` 78/78 (80 on the #782 branch), `bun test` 1748 pass / 0 fail.
Queue: 246 issues, **47 open**, 188 merged. Ledger: **385 findings, 0 open BLOCK, 0 orphaned deferrals**
— but see #809: "0 orphaned" is true by the check's definition and 70 deferrals sit behind closed issues.
`parallel_max: 4`. Forge/queue parity verified exact both directions.

## READ FIRST — two things that are not what they appear

**1. Merged guard fixes are not live (#800).** The PreToolUse guard that *enforces* is the installed
plugin copy, not the repo build. It has **0** occurrences of `checkDetachedReachability` (#761) and
**0** of `isPathQualifiedGitWordStart` (#774); the repo build has 4 and 3, identical across all five
build locations. Both report version `0.21.0`.

Research settled the mechanism: **the plugin cache is version-keyed**, confirmed from Claude Code's
own reference docs — *"users only receive updates when you bump it"* — for every source type except
`command`, including blackhole's `source: "."`. A same-version content change is invisible to every
refresh path, and auto-update is off by default for third-party marketplaces. Installed copy mtime
`2026-08-31` predates both merges (`2026-09-03`) by three days. **AC3 (require a version bump on
every `templates/hooks/**` change) is therefore the mechanism itself, not a hygiene policy.**

**2. The ledger's "0 orphaned deferrals" is true but shallow (#809).** The never-drop invariant is
enforced at *filing* and never again. **70 deferred findings sit behind closed issues** with no way
to distinguish "work shipped" from "work dropped". Confirmed instance: #551 closed with a prose
deferral that never became an issue, found three weeks late by hand — now #803.

## Merged this turn (13)

| PR | Issue | Squash | What |
|---|---|---|---|
| #763 | — | `89541dc7` | (prior-turn carry-over) |
| #760 | — | `50a85faf` | carry-staged two-root resolution |
| #776 | #761 | `9aa929a2` | detached-HEAD reachability rung |
| #778 | #754 | `59a866ca` | ledger refs numeric + schema gate |
| #780 | #757 | `9f1d202b` | verdict driven by BLOCK only, not WARN |
| #783 | #752 | `23a4038f` | manifest path containment before any write |
| #785 | #775 | `9d280bf9` | ADR citation staleness gate |
| #786 | #774 | `e7a47b73` | path-qualified git invocations recognised |
| #790 | #743 | `416a3631` | sorted-insert `appendIndexRowIfAbsent` |
| #801 | #710 | `de392c4e` | `ADR_WATCH_ITEMS` + `V-WATCH-01` advisory check |
| #789 | #756 | `d1ee3a9e` | spawnSync status/error checks in test fixtures |
| #799 | #777 | `afedb2c9` | deny `--force` worktree removal on a dirty tree |
| #812 | #782 | `2f0224f1` | mandatory-pairing callouts + `V-STAGE-03/04` |

## #780 confirmed three times, each on a case that could have failed

Every promotion after #780 was briefed with my **predicted verdict stated in advance** and an
instruction to stop and escalate rather than commit if it came out wrong — so a bad answer had
somewhere to go.

- PR #783: four findings incl. one **BLOCK**, all `deferred` → LGTM.
- PR #786: an **open** WARN → `LGTM — 0 BLOCK, 1 WARN`, WARN still disclosed.
- PR #789: BLOCK `resolved` + WARN `deferred` → `LGTM — 0 BLOCK, 1 WARN`, Deferred section citing #779 present.

Before #780 dropped `|| warns > 0`, the second and third would have read CHANGES REQUESTED. This
supersedes the retracted turn-17 claim that PR #773's LGTM confirmed the #737 fix — that check could
not fail; these could.

## I nearly skipped a gate I had just filed an issue about

PR #789 was `MERGEABLE`, CI green, INDEX verified. I was one command from merging when I checked the
staged manifest: two `plan` entries, **no `review` entry**, no `documentation/reviews/` file in the
diff. The review artifact is unconditional at merge-readiness.

Merging past it would have been exactly the behaviour **#806** describes — treating a gate as
satisfied because nothing mechanically stopped me. Filed that issue an hour earlier. Dispatched
`promote-756` instead.

## Filed this turn (22)

| # | Pri | What |
|---|---|---|
| #781 | 54 | Guard prefers a misconfigured `@{u}` over the branch's own tracking ref |
| #782 | 54 | Planners declare staged artifacts without writing `manifest.json` |
| #784 | 72 | Carry containment stops at `repoRoot` → in-repo `target_path` is ACE |
| #787 | 54 | `V-TEST-09` unmeasurable for `templates/hooks/**`, reported as passing |
| #788 | 64 | Guard recognises only bare literal `git` — `\git` + 6 spellings bypass |
| #791 | 40 | `promote-review-artifact` sorts with unpinned `localeCompare` |
| #798 | 48 | Scripts resolve `./lib` against cwd → promotions run stale library code |
| #800 | **72** | **Enforcing guard is the installed plugin, same version — now 3 inert fixes, 330 vs 509 lines** |
| #802 | 40 | R-19 — act on the three `V-WATCH-01` items before the signal calcifies |
| #803 | 42 | `rm -rf <worktree>` still unguarded; #551's prose deferral, 3 weeks late |
| #806 | 49 | `check-review-artifact` verifies a manifest written by the checked party |
| #807 | 48 | `research` sub-mode has no route to `documentation/`, working copy gitignored |
| #808 | 48 | **ADR: six controls report passing while unable to fail** |
| #809 | 42 | 70 deferred findings behind closed issues, never reconciled |
| #811 | 42 | `documentation/INDEX.md` serializes the campaign — ~6 rebases per 11 merges |
| #813 | 36 | `gh pr edit` fails here; every PR-body update rediscovers the REST workaround |
| #814 | 30 | `V-STAGE-04` rests on a scan blind to fenced blocks — **do not widen the regex** |
| #815 | 40 | Review findings don't distinguish executed from reasoned verification |

Plus #792–#796, #804, #805 labelled into scope from a sibling campaign (see below).

## The pattern — six instances, now #808

Controls that **report success while structurally unable to detect what they exist for**. Three
kinds, because the remedies differ:

- **Never wired**: `V-AUTO-02` (#782), `V-TEST-09` (#787), Decision Record Append (#767).
- **Wired to the wrong artifact**: `./lib` cwd resolution (#798), installed-vs-repo guard (#800).
- **Wired but structurally blind**: `check-review-artifact` (#806) — connected, running, incapable of
  the other verdict.

**The near-miss is the strongest evidence**: #800's own AC2 proposes a `verify` check that would
no-op silently in CI (no plugin cache there) — a seventh instance, manufactured by the remedy for the
fifth, caught by a router reasoning about CI's environment rather than by any gate.

**Independent convergence**: #795, filed by a sibling campaign from the *test* side, found ~1 real
defect per PR across a dozen honest, CI-green PRs — two being tests that structurally could not fail
— and proposed a V-code for it. Two campaigns, opposite directions, same principle: **a control must
demonstrate it can fail.**

## Sibling-campaign field reports (labelled into scope)

Eight issues arrived unlabelled from a campaign on `CorentinLumineau/invest`. Under the owner's "all
issues" instruction they are now in scope.

- **#804 (P72)** — a worker began editing in the *shared root checkout*, which held 29 dirty files,
  5 in `AD` state (content only in the git index, destroyed by a routine `git checkout .`). The worker
  caught it; nothing structural would have. Cheap fix: assert `git rev-parse --show-toplevel` against
  the assigned worktree before the first write. **Now in every implementer brief.**
- **#795 (P54)** — review accepts the worker's self-report as evidence; see above.
- **#797** — closed as a duplicate of #781 after carrying its evidence across: a real worker verified
  `ls-remote` matched HEAD and the guard still refused; **that session ended with 20+ orphaned
  worktrees**. Its own conclusion — the gate *"trains the operator to reach for a bypass"* — is the
  field evidence for #803.

## Test-lock deadlock, diagnosed and cleared

`rebase-777` sat on `with-test-lock` ~12 minutes with **no test running anywhere**. The lock's creator
(PID 1933276) was **dead**, but `flock` binds to the open file description, not the process — an
orphaned `sleep 999` from the `invest` campaign, reparented to systemd, kept it held via inherited
fd 9. `/proc/locks` still named the dead creator. Six agents across two campaigns blocked behind a
process doing nothing.

Killed the orphan by explicit PID (never a pattern — `pkill -f` matches the caller's own shell). A
waiter acquired instantly; the other campaign's suite ran and finished.

**This is workstation tooling** (`~/.local/bin/with-test-lock`, untracked here), so it is reported,
not filed. Note the trap: the global rule tells agents to "wait in a background sleep loop", and a
sleep spawned inside the wrapper's fd scope is exactly what creates these. **Every brief now says:
wait *before* acquiring, never while holding.**

## Orchestrator errors caught by workers (6)

Every one was a worker declining to match a wrong expectation.

1. **`rebase-775`** — my brief said 72 INDEX rows; there were 71. It verified by row-content **set comparison** instead of counting. Now the instruction in every rebase brief.
2. **`impl-774`** — I required a test for an unreachable case; my clause would have been dead code. *`review-774` then found the case we both missed.*
3. **`promote-774`** — I briefed 5 ledger findings; there were 6. I forgot one I appended myself.
4. **`review-774`** — declined to attest a cross-agent consistency I had invented.
5. **`investigator-800`** — refused my instruction to stage a `research` note. `blackhole-state.md:198` says `research` *"never appears — it has no `documentation/` target"*. My instruction would have failed the schema and declared an uncarryable obligation. I had framed it around #782 with the words "you are being explicitly instructed" — **being explicit does not help when the instruction is invalid.** Became #807.
6. **`planner-782`** — disproved the six-for-six premise. The manifest instruction is **present** at all four sites; I dated it to `33d541ab`, 2026-08-12, three weeks before the issues that failed to stage. My inference was wrong, not merely unproven.

Also: my `localeCompare`-based sort check gave a false negative on #790 (`LC_ALL=C` is the correct
check), and `review-710` corrected my 2-of-3 saturation claim to 3-of-3.

## What survived error 6, and why it matters more

The *correlation* was real — compliance tracked whether **I** repeated the instruction at dispatch.
Live staged state confirms: `752` holds only later `review` entries, `757` has no manifest at all,
while six others staged correctly under identical config.

So a documented, three-week-old step **executes non-uniformly unless restated at dispatch**. The
structural reason, verified: `plan-template.md` has 26 headings and **none is `## Staged Artifacts`**
— staging narration is free prose with no anchor in the artifact it governs.

`planner-782` also pushed back on half of what I then asked, correctly: it narrowed my "catch both
directions" request to `sub_mode: "research"` specifically, because every route enum value *does*
have a target row (`brainstorm` is unwired, not targetless), so a broader check would duplicate
`V-STAGE-02` for zero gain. And it volunteered that `V-STAGE-04` is a **forward guard, green today** —
only `V-STAGE-03` is genuinely red-then-green. Letting one TDD claim cover both would have produced
the very "test that cannot fail" class #808 is about.

## Counting is unreliable; set comparison is not

Three times this turn a row count was wrong while the set comparison in the same report was right.
`rebase-710` reported 79/80 against a truth of 75/76 — and its set comparison was flawless. **Every
rebase brief now requires row-content set comparison plus `LC_ALL=C sort -c`**, never counts.

## `documentation/INDEX.md` — fixed at source, but pre-#790 branches still need care

**Any branch forked before `416a3631` carries the old unsorted file.** Its INDEX conflict must NOT be
resolved keep-both-sides — that undoes #790's migration. #710, #777 and #756 all forked at or before
`e7a47b73`; #710 and #756 resolved correctly by inserting at byte-order position.

## Guard-file sequence (strict, one at a time)

`#761` ✅ → `#774` ✅ → `#777` (PR #799, rebasing) → `#781` → `#788` → `#803`.
**All blocked on #800 for actual effect.** #781 and #788 compound: #781's spurious refusals train
callers toward `\git`, which gets no unpushed check at all.

**Why #781 was never caught**: every fixture uses `--no-track`, so `@{u}` is unset and tests only
exercise the fallback path. The defective branch is structurally unreachable from current fixtures —
added as AC7, because the natural way to write that test reproduces the blind spot.
**It fired five times today** (`wt-757`, `wt-775`, `wt-743`, `wt-710`, `wt-756`), each released by
correcting the upstream config so the guard got a true answer.

## Open PRs

| PR | Issue | State |
|---|---|---|
| #810 | #784 | `MERGEABLE` @ `5e23dd17`. `V-SEC-01` traversal bypass found by orchestrator probe and FIXED; re-verified with an 18-case adversarial probe + end-to-end `carryManifest` runs. **Never reviewed** — `review-784` in security mode now. |
| #812 | #782 | `MERGEABLE` @ `ff4778a2`, verify 80/80. **Never reviewed** — `review-782` running. |

## Worktree hygiene

Released cleanly this turn: `wt-760`, `wt-752`, `wt-754`, `wt-757`, `wt-775`, `wt-743`, `wt-710`,
`wt-756`, `wt-777`, `wt-782`. **Ten of ten. The guard was never forced.**

**Three orphaned scratch worktrees remain** under the session scratchpad (`pr790-check`,
`wt-756-postfix`, `wt-756-premerge`), left by review-agent probes. Removal is refused by the **stale**
installed guard (#800) even though their HEADs are reachable from `origin/main`. Deliberately not
forced — inert directories are not worth setting a precedent of forcing past a data-loss guard.

## Next, in order

1. Land **#810** (#784) and **#812** (#782) once their reviews return — both need findings ledgered
   AND a review artifact promoted before merge. Do not skip step 2.5; three consecutive PRs needed it.
2. **#800** (now P72) before any further guard work. Research is done — the plugin cache is version-keyed,
   so AC3 is the mechanism, not a policy. Only AC2 (detectability without a CI-blind check) is open.
3. **#804** (P72, Design Track) — two harness remedies already rejected with reasons; cite, don't re-derive.
4. **#788**, then **#803** — both inert until #800.
5. `#711` touches `facts.ts`/`blackhole-vcodes.md`; expect a rebase.

## Ledger open (below the Pareto gate, kept not dropped)

- `F-00363` V-TEST-05 — `rm-no-preserve-root` unreachable for its canonical form (Priority 27).
- `F-00369` V-INT-03 — duplicate local `runGit` in `hooks-validate-bash.test.ts` (out of scope, ruled).
- `F-00370` V-TEST-05 — **Bun 1.3.14 trap**: `spawnSync` without an explicit `env` ignores live
  `process.env` mutations, so env-sandboxing a subprocess silently has no effect.

## Worker-return truncation

Fourteen returns this turn truncated mid-structure and had to be re-requested via `SendMessage`.
Mitigation now in every brief: **JSON first, compact, prose after.** A finding held only as prose
cannot be recorded in ledger shape — under never-drop that is a loss risk, not a formatting nit.
