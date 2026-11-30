---
type: plan
summary: "ADR-063 release pipeline tracker: slice status and dependency order, plus slice 1b spec (wire the deterministic cut policy into release-cadence.ts, delete AI notes and the gh listing)"
status: current
review_trigger: "on issue-close #1535"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1535 (ADR-063 zero-token release pipeline, tracker)

## Objective
#1535 is the tracker for six ADR-063 slices; the issue is not implementable as one PR (`needs_split`), so this plan does two things: (1) fixes the slice order and the status of each against `origin/main` 9ddde441, and (2) specifies the one slice that is implementable now and not owner-gated, **slice 1b**: wire the merged deterministic policy core (`decideCut`, `nextCutVersion`, `parseFirstParentLog`, `evaluateFreshness`) into `scripts/release-cadence.ts`, and delete the AI-notes code, the `gh api .../pulls` listing and the old gate. The repo-wide goal: zero model tokens on the release path, cut decided from first-parent git history only.

### Slice status on origin/main (verified)
| Slice | State | Gate | Action |
|-------|-------|------|--------|
| 1a policy core (M2-M5, `release-policy --json`) | merged (#1604, #1620) | none | done |
| 2a trigger: `workflow_run` on Verify, cron backstop (M1) | merged (#1649) | owner (workflow) | done |
| **1b** wire policy into `release-cadence.ts`, delete AI notes, gh listing, old gate, add M8 state detection | not started | none | **this plan, implement now** |
| 2b workflow: atomic push, REST `gh release create --verify-tag`, M9 milestone close, drop Haiku install and `CLAUDE_CODE_OAUTH_TOKEN` env, post-publish in same run | not started | **owner** (`.github/workflows/release*.yml` are owner-gated files per ADR-063 per-repo table; acceptance needs one observed real cut) | child issue, stays blocked on owner |
| 3 docs: runbook, AGENTS.md, `/prj-create-release` shrink, ADR-060 pointers | not started | none, after 2b | child issue |
| 4 plugin-update signal (M10, `git ls-remote --tags`, status-page line) | not started | none | child issue, independent of 1b |
| 5 remove consumer impositions (audit rows 1-6, new V-code check) | not started | none | child issue, independent; overlaps open #1628 (move V-PLUGIN-01 bump to the cut) |
| 6 consumer release contract (`release` block in `.blackhole/config.json`, launch-gate discovery) | not started | none, after 5 | child issue |

Dependencies for wave ordering (no concurrency cap, only dependencies cap waves): wave 1 = {1b, 4, 5} in parallel; wave 2 = {6 after 5, 3 after 2b}; 2b waits on the owner step. Slices 4 and 5 touch disjoint files from 1b.

**Owner step (blocks only 2b, not 1b):** the owner reviews and merges the release-workflow PR and watches the first real atomic-push cut on `main`, then removes the `CLAUDE_CODE_OAUTH_TOKEN` repo secret. Nothing in this plan edits `.github/workflows/**`.

## Pareto
Gain 8, Effort 4 (slice 1b only), Priority = 8 x (11 - 4) = 56 (>= 30, proceed).

## Touch-Paths (slice 1b)
- `scripts/release-cadence.ts`
- `scripts/release-cadence.test.ts`
- `scripts/lib/release-cadence.ts`
- `scripts/lib/release-cadence.test.ts`
- `scripts/lib/release-policy.ts`
- `scripts/lib/release-policy.test.ts`
- `documentation/runbooks/release-cadence.md`

No `src/**` path is touched, so no generated dist tree changes and `bun run build` produces no diff. Out of scope and left byte-identical: `.github/workflows/release-cadence.yml`, `.github/workflows/release.yml` (owner-gated, slice 2b), `scripts/release.ts` (its `prepare` CLI and `tagRelease`/`pushRelease` are replaced in 2b, the atomic push needs the workflow).

## Documentation Impact
- `documentation/runbooks/release-cadence.md`: the "Optional Haiku release notes" section (line ~45) and the summary line that names optional Haiku notes become false once the code is gone; rewrite to "notes are deterministic, from first-parent commit subjects", keep the kill-switch and force-cut sections.
- `documentation/INDEX.md` row for that runbook: `summary` mirrors the frontmatter verbatim (repo convention, `V-DOC-GOV`).
- `AGENTS.md` line 61 still says "do not set `CLAUDE_CODE_OAUTH_TOKEN`": stays correct until the owner removes the secret; rewording belongs to slice 3.
- Search-before-write: no new `documentation/` file is created here.
- Docs-governance: the durable plan body is staged under `.blackhole/staged/1535/` (manifest entry `route: plan`).

## Critical Files
- `scripts/lib/release-policy.ts` (the M2-M5 core; `decideCut` fails closed, `CutInput` requires `freshness` and `isVerified`: the wiring must not weaken that)
- `scripts/release-cadence.ts` (the CI cut entry point)
- `.github/workflows/release-cadence.yml` (read-only here: its `run:` line invokes `bun run release-cadence --cut [--force]` and reads the `tag` output, so the CLI contract must not change)

## Codebase Conventions
- `scripts/lib/release-policy.ts` is the single home of cut policy constants (`RELEASE_THRESHOLD`, `RELEASE_MAX_AGE_MS`, `RELEASE_COOLDOWN_MS`, `SHIPPED_PATHS`, `IMMEDIATE_PATHS`). It re-exports `CADENCE_THRESHOLD` from `lib/release-cadence.ts` as `RELEASE_THRESHOLD` (interim two homes, #1535 comment 2). After the old gate is deleted, move the threshold constant into `release-policy.ts` and make `release-cadence.ts` import it from there; keep `CADENCE_THRESHOLD` exported only if `scripts/release-cadence.test.ts` or another consumer still imports it (grep first), else delete (V-INT-02, one home).
- Dependency injection: `ReleaseCadenceDeps` in `scripts/release-cadence.ts` carries every side effect (git, gh, fs) so tests run with fakes; new git reads (first-parent log, tag date, ls-remote) become deps, never inline `execSync` in the logic (existing `verifyFreshness(listRuns, reachesTip, log)` is the model).
- M3 input is `git log --first-parent --name-only --format=FIRST_PARENT_LOG_FORMAT <latestTag>..HEAD`, parsed by `parseFirstParentLog` (`release-policy.ts:78`). No GitHub API call may remain for the pending set (`defaultListMergedPrs`, `parseGhPullPages` deleted).
- `MergedPr` (`lib/release-cadence.ts:22`) stays the notes/classification input type; build it from `PendingCommit` in one adapter (`number = prNumber`, `title = subject`, `body`, `mergedAt = committedAt`), as `nextCutVersion` already does at `release-policy.ts:213`. Do not introduce a second PR type (V-DRY-01).
- Notes: `buildDeterministicNotes` is the only generator; keep `NOTES_FOOTER`, `NOTES_HEADING`, `validateRelease` contract (`.github/releases/<tag>.md`).
- Tests are co-located `*.test.ts`, run with `bun test <file>`; fakes over mocks of internals.
- Loop guards stay: `[skip release]` on HEAD with nothing pending, no-retag check, `RELEASE_CADENCE_ENABLED` kill switch (`cadenceEnvAllowsCut`), `--force` exempt from freshness (`decideCut` already encodes it).
- Interface preserved for the workflow: flags `--cut`, `--force`, `--json`, `--prepare`; a cut creates a local tag so the workflow's `git tag -l` before/after diff still yields the `tag` output.

## Database/API Schema Changes
- `bun run release-cadence --json` output shape changes (contract for the owner tuning numbers, ADR-063 M4): from `{count, latestTag, prs, baseVersion, earlyCutVersion, wouldCut, proposedTag, proposedBump, threshold, skipReleaseOnHead}` to `{class, cut, reason, pending, freshness: {ok, sha, reason}, latestTag, proposedTag, proposedBump, threshold}`. No other consumer reads it (grep `release-cadence --json` and `wouldCut` before the change; if a consumer exists, keep `wouldCut` as an alias of `cut`).
- New pure function in `release-policy.ts`: `detectCutState(input): 'nothing-pending' | 'tag-without-release' | 'release-commit-without-tag' | 'done' | 'conflict'` (ADR-063 M8; inputs: latest tag, whether a Release object exists for it, HEAD-reachable release commit subjects and versions, manifest version). Signature specified here so the implementer does not invent it; `conflict` maps to the existing loud refusal.

## Threat Model
Pipeline cuts and pushes to `main` with `GITHUB_TOKEN`; the plan changes only the decision code, but the code is the trust boundary for what gets pushed.

| STRIDE | Threat | Severity | Mitigation | Status |
|--------|--------|----------|------------|--------|
| Spoofing | A `workflow_run` payload from a fork or a non-main branch triggers a cut | High | Workflow `if:` guards already pin event, branch, repository (merged #1649); code never reads the payload and recomputes M2 freshness itself; unchanged here | Mitigated |
| Tampering | A commit subject or body crafted to look like `[skip release]`, `Release: immediate` or a `(#N)` ref steers class, version or notes | Medium | `parseFirstParentLog` reads only squash commits on the first-parent chain (merge-gated); notes escape nothing new but derive from subjects only; add a test that a body-only `[skip release]` on a non-release commit is classified by `isReleaseCommit` exactly as `headHasSkipRelease(subject)` defines (subject only) | Mitigated |
| Repudiation | A cut with no trace of why | Low | `reason` and `class` are logged on every evaluation and printed by `--json` | Mitigated |
| Information Disclosure | Secret leak through the removed Haiku path or logs | Medium | Deleting `tryAiNotes*`, `redactSecret` callers and `CLAUDE_CODE_OAUTH_TOKEN` reads removes the only secret the script touches; AC greps for zero references to the secret name in `scripts/` | Mitigated by deletion |
| Denial of Service | Freshness or git failure causes cuts to loop or wedge | Medium | Every freshness and listing failure returns `none` (fail closed, already in `verifyFreshness`); first-parent parse of a corrupt log yields no commits, not an exception; daily cron backstop re-evaluates | Mitigated |
| Elevation of Privilege | `--force` or a malformed tag reaches a cut with stale CI | High | `--force` stays dispatch-only (workflow input, owner/maintainer); `decideCut` precedence tests lock "freshness not ok and not force => no cut"; M8 `conflict` state refuses | Mitigated |

## Task Breakdown
Test-first within each task (red before green). Local verification: only the scoped file, `bun test <file>`, plus `bun run verify`; never the full suite.

1. **M3 pending-set reader.** Add dep `listPendingCommits(sinceTag)` in `scripts/release-cadence.ts` running the first-parent `git log` and `parseFirstParentLog`; delete `defaultListMergedPrs`, `parseGhPullPages`, `filterPrsSince`, and `resolveAnchor`'s `listMergedPrs`/`tagDateIso` usage, replacing the anchor with `{latestTag, commits, baseVersion}`. — **AC**: `bun test scripts/release-cadence.test.ts` has a test feeding a canned first-parent log string through a fake `git` dep and asserting the anchor's commits and PR numbers; `grep -rn "pulls?state=closed\|parseGhPullPages\|defaultListMergedPrs" scripts/` returns nothing.
2. **Wire `decideCut` for dry-run and cut.** `dryRunStatus` and `cutRelease` call `evaluateFreshness`/`verifyFreshness` then `decideCut({commits, now, lastTagAt, force, freshness, isVerified})`, replacing `evaluateCadenceGate`, `shouldRecheckAfterLock` and the double `resolveAnchor` count check (the post-lock re-check becomes: re-read the pending set and re-run `decideCut`, cut only if still `cut: true`). `isVerified(sha)` = `evaluateFreshness`'s `sha` is a descendant of or equal to the commit (via `isAncestor`). Version from `nextCutVersion(tagVersion, manifestVersion, commits)`. `--json` prints the new shape. — **AC**: tests cover one case per class (`immediate`, `batch`, `age`, `force`, `cooldown`, `none` from stale freshness, `none` from docs-only range) through `cutRelease` with fake deps, each asserting whether `tagRelease` was called; `bun run release-cadence --json` run locally in a clean checkout prints JSON containing keys `class`, `cut`, `reason`, `pending`.
3. **Delete AI notes.** Remove from `lib/release-cadence.ts`: `HAIKU_MODEL_ALIAS`, `CLAUDE_CODE_PACKAGE`, `NOTES_MAX_BYTES`, `NOTES_MIN_CHARS`, `PR_BODY_MAX_CHARS`, `AI_NOTES_TIMEOUT_MS`, `AiNotesFallbackReason`, `AiNotesAttempt`, `ClaudeSpawnResult`, `sanitizeUntrusted`, `buildAiNotesPrompt`, `validateAiNotes`, `claudePrintArgs`, `redactSecret` (keep any the remaining code still calls, justified by grep); from `release-cadence.ts`: `defaultSpawnClaude`, `tryAiNotesFromSpawn`, `notesForBatch`'s AI branch, the `tryAiNotes` dep, the `redactSecret(..., CLAUDE_CODE_OAUTH_TOKEN)` in `main`'s catch. Delete their tests (`tryAiNotesFromSpawn fallbacks`, `Haiku pin`, AI prompt tests). — **AC**: `grep -rniE "haiku|CLAUDE_CODE_OAUTH_TOKEN|claudePrintArgs|buildAiNotesPrompt|validateAiNotes|tryAiNotes" scripts/ --include=*.ts` returns nothing (sweep scope `scripts/`; exemption: none; the workflow YAML and `AGENTS.md` are out of scope and handled in slices 2b/3); `bun run typecheck` passes.
4. **Delete the old gate.** Remove `evaluateCadenceGate`, `CadenceGateInput/Decision`, `shouldRecheckAfterLock`, `earlyCutVersion` usage as a count-bypass (the "package.json above tag" early cut is subsumed by M5 `higherCutVersion` inside `nextCutVersion`, keep `earlyCutVersion`/`higherCutVersion` as their helpers), and move the threshold constant into `release-policy.ts` per Conventions. — **AC**: `grep -rn "evaluateCadenceGate\|shouldRecheckAfterLock" scripts/` returns nothing; a test shows a `package.json` version above the tag still produces `proposedTag` at that version via `nextCutVersion`; the `single CADENCE_THRESHOLD constant` test is rewritten to assert one definition site of the threshold.
5. **M8 state detection.** Add `detectCutState` to `release-policy.ts` and call it at the top of `cutRelease`: `tag-without-release` (tag exists on HEAD-reachable commit, no Release object): log and return a `finishRelease` signal for slice 2b (this slice only prints it, REST creation is the workflow slice); `release-commit-without-tag`: one tagging attempt via the existing `tagRelease` dep, on refusal open the tracking issue path (existing failure step) and exit non-zero without reverting; `conflict` (manifest version and tags disagree): refuse with the existing loud error. Existing "Tag already exists. Refusing to retag." stays for the `done` state. — **AC**: `bun test scripts/lib/release-policy.test.ts` has one test per state and an exhaustiveness test (every returned value is handled by a `switch` with a `never` default); `bun test scripts/release-cadence.test.ts` asserts `release-commit-without-tag` calls `tagRelease` exactly once and never `git reset` or `git revert`.
6. **Runbook.** Rewrite `documentation/runbooks/release-cadence.md` Haiku section and frontmatter `summary`; mirror the summary in `documentation/INDEX.md`. — **AC**: `grep -ni "haiku" documentation/runbooks/release-cadence.md` returns nothing; the INDEX row's Summary cell equals the file's `summary:` value character for character.
7. **Verify and prove.** `bun run verify`; second `bun run build` leaves no diff (no `src/` change, so expect an empty diff). — **AC**: `bun run verify` exits 0 and `git status --short` lists only Touch-Paths.

## Sprint Contract
Slice 1b is done when tasks 1-7 hold their ACs, the CLI flags and the `tag` side effect the workflow depends on are unchanged, and `git diff --stat origin/main` shows no `.github/workflows/**` change. Child issues for slices 2b, 3, 4, 5, 6 exist with the dependency edges above.

## Execution Strategy & Stop Conditions
- If any test or typecheck needs `.github/workflows/release-cadence.yml` changed to pass, then stop and return blocked naming the owner-gated file instead of editing it.
- If `decideCut` or `evaluateFreshness` must change shape for the wiring (not just be called), then stop and re-plan: slice 1a contracts are merged and tested, a signature change needs its own PR.
- If the first-parent parse of `git log <latestTag>..HEAD` returns zero commits while `git rev-list --count <latestTag>..HEAD` is non-zero, then abort the cut path and log `none`, never fall back to the gh listing.
- If a grep in task 3 or 4 finds a consumer of a symbol outside `scripts/` (for example a V-code check or `src/references`), then keep that symbol and list it in the PR body instead of deleting.
- If free memory is below 2.5 GB before a test or build, then wait 60 s and re-check, up to 30 min, then return blocked naming the floor.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (CLI JSON shape and `detectCutState` signature specified)
- ac_mapping: PASS
- critical_files_exist: PASS
- mitigation_concrete: PASS
- ADVISORY: slices 2b to 6 are not planned here beyond status and dependency; each gets its own plan when its child issue is routed.
