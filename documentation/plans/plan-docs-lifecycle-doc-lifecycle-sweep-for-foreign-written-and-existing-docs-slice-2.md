---
type: plan
summary: "Slice 1 of the doc lifecycle sweep (report mode): scripts/doc-lifecycle-sweep.ts plus lifecycle_debt in doc-health.json, with the three-slice split of issue 1698"
status: archived
outcome: implemented
review_trigger: "on issue-close #1698"
created: 2026-12-01
last_updated: 2026-12-01
---


# Plan - Issue #1698

Slice 1 of 3 of issue #1698 (itself slice 2 of #1404, ADR-075). Split plan first, then the full
plan for slice 1 (report mode) only.

## Split Plan (issue-splitting.md)

Trigger: `## Split triggers` row "Explicit phases in body" (report / apply / post-merge step) plus
"Review would need ... unrelated passes": a read-only classifier, a file-mutating forge-calling
writer, and an orchestrator protocol step have different blast radius and cannot be one comfortable PR.

**Owner sign-off needed: no.** The cut follows the issue's own three phases, each slice is
independently shippable and gated by the previous one, and nothing in it is a product/UX/data
decision. Parent #1698 stays open as tracker, `status: blocked`, `phase: handle`; children carry
`epic_parent: 1698`.

| # | Slice | Depends on | Size |
|---|-------|-----------|------|
| 1 | Report mode + `lifecycle_debt` in doc-health.json (this issue's PR; reuse #1698) | none | s |
| 2 | Apply mode (forge-confirmed rewrite, INDEX cell edit) | slice 1 | m |
| 3 | Post-merge ledger step in phase-loop, per `campaign.repos[]` root | slice 1 (needs `lifecycle_debt`); useful only once slice 2 lands, so blocked by slice 2 | xs |

Slice 1 keeps the number #1698 as its PR issue (it was filed for this whole sweep and its title/AC
lead with report mode); slices 2 and 3 are filed as children `Part of #1698`.

