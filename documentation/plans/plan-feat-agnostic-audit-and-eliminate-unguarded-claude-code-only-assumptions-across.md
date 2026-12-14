---
type: plan
summary: "Audit and remove unguarded Claude-Code-only assumptions from non-claude build outputs, add hookless script fallbacks and a V-CLAUDELEAK-01 leak check (issue #2379, part of #2335)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2379"
created: 2026-12-14
last_updated: 2026-12-14
---


# Plan - Issue #2379

## Objective
Part of #2335 (harness-agnostic plugin). Remove unguarded Claude-Code-only assumptions (hardcoded
`AskUserQuestion`, `CLAUDE_CONFIG_DIR` / `~/.claude` / `.claude/` paths, `CLAUDE_CODE_SESSION_ID`)
from the compiled **non-`claude`** build outputs, make hook-fed gates runnable as plain
`bun run scripts/*.ts` entrypoints, and add a deterministic check under `scripts/checks/` that
fails when a non-`claude` compiled tree leaks one of those tokens outside a declared exemption.

Baseline measured at plan time (file counts per compiled tree containing the token): `CLAUDE_CONFIG_DIR`
4 in `skills/`+`references/`, 7 in `codex-skills/`, 8 in `.cursor/`; `~/.claude` 6/9/11;
`AskUserQuestion` 3/5/5. Source-of-truth leak sites in `src/`: `references/blackhole-protocol.md`
(plugin-cache refresh), `config-template.md`, `doc-governance.md`, `orchestrator-runtime.md`
(session-dir globs), `run-context.md`, `status-page.md`, `blackhole-state.md`,
`clarify-gates.md` / `decision-parking.md` / `claude-code-native.md` (`AskUserQuestion`).
Existing mitigation: only 10 `{{#claude}}` blocks exist today.

