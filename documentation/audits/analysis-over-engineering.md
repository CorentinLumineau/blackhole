---
type: analysis
skill: x-analyze
summary: "Over-engineering audit (2026-12-25): 26 findings, 25 survive a defence pass; re-checked 2026-12-28; hunts file most of the backlog, prose runs the merge, two usage gates overlap, and build output is committed"
created: 2026-12-25
last_updated: 2026-12-29
target: "blackhole repository, structure and process"
status: current
review_trigger: "when #2734 is decided or the removals unlocked by #4048 land"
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

Resolved on 2026-12-29 from recorded decisions and standing rules ([issue #4048](https://github.com/CorentinLumineau/blackhole/issues/4048)); only `#2734` (committed plan files) stays open separately.

| # | Ruling / ADR | Question | Answer (2026-12-29) | Basis | Action / Issue(s) |
|---|---|---|---|---|---|
| — | Hunt setting | Automatic hunts on this repository? | **No** (answered 2026-12-28) | Active owner ruling **R-009** (`kaizen.trigger: manual`) | Done |
| — | R-001 | Reviews as committed files vs PR comment? Open: must every plan stay a committed file? | **Reviews: PR comment only** (answered 2026-12-28); **Plans: tracked in `#2734`** | **R-001** applied disposition (2026-12-28, [PR #3916](https://github.com/CorentinLumineau/blackhole/pull/3916#issuecomment-8154131245)) | Reviews: `#4042`; Plans: `#2734` |
| 1 | R-005, ADR-051 | Must stacking apply where pull requests merge immediately? | **Yes — keep as is** | Active owner ruling **R-005** (`stacking-is-the-only-behavior`) and **ADR-051** (D10 / AC 5) require stacking in every `merge_mode` with no opt-out; `V-RULE-01` blocks any diff adding a toggle or removing the overlap gate. | Keep as is |
| 2 | R-006, ADR-052 | Do you still want the published status page? | **No — drop hosted publication, keep static `--html`** | **R-006** binds dashboard content, layout, and visual design, already satisfied by static `--html` (`scripts/lib/campaign-status/html.ts`). **ADR-052** binds the single-source `StatusReport` state homes (kept). Hosted `ArtifactData` publication (`--db-batch`/`--data`, `data.ts`, `status-probe.ts`, `templates/status-dashboard/`, `status-artifact.json`) is off in every config checked and is not required by R-006. | [#4064](https://github.com/CorentinLumineau/blackhole/issues/4064) |
| 3 | ADR-053, ADR-135 | Is proof for every V-code still the goal, given the backlog? | **No — keep only the e2e ratchet (`V-E2E-01`)** | **ADR-053** (2026-12-23 owner amendment) made the e2e release gate report-only while keeping `V-E2E-01` (shrink-only ratchet) blocking on PRs (burn-down in `#2596` / `#2689` / `#1244`). **ADR-135** added a duplicate ledger (`V-EVAL-01..03`, 83 pending rows of 150; `eval:lock write` edited 43 times in 30 days with zero model runs) that proves no prompt behaviour offline (`V-UNFALSIFIABLE-01`). | [#4065](https://github.com/CorentinLumineau/blackhole/issues/4065) (plus existing `#4044` for `trace-mutator.ts`) |
| 4 | ADR-009, ADR-038, ADR-060, ADR-063, ADR-144 | May installs read a release ref instead of the default branch? | **No — keep installs on the default branch (`main`)** | **ADR-060** D4 & **ADR-063** M10 bind Claude Code marketplace `autoUpdate` to the versioned commit on `main`; **ADR-144** D2 keeps `skills.sh`, whose CLI (`npx skills add CorentinLumineau/blackhole --skill blackhole -y`) reads the default branch with no `@ref` support (`README.md`); **ADR-009** (`"./plugins/blackhole-claude"`), **ADR-038** D4 (zero-build-step fresh clone), and `scripts/cloud-agent-plugins.sh` all resolve `main`; **ADR-144** explicitly rejected release-time-only generation. | Keep as is |
| 5 | Windows support (`verify.yml`, `#1755`) | Must a Windows checkout work without symlinks? | **Yes — keep three script copies** | `Protocol Conformance (windows-latest)` is a required CI check (`.github/workflows/verify.yml`) running `bun run build && bun run verify` without `core.symlinks=true`; `PlatformAdapter` (`scripts/lib/platform-adapter.ts:135`) declares `symlinksByDefault: false` on Windows, `supportsSymlinks()` is `false` on standard Windows checkouts, and `README.md` documents symlink-free Windows installs (Junction/copy). Tracked git symlinks check out as plain text files without Developer Mode. | Keep as is |
| 6 | ADR-063, ADR-072, ADR-140, ADR-143, ADR-148, R-002, R-008 | May config keys that nobody sets be retired one by one (37 of 99 on 2026-12-25)? | **Yes — retire never-set tuning and note keys by group via `retired-config-keys.json`** | Follows established non-breaking migration precedent (`#1840`, `#1949`, `#2047`, `#2050`, `#2055`, `#2086`, `#2355`; `scripts/config-migrate.ts` + `D-CONFIG-03`). Preserves every active-ruling and consumer-contract key (`merge_mode` R-002, `release.*` ADR-063 M11 / ADR-072 / R-008, `scaling.{floor,cap}` ADR-140, `usage_budget` lines ADR-148, forge/scope/CI/PR-sizing contracts). Pace-gate keys (`resource_policy.pace.{baseline_path,stop_pct}`) are already covered by `#4037` (ADR-148). | [#4066](https://github.com/CorentinLumineau/blackhole/issues/4066) (`agent_wait.*`), [#4062](https://github.com/CorentinLumineau/blackhole/issues/4062) (`scaling.mb_per_worker`, `autonomy.scope`), [#4063](https://github.com/CorentinLumineau/blackhole/issues/4063) (`usage_budget.rates.*`); plus existing `#4037` (pace-gate keys) and `#4064` (hosted status-page publication) |