### Slice 2 — apply mode
- Title: `docs-lifecycle: doc-lifecycle-sweep apply mode (slice 2 of #1698)`
- Scope In: `--apply` on `scripts/doc-lifecycle-sweep.ts`; paginated forge list to confirm issue state (merged vs closed-not-planned); rewrite `status` in place plus `outcome` (`implemented` or `not-planned`) via the existing line-level frontmatter edit in `scripts/lib/doc-status-vocabulary.ts`; update the matching INDEX Status cell in place (single-cell edit for a foreign INDEX, `generate-doc-index.ts --write` only for blackhole's own, per `isRegenerableRootIndex`); apply only when exactly one issue resolves; never move or delete a file; add `not-planned` to `TERMINAL_OUTCOMES`; honor the 10% ambiguity rule from slice 1's `apply_limit`.
- Scope Out: report logic, doc-health wiring, phase-loop step.
- AC: apply on a fixture tree rewrites exactly the confirmed docs and nothing else; a doc resolving to two issues is untouched; foreign INDEX diff is a single cell per doc; re-run is a no-op; forge pagination crosses a page boundary in a test (fake adapter).
- Touch hints: `scripts/doc-lifecycle-sweep.ts`, `scripts/lib/doc-lifecycle-apply.ts`, `scripts/lib/doc-status-vocabulary.ts`, `scripts/lib/doc-index-generate.ts` (cell edit helper), `src/references/doc-governance.md`.
- Dependencies: Blocked by #1698 (slice 1 PR merged).

### Slice 3 — post-merge ledger step
- Title: `docs-lifecycle: post-merge lifecycle_debt ledger step per repos[] root (slice 3 of #1698)`
- Scope In: `src/references/phase-loop.md` step beside the `staged-promotion-sweep` bullet: when `doc-health.json` `lifecycle_debt > 0` for a `campaign.repos[]` root, record one ledger row deferred to a forge issue (never-drop) so an implementer opens one docs PR split by folder band; runs once per root per campaign; `src/references/blackhole-state.md` Doc-Health Signal text names the field; a regression test pinning the prose anchor.
- Scope Out: any script behavior change.
- AC: phase-loop names the step, the one-row-per-root dedup key and the folder-band split; prose check passes; no new script invocation by alias (`V-INVOKE-01`).
- Touch hints: `src/references/phase-loop.md`, `src/references/blackhole-state.md`, generated dist trees per `scripts/lib/build/targets.ts`.
- Dependencies: Blocked by slice 2 issue.

## Objective

Add `scripts/doc-lifecycle-sweep.ts --repo-root <abs>`, an offline report-mode sweep that lists
(a) docs whose `status` is outside the lifecycle enum, (b) plans/designs still `current` or
`draft` whose issue is `merged`/`closed` in `queue.json`, (c) archived plans whose issue is still
open, resolving the issue from the `issue:` key, then the strict `on issue-close #N` trigger, then
the `# Plan - Issue #N` H1. `computeDocHealthSignal` gains `lifecycle_debt` (additive count) so
`.blackhole/doc-health.json` carries it every turn in every campaign. Report mode is read-only:
no file writes except the existing atomic doc-health.json, no forge call.

Constraints: no apply, no ledger step, no phase-loop prose (slices 2, 3). Validation on both live
trees is part of the AC (monorepo, blackhole), run offline against each root's own `queue.json`.

## Touch-Paths
- `scripts/doc-lifecycle-sweep.ts` (new, CLI)
- `scripts/lib/doc-lifecycle-sweep.ts` (new, pure classifier)
- `scripts/lib/doc-lifecycle-sweep.test.ts` (new)
- `scripts/doc-lifecycle-sweep.test.ts` (new, CLI)
- `scripts/doc-health-signal.ts`
- `scripts/doc-health-signal.test.ts`
- `src/references/doc-governance.md` (Doc-Tree Health Signal: name `lifecycle_debt`, advisory, visibility only)
- `src/references/blackhole-state.md` (Paths table `doc-health.json` row: add lifecycle_debt)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/doc-governance.md` and `src/references/blackhole-state.md` (one sentence each,
the new advisory field). No new file under `documentation/`; search-before-write: not applicable.
The durable plan body is staged for carry (`documentation/plans/`), per Step 7.

## Critical Files
- `scripts/doc-health-signal.ts`
- `scripts/lib/doc-status-vocabulary.ts`
- `scripts/lib/review-trigger-grammar.ts`
- `scripts/lib/campaign-status/queue.ts`

## Codebase Conventions
- Pure lib + thin CLI: logic in `scripts/lib/*.ts`, `import.meta.main` main in `scripts/*.ts`; flags via `parseFlags` from `scripts/lib/argv-flags.ts` (`V-ARGV-01`, `scripts/staged-promotion-sweep.ts` shape; unknown flags via `unknownFlagKeys`, exit 2 on usage).
- Reuse, do not reimplement (`V-INT-02`): `parseMdFrontmatter`/`parseFrontmatterFields` (`scripts/lib/build/content.ts`), `walkMdFilesAbs` (`scripts/lib/check-common.ts`), `isArchivedDocPath`, `isRegenerableRootIndex` (`scripts/lib/doc-index-generate.ts`), `LIFECYCLE_STATUSES`, `STATUS_ALIASES`, `isAdrPath`, `nonEnumStatusDetail` (`scripts/lib/doc-status-vocabulary.ts`), `parseReviewTrigger` strict form (`scripts/lib/review-trigger-grammar.ts`, `ISSUE_CLOSE` is the strict trigger — export a resolver rather than re-regexing), `DONE_STATUSES` and `isSameRepoKey` (`scripts/lib/campaign-status/queue.ts`), `readJsonFile` (`scripts/lib/fs.ts`).
- `computeDocHealthSignal` already joins `queue.json` (`computeDecisionLogSilentPrs`, `scripts/doc-health-signal.ts`); `lifecycle_debt` follows that precedent: additive field, existence-gated no-op on a missing queue.
- Tests colocated as `*.test.ts` next to the module (`scripts/lib/doc-status-vocabulary.test.ts`).
- Data-structure orientation: the queue is `{issues: Record<string, entry>}` keyed by bare issue number for same-repo issues and `repo#N` for cross-repo (`isSameRepoKey`, `scripts/lib/campaign-status/queue.ts:28`); production reader `computeDecisionLogSilentPrs` (`scripts/doc-health-signal.ts:~38`) iterates `Object.values(queue.issues)`. Lookup by `queue.issues[String(n)]`; cross-repo keys never match a bare `#N` (counted as unresolved, not guessed).

## Database/API Schema Changes
Baseline (V-API-01):
- `DocHealthSignal` (`scripts/doc-health-signal.ts`): add `lifecycle_debt: number` (count of report findings; `0` when queue or docs absent). Existing fields `version`, `refreshed_at`, `doc_debt`, `detail`, `decision_log_silent_prs` unchanged; `doc_debt` derivation unchanged (visibility only, advisory, matches `decision_log_silent_prs` precedent). `version` stays `1` (additive).
- CLI stdout JSON (report mode), pinned: `{ "repo_root": string, "scanned": number, "candidates": number, "findings": [ { "path": "plans/x.md", "kind": "non_enum_status" | "stale_current" | "archived_open", "status": string, "issue": number | null, "via": "issue_key" | "review_trigger" | "h1" | null, "queue_status": string | null, "ambiguous": boolean } ], "ambiguous": number, "ambiguous_ratio": number, "apply_limit": "all" | "issue_key_and_strict_trigger", "untracked": number }`. `path` relative to `documentation/`. Exit 0 always on a readable tree (report), 2 on bad usage, 1 on unreadable repo root.
- `lifecycle_debt` = number of `non_enum_status` + `stale_current` + `archived_open` findings.
- Why wired in the signal composer, not inside `evaluateDocTreeHealth`: that function is `(docsDir)`-pure and runs under `bun run verify` (V-DOCHEALTH-03), where the gitignored per-machine `queue.json` would make verify nondeterministic. The signal composer already owns the queue join. Deviation from the issue's literal wording, same outcome (`doc-health.json` gains `lifecycle_debt` every turn). `evaluateDocTreeHealth` is untouched.

## Classification rules (report mode)
1. Candidate set: docs under `documentation/` excluding `INDEX.md`, `_archive/**` (`isArchivedDocPath`), `decisions/ADR-*` (own enum), and `status: template`.
2. `non_enum_status`: status outside `LIFECYCLE_STATUSES` and not an exempt value (reuse `nonEnumStatusDetail`'s predicate; export the per-doc predicate rather than parsing its detail string).
3. Plan/design: `type` in `plan|design` or path under `plans/`.
4. Issue resolution, first hit wins per source order: `issue:` frontmatter key (`#N` or `N`) → strict `on issue-close #N` trigger (`parseReviewTrigger`) → H1 `# Plan - Issue #N`. All sources that resolve are compared: two different numbers ⇒ `ambiguous: true`, no `stale_current`/`archived_open` finding for it beyond `non_enum_status`.
5. `stale_current`: plan/design with status `current` or `draft` and resolved issue in queue with status in `DONE_STATUSES`. Issue not in queue ⇒ `untracked` counter (forge confirmation is slice 2).
6. `archived_open`: plan with status `archived` and resolved issue in queue with status not in `DONE_STATUSES`.
7. `ambiguous_ratio` = ambiguous / candidates (plan/design docs that resolved or failed to); `> 0.10` ⇒ `apply_limit: issue_key_and_strict_trigger`, else `all`.

## Threat Model
Not triggered: no auth, user data, or endpoint touch; offline read of local files. Omitted.

## Execution Strategy & Stop Conditions
- If the live-tree validation finds more than 10% of candidates ambiguous, then record `apply_limit: issue_key_and_strict_trigger` in the report and stop widening resolution; do not add heuristics.
- If a resolver import would require editing `scripts/lib/review-trigger-grammar.ts` beyond exporting an existing regex or function, then stop and re-plan; do not fork a second trigger regex.
- If `doc-health-signal.test.ts` shows `doc_debt` or `detail` changed for any fixture, then revert the wiring; `lifecycle_debt` must be strictly additive.
- If the report touches any file under `documentation/` or calls `gh`/`git`, then abort and revert; report mode is read-only and offline.
- If memory is below the `resource-frugal-testing.md` gate, then abort the run and wait; run only the scoped spec files through `with-test-lock`.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run the scoped specs `scripts/doc-health-signal.test.ts` and `scripts/lib/doc-status-vocabulary.test.ts` through `with-test-lock` first. — **AC**: pass counts quoted in completion evidence; no full-suite local run (CI verifies).
- [ ] **Write Failing Tests** in `scripts/lib/doc-lifecycle-sweep.test.ts`: one fixture doc per finding kind and each resolution source, a conflicting-source doc (ambiguous), a cross-repo queue key, a `template` doc, an ADR, an `_archive/` doc, empty queue. — **AC**: tests fail for the expected reason (module missing) before implementation.
- [ ] **Implement `scripts/lib/doc-lifecycle-sweep.ts`**: `classifyLifecycle(docs, queueIssues)` returning the findings array and counters; export the per-doc non-enum predicate from `doc-status-vocabulary.ts` and the strict-trigger resolver from `review-trigger-grammar.ts` (additive exports only). — **AC**: lib tests green; `grep -c "ISSUE_CLOSE =" scripts` shows the regex still defined exactly once under `scripts/` (sweep path, exemption: none).
- [ ] **Implement `scripts/doc-lifecycle-sweep.ts`**: flags `--repo-root` (required, absolute), stdout JSON per the schema above, `parseFlags` + `unknownFlagKeys`. — **AC**: CLI test runs it against a fixture repo root and parses stdout JSON matching the pinned shape; missing `--repo-root` exits 2; no writes (tree hash before/after equal).
- [ ] **Wire `lifecycle_debt` into `computeDocHealthSignal`** (`scripts/doc-health-signal.ts`): compute from `<repoRoot>/documentation` and `queueJsonPath`; additive field; `0` when queue missing. — **AC**: new signal test asserts `lifecycle_debt` equals the finding count for a fixture, and that `doc_debt`/`detail` outputs for the pre-existing fixtures are byte-identical to before.
- [ ] **Docs**: one sentence each in `src/references/doc-governance.md` (§ Doc-Tree Health Signal) and `src/references/blackhole-state.md` (doc-health row); no restating of the grammar or thresholds (`V-DRY-01`). — **AC**: `bun run build` regeneration diff limited to the generated mirrors of those two files (run by CI, not locally if memory-gated); doc prose names `lifecycle_debt` once per file.
- [ ] **Validate on both live trees (offline)**: run the CLI against the monorepo root and blackhole's own root, quote `scanned`, `candidates`, `ambiguous_ratio`, `apply_limit` and the counts per kind in the PR body. — **AC**: PR body carries both outputs under `## Blast-Radius Evidence`/`## Proof` as `executed: <command> → <result>`; `ambiguous_ratio` stated against the 10% rule; backfill estimate (~435) compared to `stale_current`.
- [ ] **Verify Integrity**: lint and typecheck of the changed files; CI is the full-suite evidence. — **AC**: `with-test-lock` scoped specs green and the CI run on the pushed head quoted (job name, status).

## Sprint Contract
Each Task Breakdown AC above is the contract. Done = the CLI reports on a fixture and on both
live trees, `doc-health.json` gains `lifecycle_debt`, `doc_debt`/`detail` unchanged, no file under
`documentation/` modified by the sweep, CI green on the pushed head.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