Out of scope: new `minimal` / `pi` targets (separate children of #2335). Pareto: gain=7,
effort=5, priority=42 (>= 30, proceed).

## Touch-Paths
- `src/references/blackhole-protocol.md`
- `src/references/config-template.md`
- `src/references/doc-governance.md`
- `src/references/orchestrator-runtime.md`
- `src/references/run-context.md`
- `src/references/status-page.md`
- `src/references/blackhole-state.md`
- `src/references/clarify-gates.md`
- `src/references/decision-parking.md`
- `src/references/hook-schemas.md`
- `src/references/claude-code-native.md` (only if the check's exemption list is replaced by wrapping)
- `scripts/checks/claude-leak.check.ts` (new)
- `scripts/verify.claude-leak.test.ts` (new)
- `scripts/lib/build/facts.ts` (a declared fact for the leak-token list and exemptions only if the check needs one; otherwise untouched, see Task 3)
- `templates/hooks/README.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerated with `bun run build`, never hand-edited)

Note `scripts/lib/build/facts.ts` is a `hot_files_max_one_per_wave` file; prefer keeping the token
list and exemptions local to the new check module so it is not touched.

## Documentation Impact
- `documentation/reference/` check inventory or `ARCHITECTURE.md` mention of the new check, if an
  existing check roster lists checks (implementer greps `claude-dist`/`cursor-build` in `documentation/` and mirrors each hit).
- `src/references/hook-schemas.md` gains the hookless-fallback section (also a doc change).
- New file under `documentation/`: none planned (search-before-write: no existing doc covers a
  Claude-leak check; the check header comment is the SSOT for its rules).

## Critical Files
- `scripts/lib/build/content.ts`
- `scripts/lib/build/targets.ts`
- `scripts/lib/build/paths.ts`
- `scripts/lib/check-common.ts`
- `scripts/checks/cursor-build.check.ts`

## Codebase Conventions
- Checks: one `scripts/checks/<domain>.check.ts` exporting `runChecks(): CheckResult[]`; `verify.ts`
  glob-discovers them (`scripts/verify.ts:4-8`), no registration edit. Build-reading checks follow
  `cursor-build.check.ts`: `runFullBuildOnce()` unless `VERIFY_SKIP_BUILD=1`, then a pure
  `evaluate*(rootDir): string[]` for unit tests, driven by `scripts/verify.cursor-build.test.ts`
  (fixture tree via `withTempDir`).
- Platform parameterization: `{{#claude}}...{{/claude}}` (and other `PLATFORM_TARGETS`) via
  `applyPlatformConditionals` (`scripts/lib/build/content.ts`); `{{AGENT_DIR}}` / `{{VCODES_PATH}}`
  for paths. Reuse `leakedPlatformConditionalMarkers` (`scripts/lib/check-common.ts:65`); do not
  re-implement tree walking (`walkFilesAbs`, `scripts/lib/fs.ts`).
- Output roots: derive from `scripts/lib/build/paths.ts` / `targets.ts` constants (`DISTRIBUTION_ROOT`,
  `AGENT_PLUGINS_DISTRIBUTION_ROOT`, `AGENTS_BUILD_ROOT`, `CODEX_TARGET_DIRS`, Cursor roots in
  `cursor-build.check.ts:9`); the claude trees (`.claude/`, `plugins/blackhole-claude/`) are the
  only roots that may carry the tokens. Do not hand-enumerate a second copy of the tree list in
  prose (`V-DRY-01`); one exported constant in the check.
- Check ids need no `blackhole-vcodes.md` row (`V-CURSOR-01` has none), so the hot
  `blackhole-vcodes.md` file is not touched. Use id `V-CLAUDELEAK-01`.
- Generated trees are git-tracked; the PR must include `bun run build` output.
- Data-structure orientation: any token-to-exemption map in the check is consumed per-file by
  the scan loop (cite its `file:line` when writing the AC test); exemptions are keyed
  `{relFile, token}`, a Set of joined strings, never inverted.

## Database/API Schema Changes
None. No JSON contract, config key, or queue/ledger schema changes (`V-API-01`: no baseline to
specify). The only new public surface is the check id `V-CLAUDELEAK-01` in `CheckResult`.

## Threat Model
Build-time static scan plus prose/doc edits; no auth, user-data, or endpoint touched. Screen
(auth/authz: no, user data: no, new endpoint: no) all "no", so Standard track is retained.

| Threat | Description | Severity | Mitigation status |
|---|---|---|---|
| Spoofing | None: no identity surface | Low | Mitigated |
| Tampering | Edited exemption list silently re-allows a leak | Medium | Mitigated (each exemption carries a reason string; test asserts every exemption still matches a real occurrence so stale/over-broad entries fail) |
| Repudiation | None: no audit-relevant action | Low | Mitigated |
| Information Disclosure | Rewording must not copy credentials-path details; `usage-probe` docs mention `.credentials.json` location | Low | Accepted Risk (only paths, no secret values, already public) |
| Denial of Service | Check runs a full build and walks trees on every `verify` | Low | Mitigated (reuses `runFullBuildOnce`, one build per verify run, markdown-only scan) |
| Elevation of Privilege | Hookless fallback docs must not suggest running with broader permissions | Low | Mitigated (fallback commands are the same read/validate scripts already documented) |

## Execution Strategy & Stop Conditions
- If `bun run build` fails after a `{{#claude}}` edit, then revert that hunk and re-wrap with the
  matching `{{/claude}}` before continuing.
- If the new check reports more than 25 distinct leak sites after the first scan, then stop and
  record the surplus as a follow-up issue instead of widening this PR (`pr_sizing` budget).
- If a leak sits in a `.ts` runtime script (e.g. `rate-limit-cache.ts`, `plugin-drift.ts`) that is
  already gated by the host adapter, then do not edit it; the check scans only `.md`/`.mdc`
  prose and the file is documented as out of scope in the check header.
- If removing a token changes a `blackhole-vcodes.md` row, then abort and escalate: that file is a
  hot file and V-code rows are not part of this issue.

## Task Breakdown
- [ ] **T1 TDD Baseline**: run `VERIFY_SKIP_BUILD=1` scoped `bun test scripts/verify.cursor-build.test.ts` and `bun run verify` baseline subset for checks touching builds, through `with-test-lock`. — **AC**: baseline pass/fail counts quoted in the completion evidence.
- [ ] **T2 Failing tests first** (`scripts/verify.claude-leak.test.ts`): `evaluateClaudeLeak(fixtureRoot)` returns an error naming file, line and token when a fixture `codex-skills/blackhole/references/x.md` contains `` `~/.claude/cache` ``, `CLAUDE_CONFIG_DIR`, or an unconditioned `AskUserQuestion`; returns `[]` when the same text sits inside a file that a fixture claude root (`.claude/`) holds; `runChecks()` over the real repo returns `ok: true`. — **AC**: the three fixture tests and the real-tree test exist and fail before the check module exists (`bun test scripts/verify.claude-leak.test.ts` red).
- [ ] **T3 Check module** (`scripts/checks/claude-leak.check.ts`, id `V-CLAUDELEAK-01`): export `evaluateClaudeLeak(rootDir)` and `runChecks()`. Scan `.md`/`.mdc` under every non-`claude` compiled root (roots imported from `paths.ts` / `targets.ts` constants, plus the Cursor and skills.sh roots already named in `cursor-build.check.ts`), flag tokens `AskUserQuestion`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_SESSION_ID`, `~/.claude`, `.claude/` (regex on word boundary; `.claude-plugin` does not match). Exemption list `{relFile, token, reason}` local to the module, limited to files that are Claude-host documentation by definition (`claude-code-native.md`, the host-capability rows in `run-context.md` if not rewritten). Sweep scope: all non-claude compiled roots; exemptions: only the listed files, no others. — **AC**: the T2 tests pass; the check fails when a fixture leak is injected and passes on the clean real tree; an exemption with no live occurrence fails (`bun test scripts/verify.claude-leak.test.ts`).
- [ ] **T4 Parameterize leaks in `src/`**: for each flagged site in the `src/references/*.md` files listed in Touch-Paths, either wrap the Claude-specific sentence in `{{#claude}}...{{/claude}}` with a harness-neutral sentence outside it, or reword neutrally ("the host config directory", "the host's question tool listed in `run-context.md`"). `AskUserQuestion` stays only inside capability tables that name each harness's tool, which `clarify-gates.md` already does; neutralize prose that instructs calling it unconditionally. — **AC**: after `bun run build`, `grep -rIl -e AskUserQuestion -e CLAUDE_CONFIG_DIR -e '~/.claude' -e 'CLAUDE_CODE_SESSION_ID' codex-skills .cursor .agents/build plugins/blackhole plugins/blackhole-agent-plugins skills references` (scope: those non-claude trees, `.md`/`.mdc` only; exemptions: the T3 exemption list only) returns only exempt files; `bun run verify` check `V-CLAUDELEAK-01` is ok.
- [ ] **T5 Hookless fallback**: in `src/references/hook-schemas.md` add a "Without hooks or subagent events" subsection mapping each shipped hook (`subagent-stop-validate` -> `bun run scripts/validate-worker-json.ts --role <r> --file <f>`; `subagent-stop-resume` -> `bun run scripts/campaign-resume-signal.ts --campaign-dir <dir> --input <stop.json>`) to the plain script call the model/orchestrator runs at the same point; add a one-line pointer in `templates/hooks/README.md`. Add a test asserting every `command` in `templates/hooks/*.json` names a `scripts/*.ts` file that exists and whose usage supports a non-`--hook` invocation (both scripts already accept `--file`/`--input`). — **AC**: `bun test scripts/verify.claude-leak.test.ts` (hook-fallback case) passes; the new subsection cites both scripts verbatim; no hook template references a script absent from `scripts/`.
- [ ] **T6 Regenerate and verify**: `bun run build`; commit generated trees; run `bun run verify` scoped to `build`, `cursor-build`, `codex-build`, `claude-dist`, `agent-plugins-build`, `links`, `vocabulary`, `ground-truth`, `V-CLAUDELEAK-01`. — **AC**: all listed checks ok in quoted output; `git diff --stat` shows no file outside Touch-Paths and the generated trees.
- [ ] **T7 Verify Integrity**: lint/typecheck clean on changed `.ts` files; CI green on the pushed head (full suite runs in CI only). — **AC**: CI job names and statuses quoted in completion evidence.

## Sprint Contract
Per-task ACs above are the contract. Done when: (1) no non-exempt Claude-only token remains in any
non-`claude` compiled markdown tree; (2) `V-CLAUDELEAK-01` exists, is deterministic, and fails on an
injected leak; (3) each shipped hook has a documented plain-script fallback verified by a test;
(4) CI is green on the pushed head.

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
| `plan_over_budget` | ADVISORY: plan exceeds max_files (17 source files vs budget; generated trees excluded). Stop condition caps leak sites at 25 and spills the surplus into a follow-up issue. |
| `ac_facts_literal_bump` | PASS |
