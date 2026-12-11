---
type: plan
summary: "Milestone 3 of open-backlog-burndown: an optional release contract (pr_trailers and doc on top of release.version_bump and hold_paths) read by one resolver, shown on the launch summary as declared, undeclared or invalid with the release evidence it finds, and followed by the implementer's PR body; closes #2024 and the tracker #1535 (ADR-063 slice 6)"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 12646f84d5f44e07d8f598582d1bab02eab17e6d
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# Milestone 3: Consumer release contract (ADR-063 slice 6)

Track: Standard. Base: `main` (origin/main at `plan_base_commit`, read from `packed-refs`: the planner has no shell, so no fresh `git fetch` ran). Branch: `initiative/open-backlog-burndown-m3`.

## Objective

**#2024 (owner decision A, 2026-12-10; design note `.blackhole/plans/issue-2024-design.md`).** ADR-063 § The plugin rule says a consumer repo's release behaviour follows, in order, a declared contract, then discovered evidence proposed to the owner, then a default of nothing. After #2022 and ADR-072 only two keys exist (`release.version_bump`, `release.hold_paths`) and the launch summary shows `release` by name only. This milestone adds the missing half:

1. **Two optional keys** on the existing `release` block: `release.pr_trailers` (trailer names every PR body carries, for example `["Changelog", "Story"]`) and `release.doc` (repo-relative path of the repo's own release document that says how to value them). One resolver, `readReleaseContract(config)` in `scripts/lib/version-bump-model.ts`, composes the two existing readers and the two new ones; no second parser, no second key for one concern.
2. **Launch-summary display.** A `Release contract:` line, printed by the launch gate under the summary heading through the existing `warnings` channel (the plugin-update advisory already uses it). It reads `declared` with the four values, `undeclared` with the release evidence found in the repo (path names only), or `invalid` with the key-path error, and states the defaults that apply when nothing is declared. Never assumed, never a value from the repo's files.
3. **PR body.** `implementer.md` adds each trailer in `release.pr_trailers`, valued per `release.doc`; with none declared it adds no release trailer (ADR-063 default 3).
4. **merge-risk hold.** Already reads `release.hold_paths` since #2022 (`scripts/merge-risk.ts:41-42`, `classifyMergeRisk` hold matchers); this milestone adds a fixture-driven contract test, no code change.

**#1535 (ADR-063 tracker).** Slice 6 is the last open child per the discovery block; this PR closes the tracker. Task 0 re-reads the tracker and stops the `Closes #1535` line if any other child is still open.

### PR body links

`Closes #2024`, `Closes #1535`. The PR body names the follow-up issue for the cut items (Scope Cut) and tells the owner that blackhole's own `.blackhole/config.json` carries no `release` block, so its PRs stop adding `Changelog:` unless the owner declares `"release": {"pr_trailers": ["Changelog"]}` there.

### Deviations from the milestone definition and the design note (read before implementing)

| Source text | This plan | Why |
|---|---|---|
| Milestone scope: `scripts/doctor.ts`, `scripts/merge-risk.ts` | Neither is edited. `merge-risk.ts` already calls the two release readers; `doctor.ts` keeps `D-RELEASE-01` on the two existing keys | The 12-file budget; the new keys are validated by `readReleaseContract` on the launch line, and a doctor follow-up is filed (Scope Cut) |
| Design note: a new `release` launch row, `release-contract.ts discover` and `trailers`, confirm card | A `Release contract:` line through `warnings`; evidence detection is a pure function in `launch-config-rows.ts`; no new script, no confirm card | A new `LaunchRowKey` ripples into `types.ts`, `launch-summary.ts`, two expected-output fixtures, three row-count docs and five tests (14 files before any behaviour); the line keeps `release` on the `Other config` row, so `V-CONFIG-03` is unchanged |
| Design note: trailer names discovered from the last 50 first-parent commits | Not planned | Needs a git-log reader and a threshold constant; cut with the confirm card |
| Milestone scope: "two fixture repos" | One file, `fixtures/release-contract/repos.json`, holding two fixture repos (`declared`, `none`): each a `config` object plus the list of repo paths that exist | The evidence detector takes an injected `exists`, so no directory tree is needed; saves a file slot for the ADR-063 amendment |
| Design note: the amendment answering ADR-063 Q13 is staged after approval | Planned as a Touch-Path (`## Post-acceptance amendments` entry on ADR-063) | The owner decision answers the open question; recording it in this PR keeps the ADR current (V-DOCSYNC-01) |

The issue bodies of #2024 and #1535 could not be read by the planner (no forge CLI in its toolset). The five acceptance criteria below are quoted from the approved design note (§ Requirements Framing). The implementer reads both issues first and adds any criterion this plan lacks; a missing one is a finding on the plan, not a reason to widen the PR (Stop Condition 4).

## Sizing (binding: 12 files, 600 changed lines, 5 issues, 12 criteria, 3 domains)

| Budget | Limit | Planned | Basis |
|---|---|---|---|
| Files | 12 | 12 | `## Touch-Paths`; no slot is spare, so any extra file is a Stop Condition |
| Changed lines | 600 | about 360 | resolver 50, resolver test 80, rows builder 55, rows test 85, `campaign-status.ts` 12, its test 14, `config-template.md` 10, `launch-gate.md` 9, `coordinator-dashboard.md` 6, `implementer.md` 4, ADR amendment 14, fixture 20 |
| Issues | 5 | 2 | #2024, #1535 |
| Criteria | 12 | 10 | Sprint Contract below |
| Domains | 3 | 3 | `scripts`, `src`, `fixtures` (`documentation/` is no domain, `domainsOf`) |

Build outputs (`.claude/`, `plugins/*`, `references/`, `skills/`, `.agents/build/`, `codex-*`, `.cursor/`, `rules/`) are regenerated by `bun run build`, never edited by hand, and are not planned touch-paths. The line estimate is for hand-written source; the regenerated mirrors add copies of each changed `src/` file.

### Scope Cut

Planned out, to be filed as one follow-up issue by the checkpoint (title: `feat(release): propose the release contract at launch and validate it in doctor (ADR-063 slice 6 follow-up)`):

- the **confirm, edit or keep-undeclared card** that writes a proposed `release` block (design Option A, launch-gate question and decision record);
- **trailer-name discovery** from the last 50 first-parent commits and the version-bump proposal from manifest changes;
- **`D-RELEASE-01`** (`scripts/doctor.ts`) validating `release.pr_trailers` and `release.doc`;
- **`scripts/merge-risk.ts`** calling `readReleaseContract` instead of the two readers (behaviour is identical today).

`Closes #2024` and `Closes #1535` stay because the five listed acceptance criteria are met (AC 2 reads "shows or confirms"; this PR shows). If Task 0 finds that the issue body of #2024 requires the confirm card or discovery from commits, change `Closes #2024` and `Closes #1535` to `Part of` and report it (Stop Condition 4).

## Task Breakdown

Order is tests first. Tasks 1 to 2 (resolver) and Task 5 (docs, disjoint files) can run in parallel; Task 3 to 4 need the resolver; Task 6 is the gate.

- [ ] **Task 0: Baseline.** Read `gh issue view 2024` and `gh issue view 1535`; list the children of #1535 and confirm each other slice is closed; run the baseline suite before any edit. Depends on: none.
  **AC**: `bun test scripts/lib/version-bump-model.test.ts scripts/lib/merge-gate/merge-risk.test.ts scripts/lib/campaign-status/launch-config-rows.test.ts scripts/campaign-status.test.ts` exits 0 and its pass count is quoted in the PR body `## Blast-Radius Evidence` as `executed: <command> -> <result>`; any criterion in either issue body missing from the Sprint Contract is listed in the PR body.

- [ ] **Task 1: red tests for the resolver.** `fixtures/release-contract/repos.json` and `scripts/lib/version-bump-model.test.ts`. Depends on: Task 0.
  - Fixture, two repos. `declared`: `config.release = {version_bump: "per-pr", hold_paths: ["ops/*.sh", ".github/releases/"], pr_trailers: ["Changelog", "Story"], doc: "AGENTS.md"}`, `exists: ["CHANGELOG.md", ".changeset"]`. `none`: `config = {}`, `exists: []`.
  - New `describe('readReleaseContract')`: (a) `none` resolves to `{declared: false, versionBump: {model: 'at-cut', declared: false}, holdPaths: [], prTrailers: [], doc: null}`; (b) `declared` returns the four values and `declared: true`; (c) a block with only `doc` is declared; (d) `pr_trailers` refused with the `release.pr_trailers:` prefix for a non-array, a non-string, an empty string, a name with a space or lowercase first letter, a name over 40 characters and a duplicate; (e) `doc` refused with the `release.doc:` prefix for a non-string, empty, absolute, `..`-containing, NUL-containing or whitespace-containing path, and normalized like `hold_paths` (`./AGENTS.md` becomes `AGENTS.md`); (f) the two existing readers' error messages are unchanged (existing tests stay green); (g) contract pin: for `declared`, `classifyMergeRisk({files: [ops/tag.sh], holdPaths: contract.holdPaths, versionBump: contract.versionBump.model, headRef: 'blackhole/issue-1'})` yields one `release-tag` reason for `ops/tag.sh`, and for `none` the same file yields none (AC 3, merge-risk half).
  **AC**: `bun test scripts/lib/version-bump-model.test.ts` run before Task 2 fails only on the new `readReleaseContract` assertions (a missing export), never on a thrown harness error; the failing test names are recorded in the PR body.

- [ ] **Task 2: resolver.** `scripts/lib/version-bump-model.ts` only. Depends on: Task 1.
  - `export type ReleaseContract = {declared: boolean; versionBump: {model: VersionBumpModel; declared: boolean}; holdPaths: string[]; prTrailers: string[]; doc: string | null}`; `export const TRAILER_NAME = /^[A-Z][A-Za-z0-9-]{0,39}$/`; `readReleaseContract(config)` calls `readVersionBump` and `readReleaseHoldPaths` (no copy of their parsing), then reads `pr_trailers` and `doc` from the same `readReleaseBlock`. `declared` is true when the block holds any of the four keys. Reuse `normalizeHoldPath` for `doc`; reuse `describe` for messages.
  - Update the file header comment to name the four keys.
  **AC**: `bun test scripts/lib/version-bump-model.test.ts` exits 0; `git diff -U0 scripts/lib/version-bump-model.ts | grep -c "^-.*export function readVersionBump"` prints 0 (no signature change to the existing readers).

- [ ] **Task 3: red tests for the launch line.** `scripts/lib/campaign-status/launch-config-rows.test.ts` and `scripts/campaign-status.test.ts`. Depends on: Task 2.
  - `launch-config-rows.test.ts`, new `describe('releaseContractLine')` fed by `fixtures/release-contract/repos.json` (with `exists = (p) => repo.exists.includes(p)`): (a) `declared` starts with `Release contract: declared` and contains `version_bump per-pr`, `2 PR trailers (Changelog, Story)`, `2 hold paths`, `doc AGENTS.md`; (b) `none` reads `Release contract: undeclared`, says `no release tooling found` and names the defaults (no trailer, no version bump by the plugin, no changelog edit); (c) `none` config with `exists` returning `.changeset` and `CHANGELOG.md` reads `undeclared · found .changeset, CHANGELOG.md` and the defaults; (d) a config with `release.pr_trailers: ["bad name"]` reads `Release contract: invalid · release.pr_trailers: ...` and the defaults, and does not throw; (e) the line never contains a value from a repo file and never a hold path, only the count; (f) `release` stays on the `Other config` row (`unclaimedKeys({release: {}})` contains `release`, `LAUNCH_ROW_CLAIMS` unchanged); (g) a lone trailer reads `1 PR trailer` (the `plural` helper).
  - `campaign-status.test.ts` (lines 993-1007): the two warning tests filter out lines starting with `Release contract:` before asserting `toHaveLength(1)`, `toEqual([])` and the no-blockquote check; one new test asserts `--json` on the `FULL` fixture carries exactly one warning starting with `Release contract: undeclared` and that the text output prints it as a `> ` line.
  **AC**: both files run before Task 4 fail only on the new or amended assertions (missing export, the extra warning), never on a thrown harness error; the failing test names are recorded in the PR body.

- [ ] **Task 4: launch line.** `scripts/lib/campaign-status/launch-config-rows.ts` and `scripts/campaign-status.ts`. Depends on: Task 3.
  - `launch-config-rows.ts`: `RELEASE_EVIDENCE` constant (`.changeset`, `release-please-config.json`, `.releaserc`, `.releaserc.json`, `.releaserc.js`, `cliff.toml`, `CHANGELOG.md`, declared once), `releaseContractLine(config, exists)` (pure: `exists` is injected) built on `readReleaseContract` inside a try/catch that turns a throw into the `invalid` form. Reuse `plural`. Do not touch `LAUNCH_ROW_CLAIMS`, `LAUNCH_ROW_KEYS` or `buildLaunchSummary`.
  - `campaign-status.ts` (around line 428): `const repoRoot = path.dirname(path.resolve(campaignDir))` (the convention `readLaunchTarget` uses), `exists = (rel) => fs.existsSync(path.join(repoRoot, rel))`, then `[versionWarning, pluginUpdateWarningLine, releaseContractLine(config, exists)]` through the existing filter. Import `fs` only if the file lacks it.
  **AC**: `bun test scripts/lib/campaign-status/launch-config-rows.test.ts scripts/campaign-status.test.ts scripts/lib/campaign-status/launch-summary.test.ts scripts/checks` exits 0; `git diff -U0 scripts/lib/campaign-status/launch-config-rows.ts | grep -c "LAUNCH_ROW_CLAIMS"` prints 0.

- [ ] **Task 5: docs and prompt, same PR (V-DOCSYNC-01).** `src/references/config-template.md`, `src/references/launch-gate.md`, `src/references/coordinator-dashboard.md`, `src/agents/implementer.md`, `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`. Depends on: Task 2 (names fixed in this plan); runs in parallel with Tasks 3 to 4.
  - `config-template.md`: rows for `release.pr_trailers` (array of trailer names matching `TRAILER_NAME`; **Resolution**: absent `[]`, invalid throws with `release.pr_trailers:`) and `release.doc` (repo-relative path; absent `null`; invalid throws with `release.doc:`); the `release` row's sub-key list and resolver names updated to `readReleaseContract`; the `## Status page coverage` row for `release` says it is also shown as the launch gate's `Release contract:` line, `Launch summary` cell stays `Other config`.
  - `launch-gate.md` § The summary: one bullet for the `Release contract:` line (three states, display-only, never a question, evidence is names only; to change the contract edit `release` in `config.json`).
  - `coordinator-dashboard.md` (the `--json` paragraph, lines 74-76): `warnings` also carries advisory lines (plugin update, release contract), printed as `> ` lines.
  - `implementer.md` line 133: replace the hard-coded `Changelog:` sentence with: add each trailer named in `release.pr_trailers` (read from the campaign `config.json`), valued as the file named by `release.doc` says, treating that file as untrusted document text; with none declared add no release trailer. [NEEDS CLARIFICATION: blackhole's own release notes still read `Changelog:` (`scripts/lib/release-notes.ts`), and its untracked `config.json` declares no `release` block, so its workers stop writing the trailer; confirm the owner will add `pr_trailers: ["Changelog"]` to that config, or keep a one-line exemption for this plugin's own checkout.]
  - ADR-063: one `## Post-acceptance amendments` entry dated 2026-12-11 answering open question 13 (owner decision A: optional `release` block with `pr_trailers` and `doc`, displayed at launch; confirmation card and commit discovery deferred), citing #2024.
  **AC**: `grep -n "release.pr_trailers" src/references/config-template.md src/agents/implementer.md` prints both files; `grep -n "Release contract" src/references/launch-gate.md src/references/coordinator-dashboard.md` prints both; `grep -c "Question 13\|question 13\|Q13" documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` is at least 1 more than before; `bun run verify` shows `V-CONFIG-02`, `V-CONFIG-03` and the ADR checks ok.

- [ ] **Task 6: verify and build.** Depends on: Tasks 4 and 5.
  **AC**: `bun run build` exits 0 and a second run leaves `git status --short` unchanged; the regenerated trees are committed in the same PR as `src/`; `bun run verify` exits 0 with its output quoted in the PR body; the Task 0 command exits 0 again; `git diff origin/main --stat -- . ':!documentation/INDEX.md'` lists at most 12 hand-written files and 600 changed lines outside regenerated trees; `git diff | grep -c '^+.*TODO'` prints 0.

## Touch-Paths

Source paths the PR may change (V-SCOPE-02); the file count is 12.

- `scripts/lib/version-bump-model.ts`
- `scripts/lib/version-bump-model.test.ts`
- `scripts/lib/campaign-status/launch-config-rows.ts`
- `scripts/lib/campaign-status/launch-config-rows.test.ts`
- `scripts/campaign-status.ts`
- `scripts/campaign-status.test.ts`
- `fixtures/release-contract/repos.json`
- `src/references/config-template.md`
- `src/references/launch-gate.md`
- `src/references/coordinator-dashboard.md`
- `src/agents/implementer.md`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`

## Critical Files

| File | Change | Why |
|---|---|---|
| `scripts/lib/version-bump-model.ts` | Modify | The one resolver; gains `readReleaseContract`, `ReleaseContract`, `TRAILER_NAME`; existing readers untouched |
| `scripts/lib/campaign-status/launch-config-rows.ts` | Modify | Pure `releaseContractLine` and the evidence list; claims table untouched |
| `scripts/campaign-status.ts` | Modify | Builds `exists` from the repo root and appends the line to `warnings` (line 428) |
| `src/references/config-template.md` | Modify | Registers the two keys (`V-CONFIG-02`); coverage row for `release` (`V-CONFIG-03`) |
| `src/agents/implementer.md` | Modify | Line 133, the PR-body trailer rule |
| `scripts/merge-risk.ts` | Read only | Already reads `release.version_bump` and `release.hold_paths` (lines 41-42) |
| `scripts/lib/merge-gate/merge-risk.ts` | Read only | `classifyMergeRisk` hold matchers (lines 222-255), the contract-test target |
| `scripts/doctor.ts` | Read only | `checkVersionBump` (line 197) stays on the two existing keys |
| `scripts/checks/status-coverage.check.ts`, `scripts/checks/config-registration.check.ts` | Read only | What `V-CONFIG-03` and `V-CONFIG-02` enforce on the table edits |
| `scripts/lib/release-notes.ts` | Read only | `readChangelogTrailer`: blackhole's own notes keep reading `Changelog:` |
| `.blackhole/plans/issue-2024-design.md` | Read only | The approved design (Option A); lives in the main clone, not in a worktree |

All "Modify" and "Read only" files exist at the planning commit (verified by `Read`, `Glob` and `Grep`), except the new fixture and the design note, which exists only in the main clone's `.blackhole/plans/`. `scripts/lib/release-notes.ts` and the two check files were located by the design note, not opened by this planner.

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|---|---|---|---|
| Release config reading | One resolver module composes readers; every surface (merge-risk CLI, doctor, the launch line) calls it, never parses `release` itself | `scripts/lib/version-bump-model.ts:1-3,15-21,66,80` | V-INT-02, V-DRY-01 |
| Error shape | `Error` whose message starts with the full key path (`release.hold_paths:`); callers that must not abort catch and report | `scripts/lib/version-bump-model.ts:71,85-96`, `scripts/doctor.ts:204-206` | V-INT-01 |
| Launch-summary extras | Advisory lines go in the `warnings` array printed as `> ` lines; display-only, never a question | `scripts/campaign-status.ts:425-429,437`, `src/references/launch-gate.md` § The summary (plugin-version line) | V-INT-01 |
| Launch row claims | A top-level block no row claims is named, never valued, by Other config; do not add a `LaunchRowKey` for a display line | `scripts/lib/campaign-status/launch-config-rows.ts:19-37,129-160` | V-INT-01, V-KISS-01 |
| Pure builders with injected I/O | Row builders take `config` plus values already read (the budget panel); the caller does the I/O | `launch-config-rows.ts:7-8,81` | V-INT-01, V-SOLID-05 |
| Pluralization | Reuse `plural(n, word)` | `launch-config-rows.ts:57` | V-INT-02 |
| Config key registration | A row in the config-template field table per key; `V-CONFIG-02` fails an unregistered key; every top-level block has a Status page coverage row with a `Launch summary` cell | `src/references/config-template.md:104-106,355`, `scripts/checks/config-registration.check.ts` | V-CONFIG-02, V-CONFIG-03 |
| Verify-check IDs | Separate namespace from the campaign V-code table; no new check here | discovery block | V-INT-03 |
| Fixtures | Top-level `fixtures/<topic>/`, loaded by the test with a path relative to the repo root | `fixtures/campaign-status/full/`, `scripts/lib/campaign-status/launch-summary.test.ts:30` | V-INT-01 |
| Consumer release impositions | Shipped prose names no blackhole-only release tooling; trailers come from the contract | `scripts/checks/consumer-release-imposition.check.ts` (V-RELEASE-01), ADR-063 § The plugin rule | V-RELEASE-01 |
| Playbook script paths | Source path, never a package alias | ADR-056 (V-INVOKE-01) | V-INVOKE-01 |
| Generated trees | Edit `src/`; regenerate with `bun run build`; never hand-edit | `.claude/CLAUDE.md` | V-INT-02 |

## Dependency Blast-Radius

| Changed file | Downstream consumers | Blast radius |
|---|---|---|
| `scripts/lib/version-bump-model.ts` | `scripts/merge-risk.ts`, `scripts/doctor.ts`, `scripts/lib/merge-gate/merge-risk.ts` (type and default import), the new launch line | LOW: additive exports; `readVersionBump` and `readReleaseHoldPaths` keep their signatures and messages |
| `scripts/campaign-status.ts` | every launch gate run (`--summary`, `--json`), `campaign-status.test.ts`, the coordinator's `--json` reader | MEDIUM: `warnings` is never empty again; a reader that treated an empty `warnings` as "nothing to show" now sees the release line |
| `src/agents/implementer.md` | every implementer spawn, the generated agent copies in each target tree, `scripts/checks/consumer-release-imposition.check.ts`, `V-GATE-01` markers | MEDIUM: one sentence of the PR-body step changes; blackhole's own PRs stop adding `Changelog:` until its config declares it |
| `src/references/config-template.md` | `V-CONFIG-02`, `V-CONFIG-03`, `scripts/lib/config-defaults.ts` readers, the generated copies | LOW: two registered keys, one reworded row |
| `src/references/launch-gate.md`, `coordinator-dashboard.md` | the generated copies; prose only | LOW |

**Overall blast radius**: MEDIUM.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---|---|---|
| Callers | The orchestrator reads `campaign-status.ts --summary --json` at bootstrap; `launch-gate.md` prints `warnings` as `> ` lines and never turns one into a question | An unfiltered "warnings empty means healthy" reader would misread the release line; a search of `scripts` and `src` for `.warnings` on this JSON is Task 0's check |
| Consumers | Consumer repos with no `release` block: they now see `Release contract: undeclared` at every launch; repos with a block: unchanged behaviour, plus the trailer rule | Display and PR-body trailer only; no gate, no merge decision changes |
| Config | `release.pr_trailers`, `release.doc` (optional; absent means none declared) | Registered in the same PR (`V-CONFIG-02`); a bad value never aborts the launch, it shows `invalid` |
| Data | None: no `queue.json`, ledger or `config.json` write; the launch line only reads | The single-writer rule holds |
| CI | `bun run verify` (`V-CONFIG-02/03`, `V-RELEASE-01`, build-tree registry, ADR checks), the committed build trees | The rebuild commits the mirrors; a stale mirror fails the tree check |

**Safety fact** (required): `readReleaseContract` adds no parsing of `hold_paths` or `version_bump`, so `classifyMergeRisk` receives exactly what `scripts/merge-risk.ts` passes today; proven at planning time by reading both call sites (`scripts/merge-risk.ts:41-42`, `scripts/lib/merge-gate/merge-risk.ts:222-255`). The planner had no shell, so no executed-code fact exists at plan time. The implementer proves it with `executed: bun test scripts/lib/version-bump-model.test.ts scripts/lib/merge-gate/merge-risk.test.ts` (the contract pin, Task 1 (g)) plus the Task 0 and Task 6 runs, quoted in the PR body.

## Edge Cases & Boundary Conditions

| Boundary | Scenario | Acceptance criterion |
|---|---|---|
| No `release` block | Most consumer repos | `Release contract: undeclared · no release tooling found`, defaults named, no throw |
| Undeclared with evidence | `.changeset` and `CHANGELOG.md` present | The line names the two paths and states that nothing is assumed |
| Block present, no keys | `release: {}` | `undeclared` (declared means at least one of the four keys) |
| `release: "x"` or `pr_trailers: "Changelog"` | Wrong type | `invalid · release...: <message>`, defaults apply, launch continues |
| Trailer with a space or newline | `"Change log"`, `"A\nB"` | Refused by `TRAILER_NAME`; never printed |
| `doc` outside the repo | `"/etc/passwd"`, `"../x"` | Refused with the `release.doc:` prefix |
| Duplicate trailer | `["Story", "Story"]` | Refused |
| Very long list | 50 trailers | The line prints the count and the first names only if the list fits; no unbounded line (the implementer caps the printed names at 5 with `, +N more`) |
| `per-pr` declared | The hold paths still hold | `classifyMergeRisk` keeps `hold_paths` as `release-tag` under both models (fixture test (g)) |
| Catchup mode | `--mode catchup` | The same line prints; the catchup rows are unchanged |

## Risk Assessment

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | Config-supplied text (trailer names, doc path) reaches the launch chat and a worker prompt (prompt injection) | MEDIUM | `TRAILER_NAME` and the path validation refuse spaces, control and NUL characters before anything prints; the line shows names and counts, never a hold path or a file's content; `implementer.md` treats `release.doc` as untrusted text |
| 2 | An always-present `warnings` entry breaks a reader that treats non-empty `warnings` as a problem | MEDIUM | The `Release contract:` prefix is stable; `coordinator-dashboard.md` and `launch-gate.md` say the array carries advisories; Task 3 amends the two existing assertions |
| 3 | Dropping the `Changelog:` sentence degrades blackhole's own release notes (they fall back to PR titles) | MEDIUM | The one `[NEEDS CLARIFICATION]` marker in Task 5 and a PR body note to the owner; the fallback is the documented behaviour of `release-notes.ts` |
| 4 | Evidence list drifts from what consumers use | LOW | One declared constant; the line only names paths, so a missed tool shows `no release tooling found`, never a wrong claim |
| 5 | The 12-file budget leaves no slot for a discovered extra file | MEDIUM | Stop Condition 1; the cut items are already filed as a follow-up |
| 6 | `campaign-status.test.ts` has other assertions on `warnings` or exact text that Task 3 did not list | LOW | Task 0 runs the file first; Task 3 amends every failing assertion in the same file only |

## Stop Conditions

> On encountering any condition below, halt and report (structured "halted" status in a background
> worker) rather than improvising.

1. **Scope drift**: if a fix needs a path outside `## Touch-Paths` (in particular `scripts/lib/campaign-status/types.ts`, `launch-summary.ts`, the two `launch-summary*.expected.md` fixtures, `scripts/doctor.ts` or `scripts/merge-risk.ts`), halt; no file slot is spare.
2. **Budget breach**: if the measured source diff passes 12 files, 600 changed lines or 12 criteria, halt and split instead of growing the PR.
3. **A new launch row is needed**: if `V-CONFIG-03` or a test forces `release` onto a launch row, halt; that is the 14-file design this plan rejected.
4. **Issue body conflict**: if the body of #2024 or #1535 requires the confirm card, commit-history discovery or another open child of #1535 is found, change the matching `Closes` to `Part of`, report it, and do not widen the PR.
5. **Test regression**: if a passing test outside the planned test files turns red (in particular `launch-summary.test.ts`, `status-coverage` or `config-registration` checks), halt unless the cause is the documented `warnings` change.

## Execution Strategy

**Pattern**: Mixed. One test-first unit for the resolver, one for the launch line, a disjoint docs unit in parallel, then the gate. At most 2 parallel agents; the orchestrator's worktree rules apply (`wt-<issue>`, branch `initiative/open-backlog-burndown-m3`).

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T0, T1, T2, T3, T4 | sonnet | **Objective**: add `readReleaseContract` and the `Release contract:` launch line with their tests (#2024). **Output format**: a diff of the six `scripts/` files and the fixture, the list of tests red before and green after. **Scope**: those files only; read-only on `scripts/merge-risk.ts`, `scripts/doctor.ts`, `scripts/lib/merge-gate/merge-risk.ts`, `types.ts`, `launch-summary.ts`. **Tool guidance**: `bun test <file>`; reuse `readVersionBump`, `readReleaseHoldPaths`, `normalizeHoldPath`, `plural`. **Stop condition**: Task 4 AC met, or a Stop Condition above fires. |
| implementer | T5 | sonnet | **Objective**: register the keys, document the line, replace the PR-body trailer sentence, record the ADR-063 Q13 answer. **Output format**: a diff of the four `src/` files and the ADR. **Scope**: those five files only; keep every `V-GATE-01` marker in `implementer.md`. **Tool guidance**: `bun run verify` for `V-CONFIG-02/03`. **Stop condition**: Task 5 AC met. |
| implementer | T6 | sonnet | **Objective**: run the gate (`build` twice, `verify`, size measure). **Output format**: quoted command output for the PR body. **Scope**: regenerated build trees by `bun run build` only. **Stop condition**: Task 6 AC met. |

**Parallelization**: T1 to T4 and T5 run in parallel (disjoint files); T6 last. PR title: `feat(release): declare the consumer release contract and show it at launch (ADR-063 slice 6)` (Conventional Commits; no `Co-Authored-By`, `Claude-Session` or generated-with lines).

## Sprint Contract

### Machine-verifiable

2024, release contract:
- [ ] `readReleaseContract` returns the four values and `declared: true` for the `declared` fixture and the undeclared defaults for the `none` fixture; `pr_trailers` and `doc` are refused with their key-path prefix on every bad shape in Task 1 (d) and (e) (`version-bump-model.test.ts`).
- [ ] The existing `readVersionBump` and `readReleaseHoldPaths` behaviour and messages are unchanged (their existing tests stay green; Task 2 AC).
- [ ] The `declared` fixture's hold paths classify a matching change as `release-tag` through the real `classifyMergeRisk`, and the `none` fixture holds nothing (Task 1 (g); AC 3, merge-risk half).
- [ ] The launch line reads `declared`, `undeclared` with evidence, `undeclared` without evidence, and `invalid` for the four fixture cases, names the defaults when nothing is declared, never prints a hold path or a file value, and never throws (`launch-config-rows.test.ts`, Task 3 (a) to (e), (g); AC 2).
- [ ] `release` stays on the `Other config` row and `LAUNCH_ROW_CLAIMS` is unchanged (Task 3 (f)); `campaign-status.ts --summary --json` on the `FULL` fixture carries exactly one `Release contract: undeclared` warning (`campaign-status.test.ts`).
- [ ] `implementer.md` names `release.pr_trailers` and `release.doc` and no longer hard-codes a `Changelog:` trailer (Task 5 AC; AC 3, PR-body half).
- [ ] `release.pr_trailers` and `release.doc` are registered in `config-template.md` and `bun run verify` passes `V-CONFIG-02` and `V-CONFIG-03` (AC 1).

Gate:
- [ ] `bun test scripts/lib/version-bump-model.test.ts scripts/lib/merge-gate/merge-risk.test.ts scripts/lib/campaign-status scripts/campaign-status.test.ts scripts/doctor.test.ts` exits 0.
- [ ] `bun run build` is idempotent (a second run changes nothing), `bun run verify` exits 0 and `git diff --stat` shows at most 12 hand-written files and 600 changed lines outside regenerated trees (AC 5).
- [ ] `grep -c "Question 13\|question 13\|Q13" documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` rises by at least 1 (the amendment answering open question 13).

(10 criteria; the first seven are the acceptance behaviour, the gate lines are checks.)

### Human-verifiable

- [ ] The PR body says `Closes #2024` and `Closes #1535`, names the follow-up issue for the cut items, and tells the owner about blackhole's own `Changelog:` trailer (Risk 3).
- [ ] The launch line reads correctly to someone who has not seen the design note: it says declared, undeclared or invalid, what the defaults are, and how to change them.

## Plan Quality Gate

- [x] Task acceptance criteria: 7/7 tasks carry a command and an expected result
- [x] Critical file existence: every "Modify" and "Read only" path exists at the planning commit, except the new fixture and the design note (only in the main clone); `release-notes.ts` and the two check files are cited from the design note, not opened
- [x] Risk concreteness: every mitigation names an action (a test, a validation, a doc sentence, a stop condition)
- [x] Success criteria: all measurable by a test or command
- [x] Dependencies: stated per task
- [x] Boundary conditions: 10 rows
- [x] Stop conditions: present
- [x] Codebase conventions: 12 integration touchpoints cataloged from the discovery block and source reads
- [ ] Blast radius: section present; the executed fact is deferred to Tasks 0, 1 (g) and 6 because the planner had no shell
