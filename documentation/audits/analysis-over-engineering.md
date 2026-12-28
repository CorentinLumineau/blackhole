---
type: analysis
skill: x-analyze
summary: "Over-engineering audit (2026-12-25): 26 findings, 25 survive a defence pass; re-checked 2026-12-28; hunts file most of the backlog, prose runs the merge, two usage gates overlap, and build output is committed"
created: 2026-12-25
last_updated: 2026-12-28
target: "blackhole repository, structure and process"
status: current
review_trigger: "when the owner rules on the questions below"
---

# Over-engineering audit

**Verdict**: the core is sound and the excess is concentrated. Most of it comes from one habit: adding is
automatic, while removing needs the owner. Stop the growth first, then delete, then redesign.

## Method and limits

Five read-only lenses (generated copies, prompt surface, scripts, verification, process output) produced 26
findings. A second agent then argued for keeping each one, checking citations, ADRs and owner rulings:

| Result | Count | Meaning |
|---|---|---|
| Confirmed, narrower than first claimed | 12 | Real; the text below uses the corrected claim |
| Needs an owner decision | 13 | Real cost, but a ruling or accepted ADR requires the current design |
| Refuted | 1 | Native GitHub stack support stays |

**Re-checked on 2026-12-28** at `d784c5432`, 251 commits after the audit. Findings 1 to 4, 6 and 8, the small defects
and the dated item carry new figures; the other rows keep their 2026-12-25 measurements.

Claims marked ✔ were re-run by hand after the agents finished. Tests and checks were sampled, not all read.
No session transcripts were measured, so prompt sizes are upper bounds from following links. Nothing was changed.

## Root causes

1. **Agents file much of their own backlog.** 934 issues were opened in 30 days and 920 closed ✔. In the newest 300,
   110 are titled `[Kaizen]` ✔ and 7 point to an owner request (text match, approximate). Since then
   the share rose: 313 of the 358 issues opened from 2026-12-25 to 2026-12-28 are `[Kaizen]` ✔, all but a few of them about
   this repository's own scripts and checks. A 30-issue sample judged 14 worthwhile, 6 marginal and 10 machinery about
   machinery; hunts did worse (3 of 9 worthwhile) than the rest (11 of 20).
2. **Control flow lives in prose.** The model runs the merge and spawn sequences by hand from long playbooks, so
   each incident adds a paragraph.
3. **Each incident becomes a permanent guard**, and the guard then gets its own test, baseline or hash lock.
4. **Everything derived is committed**: build output, review renders and the index, each with its own sync machinery.

## Ranked findings

