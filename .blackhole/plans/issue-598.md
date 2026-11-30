---
issue: #598
plan_base_commit: 4446419
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #598

## Objective

Close the three interdependent gaps deferred from #580: wrapper-level `hook-exec-failure` records
are missing fields Triage needs, `tier: "error"` maps to no V-code, and Triage step 1b ignores
error-tier events. After this fix, a process-level validator failure that fail-opens (exit ≠ 0/2)
emits a schema-complete record, is ingested by Triage, and lands in `findings-ledger.json` as
`V-HOOK-03` with a resolvable `issue_ref` when the worktree matches an in-flight issue.

## Touch-Paths
- `src/references/blackhole-vcodes.md`
- `src/references/orchestrator-runtime.md`
- `src/references/hook-schemas.md`
- `scripts/lib/build/claude-native-settings.ts`
- `scripts/lib/hook-event-triage.ts` (new — extracted Triage 1b hook-ingestion logic)
- `scripts/lib/hook-event-triage.test.ts` (new — round-trip regression)
- `scripts/lib/build/claude-native-settings.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None — Touch-Paths modify skill reference files (`src/references/*.md`, compiled into skill
bundles) and hook/build/test code. No file under `documentation/` is affected.

## Critical Files
- `src/references/blackhole-vcodes.md` — campaign hot file; one worker per wave; minting
  `V-HOOK-03` here must not collide with another vcodes edit in the same wave
- `scripts/lib/build/claude-native-settings.ts` — generates the live `.claude/settings.json`
  PreToolUse wrapper; a malformed shell JSON edit silently breaks fail-open recording for the
  maintainer's own campaign session
- `src/references/orchestrator-runtime.md` — Triage step 1b is the sole orchestrator ingestion
  contract; `V-HOOK-03` must be named here for `V-CITE-02` binding

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| V-code minting | Add row to `src/references/blackhole-vcodes.md` only (SSOT); `bun run build` propagates; severity `BLOCK`/`WARN` only; Primary enforcement site must resolve for `vcode-citation.check.ts` | `blackhole-vcodes.md` |
| Wrapper shell | `buildCommand`'s array-of-lines `.join('\n')` idiom — extend by inserting elements, never restructure the join | `claude-native-settings.ts` |
| Hook event shape | Match `hook-event-log.js` `recordEvent` payload fields (`version`…`detail`); `detail`/`reason` stay credential-free at wrapper level (no stdin replay — `V-INT-02`) | `claude-native-settings.ts`, `hook-schemas.md` |
| Triage ingestion | Dedup-then-append per `findings-ledger.md` § Write protocol; glob before worker JSON validation; delete ingested file after append; `issue_ref: null` when worktree unmatched — never drop | `hook-event-triage.ts`, `orchestrator-runtime.md` |
| Tests | Colocated `scripts/**/*.test.ts`, `withTempGitRepo` / `readHookEvents` from `scripts/lib/test-fixtures.ts`; wrapper tests via `Bun.spawnSync` + `CLAUDE_PROJECT_DIR` | test files |
| Content gate | `hook-schemas.md` is at `V-CONTENTGATE-01` budget (167 LOC file cap); net-neutral edits — trim the #580 deferred-gap sentence when adding `error` tier docs | `hook-schemas.md` |

## Database/API Schema Changes

### `.blackhole/hook-events/<event-id>.json` (`hook-schemas.md` schema table)

| Field | Before | After |
|---|---|---|
| `tier` enum | `block` \| `warn` | adds `error` (wrapper fail-open / `decision: allow` only) |
| `pattern_id` enum | … \| `uncaught-validator-error` | adds `hook-exec-failure` (wrapper-level process exit ≠ 0/2) |
| `tool` | `Bash` \| `Write` \| `Edit`, required | remains required for validator-emitted events; **wrapper `hook-exec-failure` records** may set `tool: null` when the hook is `validate-file-changes` (Write\|Edit matcher — indistinguishable without stdin replay; documented in schema table footnote) |
| `decision` | `deny` \| `allow` | unchanged; `error` tier always pairs with `decision: allow` |

### `findings-ledger.json` (ingestion output)

No schema change. New rows use existing fields with `vcode: "V-HOOK-03"`, `phase: "implement"`,
`severity` per vcodes table (`BLOCK`).

### `src/references/blackhole-vcodes.md`

| Code | Severity | Primary enforcement site |
|---|---|---|
| `V-HOOK-03` (new) | `BLOCK` | `orchestrator-runtime.md` § Triage step 1b |

**Severity rationale (PR body obligation):** a silent fail-open on the PreToolUse gate is a
security-gate bypass on the same enforcement surface as `V-SEC-11` — the validator permitted a
call it never evaluated. `WARN` would understate a bypass class event.

## Threat Model

Trigger: `route.security_review_required: true`.

| Category | Threat | Severity | Mitigation status |
|---|---|---|---|
| Spoofing | N/A — ingestion trusts on-disk hook-event files written by non-agent hook code | Low | Mitigated (unchanged) |
| Tampering | Pre-fix: fail-open bypass events are unrecorded in the ledger, so the campaign cannot detect or block on them | High | Mitigated — `V-HOOK-03` + Triage ingestion makes bypass visible and BLOCK-severity |
| Repudiation | Pre-fix: incomplete wrapper records lack `worktree`/`detail`, so post-hoc attribution is impossible | Medium | Mitigated — wrapper enriches `worktree` + `detail`; Triage resolves `issue_ref` |
| Information Disclosure | Wrapper `detail` must not replay stdin command/file paths | Low | Mitigated — `detail` is exit-code metadata only (same constraint as current `reason`) |
| Denial of Service | Ingesting error-tier events could flood the ledger | Low | Mitigated — same glob+delete path as block/warn; dedup key `(vcode, file, line, issue_ref)` |
| Elevation of Privilege | Fail-open on gate crash = unaudited allow of potentially destructive/sensitive operations | Critical | Mitigated — `V-HOOK-03` BLOCK finding forces orchestrator/reviewer visibility before issue advances |

## Execution Strategy & Stop Conditions

- If `buildCommand`'s enriched JSON breaks the existing AC-4d/4e wrapper tests (exit 0/2
  pass-through), **halt and fix shell placement** — enrichment must run only in the non-0/2
  branch, same stop condition as #580.
- If `jq`/`printf` JSON emission produces malformed files (wrapper tests parse events with
  `JSON.parse`), **halt and switch to `jq -n` object construction** — do not merge with broken JSON.
- If `hook-schemas.md` exceeds `V-CONTENTGATE-01` file LOC (167) after edits, **halt and compress**
  the #580 deferred-gap paragraph rather than expanding elsewhere — net file size must not grow
  past the hard gate.
- If `bun run scripts/checks/vcode-citation.check.ts` fails for `V-HOOK-03`, **halt** — the
  `V-HOOK-03` string must appear in `orchestrator-runtime.md` § Triage step 1b body; no exemption
  (`V-CITE-02`).
- If the round-trip test passes but leaves hook-event files on disk, **halt** — ingestion must
  delete each consumed file per the existing 1b contract.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/lib/build/claude-native-settings.test.ts` and `bun run scripts/checks/vcode-citation.check.ts` (via `bun run verify` or targeted) to confirm green baseline. — **AC**: baseline pass/fail counts quoted in completion evidence; zero pre-existing failures.
