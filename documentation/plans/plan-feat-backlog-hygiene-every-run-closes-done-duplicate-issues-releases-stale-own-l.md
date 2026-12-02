---
type: plan
summary: "Plan for issue 1522: bootstrap backlog hygiene that releases stale own-lane claims, closes done or duplicate issues only after cited evidence and two failed refutations, and normalises app and kind labels, with a dry-run mode and a launch-summary report line"
status: archived
outcome: implemented
review_trigger: "on issue-close #1522"
created: 2026-11-29
last_updated: 2026-11-30
---

# Plan - Issue #1522: backlog hygiene at bootstrap (release stale own-lane claims, close done/duplicate issues, normalise category labels)

## Objective
Re-ranking a dirty backlog ranks noise (monorepo, 2026-11-25: 30 stale `in-progress:claude`, 57 unscored, delivered issues still open). `forge-sync` already leases out *other* lanes' stale claims (`catchup.claim_lease_hours`, `scripts/lib/lane.ts` `isClaimStale`) but never releases its own lane's, and nothing closes delivered or duplicate issues. Add one bootstrap step, run after the forge sync and before the Pareto re-score, that does four things and reports counts in the launch summary:

1. **Release stale own-lane claims**: release an open issue's own-lane claim when the claim is stale (reuse `isClaimStale`), no open PR links it (reuse `prLinksIssue`), and it is not `in-flight` in this queue nor claimed by a live peer (`peerClaims`). The write is the existing `ForgeAdapter.release(issue, lane)` (re-reads the issue, removes the lane label and the viewer's assignment, answers `NOT-HELD` without a write), never a new label-removal path. One comment carrying `<!-- blackhole:backlog-release -->`.
2. **Close done/duplicate/obsolete issues**: a batched LLM classifier (the orchestrator's own judgement, as in the re-score) proposes closes with cited evidence; a pure gate admits a proposal only with typed evidence (merged PR + `file:line`, or the duplicate issue number) and two independent refutation attempts that both failed. The close comment carries the evidence and `<!-- blackhole:backlog-close -->`. Never a tracking issue with open children, never the Renovate dashboard. **Owner ruling (2026-11-29, binding): closes are active by default** (`backlog_hygiene.close_mode` absent = `auto`): evidence plus two failed refutations, reversible by reopening; a repo that wants less sets `close_mode: propose` (comment `<!-- blackhole:backlog-close-proposed -->` plus label `hygiene:close-proposed`, which is also the idempotency key since the adapter reads no comments, no close) or `off`.
3. **Category labels**: each in-scope issue gets one `app:*` (config map `issue_labels.apps`) and one `kind/*` (conventional-commit title prefix) when it has none; an issue that cannot be classified is reported, never guessed. Missing labels are created by the adapters on first use (GitHub and GitLab create on use, Gitea `ensureLabel`), so "create once" needs no new code. Without `issue_labels.apps` the app pass is skipped and reported, never guessed.
4. **Report** `released N, closed N, relabelled N` (plus `held`/`unresolved`) as one line the launch summary restates.

Acceptance (issue): unit tests for the stale-claim predicate incl. peer in-flight exclusion and for the close-proposal gate (two refutations required); `--dry-run` prints the actions and writes nothing.

### Design decisions (route said no design; recorded so the implementer does not re-litigate)
| Decision | Chosen | Strongest alternative and why not |
|---|---|---|
| Home of the logic | New pure `scripts/lib/backlog-hygiene.ts` + thin CLI `scripts/backlog-hygiene.ts` (the `pareto-score.ts` detect/apply split) | Inside `forge-sync.ts`: that script is read-only on the forge by contract (it only writes `queue.json`), and mixing forge writes in would break its `--dry-run`/offline guarantees |
| Who judges "done/duplicate" | The orchestrator LLM, through `detect` then `close --proposals-file`; the script only finds candidates and enforces the gate | A script heuristic ("a merged PR says Closes #N"): already handled by `reconcileMerged`; the remaining cases (done without keyword, duplicate) need judgement, which is exactly what the two refutation attempts check |
| Branch activity of a stale claim | Proxy: an open PR linking the issue (`prLinksIssue`, which also matches the issue number in the head branch). The adapter lists no branches or commits, so a pushed branch with no PR is invisible | Add a branch-listing adapter method across three forges for one predicate input: YAGNI; the 24 h lease plus the PR and `in-flight` guards already cover live work. Recorded as a known limit in the docs section |
| New config | `backlog_hygiene: {enabled: true, close_mode: "auto"\|"propose"\|"off"}` (the owner's "propose-only per repo available") plus `issue_labels.apps`; lease stays `catchup.claim_lease_hours`. One `config-template.md` coverage row (`none`, `Other config`) satisfies V-CONFIG-03; no launch-row claim | The design doc's six-key block (`release_stale_claims`, `normalise_labels`, `dry_run`, `never_close_labels`, `issue_labels.kinds`): five switches nobody asked for (V-YAGNI-01); `--dry-run` is the CLI flag, the title-prefix map is fixed, tracking/dashboard guards are not label-configurable. Revisit on a first real request |
| Close reversal safety | Propose mode is the per-repo opt-out; the gate also needs one covered file:line per acceptance item the issue lists for a `done` verdict (partial delivery is the main wrong-close risk) | Propose-only as default: contradicts the owner's ruling and the title ("every run closes") |
| Hunt `backlog` duplicates | `hunt/backlog.md` Heuristic 1 line "never auto-close" amended to "never auto-close outside the backlog-hygiene close gate"; a hunt `CONFIRMED` duplicate stays a `[Kaizen]` proposal, the gate is the only closer | Leave the contradiction: two docs would disagree on whether a close is allowed |
| Closing | New `ForgeAdapter.issueClose(number, reason)` (GitHub REST `PATCH state=closed, state_reason`, a `gt api` PATCH (no `tea`, ADR-066), `glab issue close`); a close is reversible by reopening | Reuse `issueEdit`: it only edits title/body, so a close would bypass the adapter routing check (`forge-adapter-routing.check.ts`) |
| Launch summary | One restated report line under the summary (like the plugin-version `> ` line), no new `LaunchRowKey` | A new launch row: a `LaunchRowKey`, claims, template and tests across `campaign-status` for a one-line count |

## Touch-Paths
- `scripts/lib/backlog-hygiene.ts` (new: `findStaleOwnClaims`, `gateCloseProposal`, `closeCandidates`, `deriveAppLabel`, `deriveKindLabel`, `readAppLabelMap`)
- `scripts/lib/backlog-hygiene.test.ts` (new)
- `scripts/backlog-hygiene.ts` (new CLI: `run`, `detect`, `close --proposals-file`; `--dry-run`, `--campaign-dir`)
- `scripts/backlog-hygiene.test.ts` (new)
- `scripts/lib/forge-adapter/types.ts` (add `issueClose` to `ForgeAdapter`)
- `scripts/lib/forge-adapter/github.ts`, `scripts/lib/forge-adapter/gitea.ts`, `scripts/lib/forge-adapter/gitlab.ts` (implement `issueClose`)
- `scripts/lib/forge-adapter/github.test.ts`, `scripts/lib/forge-adapter/gitea.test.ts`, `scripts/lib/forge-adapter/gitlab.test.ts` (one `issueClose` case each)
- `package.json` (script alias `backlog-hygiene`, beside `forge-sync`)
- `src/references/forge-sync.md` (new `## Backlog hygiene` section; two rows in the campaign-marker table)
- `src/references/config-template.md` (`backlog_hygiene` and `issue_labels.apps` rows, example, one Status page coverage row)
- `src/references/hunt/backlog.md` (Heuristic 1 filing line: never auto-close outside the hygiene gate)
- `src/references/launch-gate.md` (summary bullet: restate the hygiene report line)
- `src/SKILL.md` (bootstrap step 5 sentence: hygiene runs after the sync, before the re-score)
- Staged, carried by the implementer: `documentation/decisions/ADR-067-backlog-hygiene-default-on-gated-close.md` + its `decisions/INDEX.md` row, `documentation/audits/analysis-issue-1522.md`, the plan body
- Plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/forge-sync.md`, `src/references/config-template.md`, `src/references/launch-gate.md`, `src/references/hunt/backlog.md`, `src/SKILL.md`: updated in this PR (sources); dist trees regenerate via `bun run build`.
- `documentation/INDEX.md`: the row for the staged plan body is reproduced at carry time from its `summary:`; no hand edit.
- `documentation/decisions/INDEX.md`: ADR-067 row staged with the ADR (ADR-062 stays reserved by `origin/blackhole/issue-1372`; claim 067 in the issue at implement time, AGENTS.md § Parallel work). `ARCHITECTURE.md`: None, no new module boundary. Search-before-write considered: the only new `documentation/` file is the carried plan body (`planTargetPath`).

## Critical Files
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/lane.ts`
- `scripts/lib/claim-release.ts`
- `scripts/forge-sync.ts`

## Codebase Conventions
- **Detect/apply split** (`scripts/pareto-score.ts`, `forge-sync.md` § Score on ingest): the script finds and writes mechanically, the orchestrator's LLM judges, one JSON file passes between them, the orchestrator is the single queue writer. `backlog-hygiene.ts` follows it: `detect` prints JSON, `close --proposals-file <json>` applies. Exports `runX(campaignDir, opts: {adapter?, now?})` for tests and gates `main()` on `import.meta.main`.
- **Reuse, do not reimplement (V-INT-02)**: release is `ForgeAdapter.release` (`claim.ts`, idempotent `NOT-HELD`); staleness is `isClaimStale` + `readLaneConfig` + `ownLanes` + `laneOfLabel` (`scripts/lib/lane.ts`); open-PR linkage is `prLinksIssue` and `branchNamesIssue` (`scripts/lib/claim-release.ts`); peer claims are `detectForCampaign` + `peerClaims` exactly as `scripts/forge-sync.ts` wires them (and its fail-closed `peersUnreadable` rule: unreadable peer records mean no release); in-flight is the queue entry status (`QueueIssue.status === 'in-flight'`); path globs use `new Bun.Glob(pattern).match(path)` (`scripts/lib/audit-module-triggers.ts`); flags use `parseFlags`/`unknownFlagKeys` (`scripts/lib/argv-flags.ts`); the adapter comes from `adapterForCampaign` and every forge write goes through `ForgeAdapter` (`forge-adapter-routing.check.ts` forbids `gh` elsewhere); issue list limit is `ISSUE_LIMIT` (`scripts/lib/pareto-score.ts`).
- **Comment marker (`forge-sync.md` § Campaign Comment Identity Marker, #685)**: every campaign comment carries `<!-- blackhole:<purpose> -->`; add the two new purposes to that section's table in the same PR (the table is the audit trail).
- **UNTRUSTED-FORGE-DATA**: issue titles and bodies handed to the classifier are wrapped and capped like `pareto-score.ts` (`BODY_EXCERPT` 4000 chars); the gate never trusts a proposal's own claims (it re-reads the cited PR and issue state through the adapter).
- **Dry run**: the `forge-sync.ts --dry-run` pattern; with `--dry-run` no adapter write method is called (tests assert the fake adapter saw zero writes).
- **Tests**: Bun test, one `*.test.ts` beside each new file (`new-file-test-pairing` backstop), fake adapter objects typed `Pick<ForgeAdapter, ...>` as in `claim-release` tests.
- **Source tree**: edit `src/**` only; the build regenerates `references/`, `skills/`, `.cursor/`, `.claude/`, `codex-*`, `plugins/`. `bun run build` twice, second run leaves no diff.

## Database/API Schema Changes
- **Adapter contract (`V-API-01`)**: `ForgeAdapter` gains `issueClose(number: number, reason: 'completed' | 'not_planned' | 'duplicate'): Promise<void>`. GitHub: `runGhApiRestJson('PATCH', repos/{repo}/issues/{n}, {state:'closed', state_reason})` (`duplicate` maps to `not_planned`; the duplicate target is in the comment). Gitea: `runGtApiJson('PATCH', repos/{slug}/issues/{n}, {state:'closed'})` (ADR-066: `gt-cli.ts` is the only spawn site, no `tea`). GitLab: `glab issue close <n>`. Idempotent: closing a closed issue is not an error (read state first or tolerate the forge's no-op).
- **Config**: `backlog_hygiene.enabled` (boolean, default true) and `backlog_hygiene.close_mode` (`auto`|`propose`|`off`, default `auto`); wrong type or value throws with the key path (`readLaneConfig` style); registered in `config-template.md` (V-CONFIG-02/03).
- **Config (`issue_labels.apps`)**: optional `Record<string, string[]>`, label name to patterns. A pattern containing `/` or a glob character is a path glob matched against path-like tokens (backticked or whitespace-delimited tokens containing `/`) in the issue title and body; any other pattern is a case-insensitive whole-word match on the title. First label with a match wins; no match leaves the issue unlabelled and listed under `unresolved`. Wrong type throws with the key path (the `readLaneConfig`/`catchup.ts` style). Absent map: the app-label pass is skipped and said so in the report.
- **No `queue.json` change** and no new state file: the CLI writes only to the forge. `detect` output (stdout JSON): `{claims: [...], candidates: [{number,title,labels,body,mergedPrs:[{number,title}]}], labels: [...]}`. `close --proposals-file` input (mode from `backlog_hygiene.close_mode`): array of `{number, verdict: 'done'|'duplicate'|'obsolete', evidence: {pr?, covered: [{item, file_line}]?, duplicate_of?, note}, refutations: [{attempt, result: 'failed'|'succeeded'}]}`.

## Execution Strategy & Stop Conditions
- Write the failing gate/predicate tests first; implement the pure module before the CLI; adapter method last (the CLI tests use fakes, so the adapter work cannot block them). If `issueClose` cannot be implemented for one forge without a new CLI dependency, then stop and return blocked naming the forge rather than shipping a silent no-op.
- If the stale-claim predicate would release a label while `peersUnreadable` is true, then abort the release pass and report `held: peers unreadable` (fail closed, same rule as `forge-sync`).
- If a proposal cites a PR the adapter reports as not merged, or an issue that is already closed, then reject it with a reason and never close.
- If the gate admits a `done` proposal whose cited PR leaves an issue acceptance item with no `file_line`, then it is a defect: reject and add the test case before continuing.
- If the diff exceeds one reviewable PR (roughly 800 added lines excluding generated trees), then split: Slice 1 = adapter `issueClose` + `release`/label passes + report + config + docs for those; Slice 2 = close gate, classifier flow, propose mode, hunt amendment, ADR. Never ship the close path without its gate tests.
- If `bun run build` leaves a diff on its second run, then stop and fix the generator input; do not hand-edit dist trees.
- If free memory is below 2.5 GB before a test or build, then wait 60 s and re-check, up to 30 min, then return blocked naming the floor.
- If the implementation needs a file outside Touch-Paths, then stop and request a Scope Amendment; never widen silently.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run the scoped baseline `bun test scripts/lib/lane.test.ts scripts/lib/claim-release.test.ts scripts/forge-sync.test.ts` (never the full suite). — **AC**: pass/fail counts of those three files quoted in the completion evidence.
- [ ] **Stale-claim predicate tests then impl** in `scripts/lib/backlog-hygiene.ts` (`findStaleOwnClaims`). — **AC**: `bun test scripts/lib/backlog-hygiene.test.ts` has cases that fail first, then pass: releases an own-lane stale claim; keeps it when an open PR links it, when its queue entry is `in-flight`, when a live peer claims it, when `updatedAt` is within `claim_lease_hours`, when the time is unparseable, when peers are unreadable; ignores another lane's label and an `agent:*` label; honours a configured lane vs the legacy `claude`/`blackhole` pair; `adapter.release` is the only write (fake adapter records zero `labelRemove` calls) and a `NOT-HELD` answer posts no comment.
- [ ] **Close-proposal gate tests then impl** (`gateCloseProposal`, `closeCandidates`). — **AC**: cases prove: zero or one refutation rejects; two refutations with one `succeeded` rejects; two failed but identical `attempt` text rejects (independence); missing evidence (no merged PR with `file_line`, no `duplicate_of`) rejects; a cited PR that is not merged rejects; a duplicate pointing to itself or a closed-then-nonexistent issue rejects; a tracking issue (open `- [ ] #N` children, `tracking`/`epic` label) and a title matching `Dependency Dashboard` reject even with perfect evidence; an `in-flight` or peer-claimed issue is never a candidate; a fully valid proposal is admitted in `auto`; in `propose` it posts the `backlog-close-proposed` comment and `hygiene:close-proposed` label, never closes, and an issue already carrying that label is skipped; `off` and `enabled: false` do nothing; a `done` proposal with an acceptance item lacking a `file_line` rejects.
- [ ] **Category-label tests then impl** (`deriveAppLabel`, `deriveKindLabel`, `readAppLabelMap`). — **AC**: cases prove path-glob and title-keyword matching, first-match-wins, an existing `app:*`/`kind/*` label is never duplicated or replaced, `feat`/`fix`/`docs`/`refactor`/`perf`/`test`/`ci`/`build`/`chore` prefixes map to a `kind/*`, an unprefixed title is `unresolved`, a malformed `issue_labels.apps` throws naming the key path.
- [ ] **Adapter `issueClose`** in `types.ts`, `github.ts`, `gitea.ts`, `gitlab.ts` with a test each. — **AC**: `bun test scripts/lib/forge-adapter/github.test.ts scripts/lib/forge-adapter/gitea.test.ts scripts/lib/forge-adapter/gitlab.test.ts` green, each new case asserting the exact command/REST body; `bun run verify` passes `forge-adapter-routing` (no `gh` outside adapters).
- [ ] **CLI `scripts/backlog-hygiene.ts`** (`run`, `detect`, `close --proposals-file`, `--dry-run`, `--campaign-dir`) with `scripts/backlog-hygiene.test.ts`. — **AC**: `bun test scripts/backlog-hygiene.test.ts` proves, with a fake adapter: `--dry-run` calls zero write methods and prints every action it would take; a real run removes the label and posts one comment containing `<!-- blackhole:backlog-release -->`; an admitted close posts a comment with the evidence and `<!-- blackhole:backlog-close -->` then calls `issueClose`; a rejected proposal prints its reason and writes nothing; a forge error on one issue lands in `failed` and the pass continues; the last stdout line matches `Backlog hygiene: released N, closed N, relabelled N` (plus `held`/`unresolved` counts); unknown flags exit 2.
- [ ] **Docs** (`forge-sync.md` section, marker table rows, `config-template.md`, `launch-gate.md`, `SKILL.md` step 5, `hunt/backlog.md`, `package.json` alias). — **AC**: `grep -c 'blackhole:backlog-release' src/references/forge-sync.md`, `'blackhole:backlog-close'` and `'blackhole:backlog-close-proposed'` each return at least 2 (section plus table); `config-template.md` documents `backlog_hygiene` and `issue_labels.apps` with their resolution rules and carries one Status page coverage row for `backlog_hygiene`; `grep -c 'never auto-close outside' src/references/hunt/backlog.md` returns 1; `bun run verify` is green (V-CONFIG-02/03 pass for the new `backlog_hygiene` block).
- [ ] **Build and verify**: `bun run build` twice, then `bun run verify`. — **AC**: second build leaves `git status --porcelain` unchanged from the first; `bun run verify` exits 0, output quoted; no file outside Touch-Paths changed (`git diff --name-only` checked against the list plus dist trees).
- [ ] **Scout Check**: one improvement inside the diff, Improvement Record written. — **AC**: record present in the PR body or completion evidence.

Never bump a `scripts/lib/build/facts.ts` or `content-gate-facts.ts` `§ facts` value as a literal number: if the new files or doc sections move a counted fact, re-derive it from its live parser at implement time.

## Sprint Contract
- Definition of done: the four behaviours above, with closes active by default and `close_mode: propose|off` honoured, work against a fake adapter in tests, `--dry-run` is write-free, the orchestrator-facing procedure is documented in `forge-sync.md` § Backlog hygiene (run after the sync, before the re-score, at Phase 0 bootstrap and in `run`/`catchup` modes), the report line is restated in the launch summary, build and verify are clean.
- Out of scope: running the step against any real repository; per-turn (Phase 5) repetition (bootstrap only, as the issue says "at bootstrap"); a new launch-summary row; the hunt kind itself (only its filing sentence changes); the design doc's extra switches (`never_close_labels`, `kinds`, per-step toggles) and Phase-5 repetition; branch-activity probing; auto-closing tracking issues.
- Owner-gated paths: this repository has no `contributor-contract.json`; none of the Touch-Paths is gated. Auto-close is reversible (reopen); the owner already approved it (2026-11-29, issue comment), so no owner step remains. No `NEEDS CLARIFICATION` markers.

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
