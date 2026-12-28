---
type: plan
summary: "over-engineering-reduction M1 plan: land.ts as a read-only dry run of the 13 gates of ADR-147, and a shadow log that compares its answer with today's merge procedure and computes the exit condition for M5"
status: current
review_trigger: "when M1 lands, or when ADR-147 or the merge protocol changes"
created: 2026-12-28
last_updated: 2026-12-28
plan_base_commit: d327d7771
related:
  - documentation/milestones/_active/over-engineering-reduction/README.md
  - documentation/milestones/_active/over-engineering-reduction/discovery.md
  - documentation/decisions/ADR-147-one-land-command.md
---

# M1: land command, dry run and shadow

Track: standard. Builds ADR-147 implementation steps 1 and 2 only.

## Goal

1. `bun run scripts/land.ts --pr <N>` runs every gate, prints one JSON answer and merges nothing.
2. The orchestrator logs that answer beside its own at each landing and each stop. One command says whether the exit condition
   for M5 is met: 30 landings in a row, no `merge` where the procedure stopped, every other difference explained.

## Not goals

- No `--apply`, no `--resume`, no merge call. No write to `queue.json`, labels or comments.
- No new Gitea or GitLab reader (M4). No edit of `merge-gate.md` or `merge-train.ts` (#3239 edits both).
- No change to `merge-check.ts`. ADR-147 step 6 removes it.
- The merge train and `leave-open` are not shadowed: the first has its own merge path until M6, the second never merges.

## Decisions

| Question | Decision | Why |
|----------|----------|-----|
| Several gates fail | All gates run and all are listed. `answer` and `gate` are the **first** that did not pass, in ADR order | The procedure stops at its first failing step, so the two compare directly. The owner is not asked about risk (gate 13) on a head that must still change |
| A gate throws or cannot read | That gate answers `wait`, code `unreadable`. If the pull request itself cannot be read, `land` answers `wait` and stops there | ADR-147 § 2: never `pass` |
| Closed or draft pull request | Checked before the gates: closed is `refuse`, draft is `wait` | The ADR gate table has no row for it |
| Head moves during the run | One head is read first. If the open-PR snapshot shows another head: `wait`, code `head-moved` | No extra call |
| Exit codes | `0` = `merge`, `1` = any other answer, `2` = bad flags or config | Same as `merge-check.ts`; the JSON names the rest |
| Where the log is written | In a second, temporary script, `land-shadow.ts`, that calls the engine in process | `land.ts` stays read-only. M5 deletes one script and one sentence |

Answer shape (`command` is present only on a `delegate` that has one):

```json
{ "pr": 12, "head": "<sha>", "base": "main", "mode": "immediate", "issues": [7], "answer": "wait", "gate": "ci", "reason": "2 checks pending",
  "gates": [{ "gate": "hold", "answer": "pass" }, { "gate": "ci", "answer": "wait", "code": "ci-pending", "reason": "2 checks pending" }] }
```

## Gate map

Paths are under `scripts/`. Every function was read in source at the base commit.

| # | Gate | Reuse | Missing or special | Mapping |
|---|------|-------|--------------------|---------|
| 1 | Hold, order, batch | `prHolds(queue, decisions, open, config, {loops, lane})` `lib/pr-drain.ts:69`; `mergeNextOrder(issues, ciFixIssues)` `lib/merge-next.ts:172`; `trunkFixIssues` `:50` | Call `prHolds` with `merge_mode: immediate`, for owner holds only. It misses part of the batch wait: in `gated-batch`, also wait while any issue in scope that is not merged or closed has no `LGTM` | held → `hold`; `running`, an issue in `cycles`, a `blocker` that does not start with `none`, or the batch wait → `wait`. Skipped in `leave-open` |
| 2 | Review, BLOCK rows, independence | `prReviewOf(entries)` `lib/campaign-status/queue.ts:71`; `promotionGap` `lib/merge-gate/review-independence.ts:50`; `findAuthorClosedWithoutRecheck` `:25` | Add a small filter for open BLOCK rows: the row names this pull request, or one of its issues | only `approved` passes; changes requested or a BLOCK row → `delegate`; `rethink` → `hold`; no review, one of another head with a gap, or a missing recheck → `wait` |
| 3 | External verdict | `pr_facts.verdict` and `verdict_read.head` `lib/campaign-status/types.ts:316-329` | Not `reviewVerdict`, see corrections | refusal on this head → `delegate`; refusal label on the fresh read, not dated for this head → `wait`; else `pass` |
| 4 | Stack, overlap | `buildOpenPrSnapshot(io)` `lib/open-pr-snapshot.ts:160`; `adapterSnapshotIo` `:239`; `pickParent` `lib/stack-overlap.ts:308`; `verifiedPrMergeTree` `lib/stack-overlap.ts:248`; `olderOnly` `lib/stack-lifecycle.ts:72` | Read the `kind`, not an exit code | `stack` → `delegate`; `unstackable` → `hold`; `unknown`, `defer` → `wait`; `none`, `keep` → `pass` |
| 5 | Mergeable | `adapter.prView(n).mergeable` `lib/forge-adapter/types.ts:59` | None | `false` → `delegate`; `null` → `wait` |
| 6 | Child tips, merge method | `findStackedChildren` `lib/stack-repair/plan.ts:89`; `deriveParentTips` `:133`; `planRepair` `:160`; `readRepoMergeSettings` `lib/forge-adapter/merge-settings.ts` | None | refusal, or unreadable merge settings with open children → `wait` |
| 7 | Base, native stack | `assertPreMergeBase` `lib/merge-gate/merge-base.ts:15`; `evaluateGuard(action, pr, snapshot)` `native-stack.ts:19` | Shares the snapshot of gate 4 | wrong base or not the bottom → `refuse`; unreadable → `wait` |
| 8 | CI on the head | `adapter.prChecks(n)`; `ciVerdict(checks, opts)` `lib/merge-gate/ci-verdict.ts:208`; config readers `lib/merge-gate/merge-ready-config.ts:27-79`; `prReadiness` `lib/merge-gate/pr-readiness.ts:138` when `gate_workflow` is set | `ciVerdict` always runs, `prReadiness` in addition: it does not know `required_checks`. It is GitHub only: elsewhere with `gate_workflow` set → `wait`. Read the pull request again after the checks; another head → `wait`, `head-moved` | red → `delegate`; pending, no check, or another blocking reason → `wait` |
| 9 | Target tip (`gated-batch`) | `evaluateTargetHealth(query, reader)` `lib/merge-gate/merge-train-target.ts:69`; `targetHealthBlock` `:15` | GitHub readers only `lib/forge-adapter/github-rest.ts:421,438` | blocked or no reader → `wait` |
| 10 | Staged files | `sweepStaged` `lib/staged-promotion-sweep.ts:121`; `evaluatePreMergeStagedGate` `:77`; `createGitTargetReader` `staged-promotion-sweep.ts:37` | The input is built inside the CLI `main()` `:125-172`: extract it. Its ref is the gated head, not the target branch | not ok → `delegate`; `docs_governance` off → `pass` |
| 11 | Issue link | `closedIssues(body)` `lib/campaign-status/merged.ts:19`; `namedIssues` `lib/group-closes.ts:16` | None | a member not linked → `delegate` |
| 12 | Lane claim | `gitClaimStore(repo).read` `lib/claim-ref.ts:240`; `standingOf` `:110`; `claimHolder` `:91` | `checkClaim` `:197` pushes: do not call it. Use `standingOf(store.read([n]).get(n)?.record ?? null, me, now)` | `held` by another → `refuse`; `expired` or a failed read → `wait`; `mine`, `free`, no store → `pass` |
| 13 | Merge risk | `classifyMergeRisk` `lib/merge-gate/merge-risk.ts:191`; `filesFromNameStatus` `lib/merge-gate/git-diff-parse.ts:27`; `patchesFromUnifiedDiff` `:122`; `mergeQuestion` `lib/merge-gate/merge-approval.ts:40`; `mergeRefusal` `:49`; `questionOf` `lib/concept-approval.ts:51`; `readReleaseContract` `lib/version-bump-model.ts`; `filesWithoutPatch` | Pass `headRef`, `headIsFork`, `versionBump` and `holdPaths`. Find the owner's row by its question. A recorded yes for this head also hides this pull request's `needs-chef` label and note from gate 1 | risky without a yes → `hold`; empty, unreadable or cut diff → `wait` |

**Gitea and GitLab.** Gates 2, 3, 11 and 12 use local files or git. Gates 5 and 8 work through the adapter. Gate 9 answers `wait`.
On GitLab gate 4 always answers `wait`: `prFiles` throws `not-supported` (`lib/forge-adapter/gitlab.ts:236`). So `land` never says
`merge` on GitLab in M1.

### Forge calls per run (GitHub REST)

| Read | Calls | When |
|------|-------|------|
| Open pull requests | 1 per 100 | Always, shared by gates 1, 4 and 7. Gate 1 gets the raw rows: the snapshot drops labels |
| The pull request | 1 | Always |
| Checks | 4: the pull request again, check runs, statuses, workflow runs (`lib/forge-adapter/github.ts:353`, `github-rest.ts:554`) | Always |
| Native stacks | 1 | Only when recorded as available |
| `prReadiness` | 4 to 6 | Only with `gate_workflow` |
| Target tip | 4 or more | Only `gated-batch` |
| Children, merge settings | About 1 per child, plus 1 | Only with open children |

A plain landing costs about 6 calls. `record` runs every gate each time, because skipping a run could miss the moment `land` turns to
`merge` while the procedure still stops. Ten held pull requests cost about 60 calls per turn, out of 5,000 per hour.

## Shadow design

The orchestrator runs `record` when the procedure has its answer: right before the merge call, or at a stop. Running it at step 0
would compare two different moments, because CI is still running then.

| Item | Decision |
|------|----------|
| Commands | `land-shadow.ts record --pr <N> --at <merge or step> --campaign-dir <dir> --repo-root <dir> [--stacked-into <branch>]`, `report --campaign-dir <dir>`, `explain --row <id> --reason <text> --campaign-dir <dir>` |
| File | `.blackhole/land-shadow.jsonl`, one appended line per row, never rewritten or capped. M5 deletes it |
| When a row is written | When the head, step, answer or a gate answer differs from the last row of that pull request. A long hold is one row |
| Machines without a lasting disk | Added to `MACHINE_FILES` (`lib/state-branch.ts:42`): the log stays on its machine. The evidence must come from a campaign with a lasting disk, so no merge of two logs is needed |
| Row | `ts, id, pr, head, at, answer, gate, gates (name, answer, code), forge, mode`. `explain` appends `{ts, explains, reason}` |
| A landing | A `merge` event in `decisions.jsonl` (`readDecisionEvents`, `lib/decision-events.ts:253`) whose queue entry has `merged_by: blackhole`. One per pull request, the first event. Its row is the newest one before the event |
| Several campaigns | Each has its own log. One campaign's `report` must exit 0, and no other may show an `unsafe` row |
| Failure of the shadow | `record` always exits 0, except 2 for bad flags. A crash is logged as `wait`, code `unreadable`. It can never stop a landing |

| Class in `report` | Rule | Effect |
|-------------------|------|--------|
| `agree` | Both said the same | A landing counts |
| `stricter` | The pull request landed, `land` did not say `merge` | Counts once explained |
| `unsafe` | The procedure stopped at a step that has a gate, `land` said `merge` | Restarts the streak. Cannot be explained away |
| `dropped` | The same, at a step that ADR-147 removes: 1, the promotion part of 2.5, and 3 | Needs an explanation. The owner accepted dropping these steps |
| `masked` | The procedure stopped at step S and the gate for S passed, but another gate did not | Needs an explanation: it would be `unsafe` on another day |
| `blind` | A landing with no `--at merge` row, or an `unreadable` one | Not evidence: it neither counts nor restarts. `report` prints how many |

Step to gate: 0→1, 0.4→4, 0.5→5, 0.6→3, 0.7→6, 0.8→7, 2→8, 2.5 independence→2, 2.6→10, 2.7→8, 4→12 or 13, `tip`→9.
`report` prints the streak, the stops seen and the open differences. Exit 0 = condition met, 1 = not met, 2 = usage. Exit 0 also
needs at least one readable stop since the oldest counted landing: without a stop, nothing tested the unsafe case.

**Prose added: 1 line net.** One sentence joins the last line of step 0 in `phase-loop.md` (line 66), because § Merge protocol is
at its cap of 267 lines (`lib/build/content-gate-facts.ts:37`). One table row goes to `blackhole-state.md` (513 of 606 lines).

### Known differences from today's procedure

The review of pull request A found these. Each shows as `stricter` in the log. Decide each one before M5.

| Case | `land` | Today | To do |
|------|--------|-------|-------|
| Stacked merge into the parent, with no `merge_after` on it | waits (gate 1) | merges | T5: add `stackedInto` to the input. When it is the parent's branch, ignore the stack edge and a `depends_on` that names the parent. Holds and `merge_after` still count |
| Review carried over by a stack repair | waits (gate 2) | keeps the verdict | Before M5: write the new head into `last_review.head_sha` together with the note |
| External approval with no campaign review | waits (gate 2) | the scheduler merges; the written procedure asks for a campaign review, and `gated-batch` waits | Before M5: the scheduler plans a review for it. Accepting the label instead is the owner's decision |
| Refusal label older than the head | waits (gate 3) | merges on GitHub; a Gitea or GitLab label has no date, so it stops there too | Decide before M5 |
| Unrelated CI fix ahead, open `depends_on`, `blocked` for another reason | waits (gate 1) | merges, except an entry blocked on a trunk fix, another lane or another session, for which the scheduler plans no merge | Decide before M5 which of them stay merge conditions |

T5 also tests that the composed list holds every gate of `GATE_ORDER`, without `hold` in `leave-open` and without `target` outside
`gated-batch`: the engine answers `merge` for whatever list it is given.

## Codebase Conventions

| Touchpoint | Pattern to follow | Source | V-code |
|------------|-------------------|--------|--------|
| CLI | `USAGE` text, exported `main`, injected deps, `import.meta.main` guard | `scripts/merge-check.ts:15` | V-INT-01 |
| Flags | `parseFlags`, `unknownFlagKeys` | `scripts/lib/argv-flags.ts` | V-ARGV-01 |
| Failed read | `attempt()` turns a throw into a value; never a pass | `scripts/lib/merge-gate/merge-check.ts:55` | V-INT-01 |
| Forge access | `adapterForCampaign`, never a CLI spawn | `scripts/lib/forge-adapter/for-campaign.ts:14` | V-FORGE-01 |
| JSON lines | `readJsonl`; the shadow log appends and is never capped | `scripts/lib/fs.ts:76` | V-JSONWRITE-01 |
| Script importing a script | Allowed when the target has the `import.meta.main` guard | `scripts/backlog-hygiene.ts:37` | V-INT-02 |
| Tests | `<name>.test.ts` beside the source, temp dirs through `makeTempDir` | `scripts/lib/fs.ts:36` | V-INT-01 |
| Playbook call | Must match the usage text; bare `scripts/<name>.ts` path | `scripts/lib/script-usage-parse.ts:177` | V-SCRIPTCALL-01, V-INVOKE-01 |

## Tasks

Each test is written first and seen failing.

### T1. Engine
Files: new `scripts/lib/land/evaluate.ts` and its test. Depends on: nothing.
- Failing test first: two gates fail (`ci`, then `risk`) → `answer` is that of `ci`, and both are listed.
- Accept: a throwing gate gives `wait`, code `unreadable`; all pass gives `merge`; closed gives `refuse` and draft gives `wait` with no gate run; an unread pull request gives `wait`.

### T2. One small extraction
Files: `scripts/staged-promotion-sweep.ts`, `scripts/lib/staged-promotion-sweep.ts`, and their tests. Depends on: nothing.
- The staged-sweep input loader moves out of `main()`.
- Failing test first: the loader returns the manifests and queue rows of one issue from a temp campaign folder.
- Accept: existing tests pass unchanged; the CLI keeps its stdout and exit codes.

### T3. Gates from local state: 1, 2, 3, 10, 11, 12, 13
Files: new `scripts/lib/land/gates-local.ts` and its test. Depends on: T1, T2.
- Failing test first: two queue entries share the pull request, one has `merge_hold` → `hold`.
- Accept: one test per answer in the mapping column; a `merge_after` predecessor with an open, moving pull request → `wait`; a batch wait → `wait`, not `hold`; a recorded yes for another head → `hold`; a ledger that does not parse → `wait`; two pull requests that wait on each other → `wait`; an unapproved sibling while this one is `awaiting-ci` → `wait`; the CI-fix pull request itself passes gate 1; a `needs-chef` label that only the forge has → `hold`; a `release.hold_paths` file → `hold`; a file with no patch → `wait`; the head branch and the fork flag reach `classifyMergeRisk`; an own claim passes and an expired one waits, both with **zero** store writes.

### T4. Gates from the forge and git: 4 to 9
Files: new `scripts/lib/land/gates-forge.ts` and its test. Depends on: T1.
- Failing test first: `pickParent` returns `unstackable` → `hold`.
- Accept: one test per answer in the mapping column; no check ran → `wait`; an adapter whose `prFiles` throws → `wait`; a stale owner approval with `gate_workflow` set → `wait`; gate 9 is absent in `immediate`; `defer` → `wait`; a pull request ref that differs from the snapshot head gives `wait`; a push during the checks → `head-moved`.

### T5. Command
Files: new `scripts/land.ts` and its test; `e2e/scenarios/cli-refusals/scenario.json` and `golden/trace.json`; build output. Depends on: T3, T4.
- Flags: `--pr <N> [--campaign-dir <dir>] [--repo-root <dir>] [--stacked-into <branch>]`.
- Failing test first: with a fake adapter that throws on every write method, a full run ends with `merge` and no throw.
- Accept: exit 0, 1 and 2 are each tested; `prList` is called once per run; `queue.json` is byte-identical after a run; another head in the snapshot → code `head-moved`; `--pr 0` exits 2 in the e2e scenario.

### T6. Shadow log and report
Files: new `scripts/lib/land-shadow.ts`, `scripts/land-shadow.ts`, their tests; `scripts/lib/state-branch.ts`; the same two e2e files. Depends on: T5.
- Failing test first: 30 agreeing landings, then one `unsafe` row → streak 0, exit 1.
- Accept: one test per class; 30 agreeing landings and one readable stop → exit 0; the same without a stop → exit 1; 29 → exit 1; 30 landings that are all `blind` → streak 0, exit 1; two merge events of one pull request count once; `--stacked-into` its parent does not give `refuse`; from another folder, the row still lands in `--campaign-dir`; an unexplained `masked` row → exit 1; `explain` on an `unsafe` row exits 2; the same result twice → one row, another answer → a second row; a torn line is skipped; an unknown `--at` exits 2; `leave-open` writes nothing; a throwing engine still exits 0 and writes a `wait` row.

### T7. Wire it in
Files: `src/references/phase-loop.md` line 66, `src/references/blackhole-state.md` § Paths, `scripts/stack-docs-contract.test.ts`; build output. Depends on: T6.
- Sentence: "Each time this protocol, step 0 included, leaves a pull request unmerged for now (a STOP, a refused merge, a red CI, a hand-off to a worker), and right before the merge call of step 4, run `bun run scripts/land-shadow.ts record --pr <n> --at <merge or step> --campaign-dir <abs .blackhole> --repo-root <abs>` (with `--stacked-into <branch>` when step 0.8 passed it): it only logs, and its output never changes this protocol (ADR-147)."
- Failing test first: `stack-docs-contract.test.ts` asserts that § Merge protocol names `land-shadow.ts record`.
- Accept: § Merge protocol is still 267 lines; `verify` reports no V-SCRIPTCALL-01, V-INVOKE-01 or V-CONTENTGATE-01; `bun run build` leaves no diff; `blackhole-state.md:78` names the log as machine-local.

## Pull requests and execution

| PR | Order, one worktree, nothing in parallel | Estimate, without generated copies | Undo |
|----|------------------------------------------|------------------------------------|------|
| A | T1, T2, T3. Then a reviewer | About 900 lines | Revert. Nothing calls it |
| B, after A merged | T4, T5. Then a reviewer | About 900 lines | Revert. Nothing calls `land.ts` yet |
| C, after B merged | T6, T7. Then a reviewer | About 500 lines | Revert, and delete the log file. The merge procedure is untouched |

One pull request would be about 2,300 lines, half of them tests. This repository groups work up to 600 lines and 12 files, 1,200 and
24 at most (`scripts/lib/pr-sizing.ts:48-61`); no check enforces that on a pull request made by hand. **Three is the
recommendation**, as an exception to the README rule of one per milestone. The count starts only when campaigns run a plugin
version that contains PR C: a version cut and a plugin update come first.

## Repository obligations

| Obligation | Where | Action |
|------------|-------|--------|
| Every top-level script has an e2e step (V-E2E-01) | `scripts/lib/e2e/coverage.ts:178`, routes `:23` | One refusal step and golden row per script. The baseline does not grow |
| New source has a test beside it | `scripts/checks/new-file-test-pairing.check.ts` | Every new file above has one |
| Bundle | `scripts/lib/build/hardcoded-claude-root.test.ts:17` | A script named in prose ships with its imports, so PR C ships both. PR A and B ship nothing new |
| Generated copies | `bun run build` | Commit the output, never edit it by hand |

## Blast Radius

| Surface | Effect |
|---------|--------|
| `staged-promotion-sweep.ts` callers | Same output and exit codes: only the inside moves (T2) |
| `claim.ts`, `queue.json`, the ledger, labels, CI workflows | Not touched |
| Local git | The snapshot fetches into `refs/blackhole/pr/*` and may write its file cache, as `stack-parent.ts` does at every turn |

Safety fact, by command on 2026-12-28: `git ls-files 'scripts/land*' 'scripts/lib/land*'` prints nothing.

## Risks

| Risk | Level | Mitigation | Undo |
|------|-------|------------|------|
| The orchestrator forgets the call | Medium | `report` lists each landing without a row as `blind`. A forgotten **stop** stays invisible, so the stop count is printed | Revert PR C |
| `land` hides a miss behind another failing gate | Medium | Class `masked` | Revert PR C |
| A gate writes | Medium | T5 uses an adapter that throws on writes; T3 asserts zero claim writes | Revert PR B |
| Extra REST use | Low | One shared list per run | Revert PR C |

## Verification

CI on the pushed head is the evidence: full suite, `verify`, the e2e refusal scenario, build output in sync. Locally at most one
focused spec per change, for example `with-test-lock bun test scripts/lib/land/evaluate.test.ts`; a campaign worker runs none.

## Corrections made to ADR-147

Writing this plan showed nine places where ADR-147 did not match the code. They are corrected in § 3 and in the implementation order of
the ADR, dated 2026-12-28.

## Plan quality checklist

| Check | Result |
|-------|--------|
| 1. Acceptance criteria (blocking) | Pass: 7 of 7 tasks |
| 2 to 6. Files, dependencies, mitigations, measurable success, boundaries | Pass: files to modify were found by search; new files are marked new |
| 7. Stop conditions | Not needed: no HIGH risk, nothing merges |
| 8. Conventions and blast radius (blocking) | Pass: the safety fact was run by command |

A separate review found 20 problems in the first draft, three of which let `land` say `merge` where the procedure stops. All are corrected above.