- [ ] **Write Failing Tests — wrapper record shape**: Extend `claude-native-settings.test.ts` stub-exit-1/127 tests to assert the emitted event includes `tool` ( `"Bash"` for bash hook ), `worktree` (absolute path string matching the temp project root), and `detail` (non-empty string, no stdin secrets). Add parallel assertion for the file-changes hook stub with `tool: null`. — **AC**: new assertions fail pre-fix (current events lack all three fields).
- [ ] **Write Failing Tests — triage round-trip**: Add `scripts/lib/hook-event-triage.test.ts` with a test that writes a schema-complete `tier: "error"` event under `.blackhole/hook-events/`, calls `ingestHookEvents`, and asserts one ledger row with `vcode: "V-HOOK-03"`, matching `issue_ref` from queue worktree, and the hook-event file deleted. — **AC**: test fails pre-fix (`ingestHookEvents` / `V-HOOK-03` path absent).
- [ ] **Implement — wrapper record enrichment**: Refactor `buildCommand` to emit full JSON via `jq -n` (or equivalent safe builder), resolving `worktree` with `git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel` (null when unavailable), setting `tool` from matcher (`Bash` for bash hook; `null` for file hook per schema footnote), and `detail` to a static exit-code summary (no stdin). Keep the 0/2 pass-through branch untouched. — **AC**: wrapper shape tests pass; AC-4d/4e exit-code behavior unchanged.
- [ ] **Implement — V-HOOK-03**: Add `V-HOOK-03` row to `src/references/blackhole-vcodes.md` after `V-HOOK-02`: "PreToolUse hook validator process failed before producing a decision and the call was allowed (fail-open); the `.blackhole/hook-events/` record must be ingested into findings-ledger.json" — severity `BLOCK`, site `orchestrator-runtime.md § Triage step 1b`. — **AC**: row present; `bun run scripts/checks/vcode-citation.check.ts` passes with zero exemptions.
- [ ] **Implement — hook-event-triage.ts**: Create `scripts/lib/hook-event-triage.ts` exporting `ingestHookEvents({ repoRoot, queueIssues, ledger })` that globs `.blackhole/hook-events/*.json`, maps `tier: block`→`V-HOOK-01`, `warn`→`V-HOOK-02`, `error`→`V-HOOK-03`, resolves `issue_ref` by worktree match against in-flight queue entries, appends deduped findings, deletes ingested files. — **AC**: round-trip test passes.
- [ ] **Update hook-schemas.md**: Add `error` to `tier` enum; add `hook-exec-failure` to `pattern_id` enum; document wrapper `tool: null` exception; update Failure split + Orchestrator consumption paragraphs to name `V-HOOK-03` and remove the #580 deferred-gap sentence. — **AC**: schema table lists all three tiers; `grep -c 'deferred fast-follow' src/references/hook-schemas.md` is 0 (scope: `src/references/hook-schemas.md`, no exemptions).
- [ ] **Update orchestrator-runtime.md § Triage step 1b**: Extend step 1b prose to ingest `tier: "error"` as `V-HOOK-03` (alongside existing `V-HOOK-01`/`V-HOOK-02` mappings) and reference `scripts/lib/hook-event-triage.ts` as the mechanical implementation the orchestrator invokes. — **AC**: step 1b text contains literal `V-HOOK-03`; `vcode-citation.check.ts` passes.
- [ ] **Verify Integrity**: Run `bun test scripts/lib/hook-event-triage.test.ts scripts/lib/build/claude-native-settings.test.ts`, `bun run build`, and `bun run verify`. — **AC**: all targeted tests green; verify clean; counts quoted in completion evidence.

## Sprint Contract

| Task | AC |
|---|---|
| TDD Baseline Verification | Baseline run quoted, zero pre-existing failures |
| Write Failing Tests — wrapper record shape | Assertions fail pre-fix (missing tool/worktree/detail) |
| Write Failing Tests — triage round-trip | Round-trip test fails pre-fix |
| Implement — wrapper record enrichment | Wrapper shape tests pass; exit-code pass-through unchanged |
| Implement — V-HOOK-03 | Row present; `vcode-citation.check.ts` passes, no exemption |
| Implement — hook-event-triage.ts | Round-trip test passes |
| Update hook-schemas.md | Three tiers documented; deferred-gap sentence removed |
| Update orchestrator-runtime.md | `V-HOOK-03` in step 1b; citation check passes |
| Verify Integrity | Tests + build + verify green |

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