| # | Finding | Measured cost | Action | Effort | Needs |
|---|---|---|---|---|---|
| 1 | Hunts refill the backlog faster than anything else | 313 new `[Kaizen]` issues from 2026-12-25 to 2026-12-28 ✔; `max_waves` applies per kind and a new campaign resets it, so there is no cap over time. Narrowing hunts to bugs on 2026-12-26 did not stop it: 63 and 50 issues on the next two days | Stop hunts on this repository, or add one cap per day across all campaigns | S | Done 2026-12-28: stopped (R-009), `kaizen.trigger` is `manual` |
| 2 | Landing a PR is a 19-step program in prose | `phase-loop.md` and `merge-gate.md`, 112 KB together, 81 edits in 30 days ✔. `merge-check.ts` (#3580) now answers part of it read-only, and itself lists 17 conditions it does not check | Grow it into one `land` command; prose keeps only the judgment cases | XL | Designed: ADR-147. Shadow run first |
| 3 | Two usage gates read the same windows | About 1,390 lines in seven files ✔; the pace gate can throttle or stop when the budget gate allows more, but in 73 logged rounds that happened once and it never stopped one ✔ (a round that spawned nothing may not be logged) | One gate, one stop line per window; drop day and session compartments. A simplification, not a fault to fix | L | Designed: ADR-148 |
| 4 | A rendered review file per PR | 364 files, 175 with no finding ✔. `pr-lint` stopped requiring them and the verdict is now a PR comment (#3578, #3579), but the merge procedure still orders the promotion and the second CI wait. Only 11 of the 251 later commits added one ✔ | Remove the promotion step, its check and the second wait | M | R-001 text amendment, ADR-021 D3 |
| 5 | Spawning a wave carries JSON by hand between CLIs | 6 to 10 calls per round | One `spawn-round` command, after #3 | L | None |
| 6 | The script closure is committed three times | 457 files and 70,353 lines per copy ✔, up from 397 files on 2026-12-25 | Symlink the Antigravity copy; have the Cursor install copy the closure | M | Windows support choice |
| 7 | Build output is committed on every PR | About 369k generated lines; more than half are script copies, so compare with `scripts/` as well as `src/` | Build at release into a separate ref | L | ADR-009, ADR-038 |
| 8 | The root index is 4.9 times its own ceiling | 989 rows against 200 ✔; most are plans or reviews | Leave plans and reviews out, or derive the index from frontmatter | S | R-001, ADR-031 for the first option |
| 9 | Config keys nobody sets | 37 of 99 documented keys unset in every config checked | Retire per key through the retired-key registry; many unset keys are live defaults, so check each | M | ADR-072, 063, 140, 143 |
| 10 | Published status page | About 330 lines of publication code plus a 28 KB reference; off in every config checked | Drop the publication path, keep the static `--html` file | M | R-006, ADR-052 |
| 11 | Offline eval gates cannot detect a prompt regression | `eval:lock write` clears the gate with no model run; the lock was edited 43 times in 30 days | Remove `trace-mutator.ts` now (only tests import it); decide the lock's future | M | ADR-135 for the rest |
| 12 | Two V-code proof ledgers, mostly exemptions | 83 pending rows in one; 149 baseline entries against 5 proven pairs in the other | Keep the shrink-only e2e ratchet, which blocks new codes without proof; retire the other ledger | M | ADR-053, ADR-135 |

Do not add these savings together. #7 contains most of #6, and #5 depends on #3.

## Small defects to fix now

None of these needs a ruling.

| Defect | Where |
|---|---|
| The optional pre-commit hook stages nothing. It names paths that do not exist, so `git add` fails as a whole and `\|\| true` hides it (git behaviour reproduced ✔). Low impact: the hook is opt-in and was not installed in the clone checked. Removing it may be simpler than fixing it | `scripts/install-hook.sh:24` |
| `writeQueue` validates and renames without `installStateFile`, so it skips the snapshot and the stale-state refusal ✔ | `scripts/lib/stack-repair/context.ts:19` |
| The first `kaizen.trigger` sentence is garbled, so the rule for `manual` cannot be read from it ✔ | `phase-loop.md:422-424` |

**Withdrawn on re-check**: the build check does not miss `references/`, because no such root folder is built. Dissolving a native
stack with `DELETE` is deliberate: the script re-reads membership and never trusts the call's own answer.

**The 2026-12-30 deadline is gone** ✔. #3578 removed the check from `pr-lint`, and the owner answered on 2026-12-28 that a pull
request comment is enough ([R-001](https://github.com/CorentinLumineau/blackhole/pull/3916#issuecomment-8154131245)).

## Smaller findings

| Finding | Corrected claim |
|---|---|
| Maintainer-only trees | `.agents/build` and the `.claude` agent and skill copies are removal candidates. `.claude/rules` is live |
| Root `skills/blackhole/` | A second copy of the references, about 16k lines; root agents cite it, so repoint them first |
| Dormant modes | `gated-batch`, incident mode and others are never enabled; moving them out of hot-path files needs no ruling |
| Prompt size gate counts lines | 40 lines exceed 1,000 characters; add a byte report per role |
| V-code table | Separate this repo's own lint codes. "Never fired" does not prove a code is dead, because CI-enforced codes never reach the ledger |
| Sentence-matching checks | About 20 check files pin wording; sort them into contract, safety and wording before deleting |
| Live eval tier | The committed attestation is for 1.13.0, eight minor releases old |
| Repeated Verify | `verify.runner.test.ts` triggers a second full build and verify |
| State merge | Collision-free ids remove the renumbering code; a storage rewrite is not justified |
| Bookkeeping fixes | About 97 of 412 fix commits; measure real concurrent use before redesigning |
| Mandatory stacking | R-005 requires it in every merge mode |
| Improvement loops | 891 lines for one counter, which rose from 147 to 163; a baseline ratchet would do |
| Plans for one-line fixes | R-001 and ADR-021 require them |

## What earns its place

- Hunts as an opt-in: they ship disabled, verify before filing, deduplicate, and found real defects in the sample.
- End-to-end scenarios against the fake forge: they run the real scripts.
- State-write guards and snapshots: they answer a real loss of queue data.
- The merge checks themselves. Only their home in prose is wrong.
- Path containment in `carry-staged-artifacts.ts`: its paths come from model output.
- The hook-guard series (ADR-029, 040 to 047) was over-built, and ADR-065 already removed it. It is the model for the rest.

## Order of work

1. Lower the hunt volume (#1). Freeze new keys, modes and checks unless each replaces one.
2. Fix the small defects and finish #4: remove the promotion step that `pr-lint` no longer asks for.
3. Take the owner questions in one sitting.
4. Delete what was approved, one PR per deletion with its ADR amendment.
5. Merge the usage gates (#3), then build `spawn-round` (#5).
6. Build `land` in shadow beside the prose (#2), then cut the prose.

## Owner questions

| Ruling | Question |
|---|---|
| Hunt setting | Answered 2026-12-28: no automatic hunts on this repository (R-009) |
| R-001 | Reviews: [answered 2026-12-28](https://github.com/CorentinLumineau/blackhole/pull/3916#issuecomment-8154131245) and recorded in the rulings ledger. Open: must every plan stay a committed file? |
| R-005 | Must stacking apply where PRs merge immediately? |
| R-006 | Do you still want the published status page? |
| ADR-053, ADR-135 | Is full V-code proof coverage still the goal, given the backlog? |
| ADR-009, ADR-038 | May installs read a release ref instead of the default branch? |
