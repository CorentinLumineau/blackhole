---
issue: #566
plan_base_commit: c26fa70f619d06a68ed76e423fc5ed41c654c99d
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
---

# Plan - Issue #566

## Track escalation (Quick → Standard)

Router resolved `route.plan_mode: "quick"` (confidence 78). Per `planner.md` Step 2, Quick vs
Standard is self-assessed by the planner regardless of `route.plan_mode`
(`orchestrator-delegation.md` § Route-derived dispatch step 6: `plan_mode: quick`/`full` sends
**no** explicit track directive — planner decides). This plan escalates to **Standard**: the fix
is a multi-file logic addition across the orchestrator's barrier/triage protocol, a shared
JSON-extraction library, and a CLI tool, with a hard content-gate budget constraint on one target
file (`worker-schemas.md`, 950-line ceiling, 13 lines of headroom) — none of that fits "simple
bug, styling fix, or documentation update."

## AC Reassessment (per orchestrator's live evidence — read before implementing)

The issue's original 5 ACs are the correct target (reopening comment: "the ACs as written are
correct... only the closure was premature"). This plan satisfies AC #3, #4, #5 as literally
written. **AC #1 and #2's proposed *mechanism* is deliberately not implemented** — the
*durability requirement* they encode is satisfied by a channel this plan verified is already
reliable, at zero cost to the read-only agents' tool boundary. State this explicitly rather than
build the wrong layer (per team-lead's #575-cost warning on unsatisfiable/misdirected ACs).

**What was verified this session, directly against the repo, not taken on the orchestrator's
word:**

1. `router`, `reviewer`, `hunter`, `investigator` all carry `disallowedTools: [Write, Edit,
   Delete]` (confirmed: `src/agents/{router,reviewer,hunter,investigator}.md` frontmatter). A
   "read-only agent emits via `gh`" remedy needs `Bash`, which all four already have — so AC #2's
   "must not require Write" constraint is satisfiable either way. The choice below is not forced
   by the tool boundary; it is chosen because it is cheaper and covers a 4th agent (`investigator`)
   the issue never listed.
2. Every subagent's own transcript is durably persisted by the Claude Code harness at
   `~/.claude/projects/<project-slug>/<session-id>/subagents/agent-a<name>-<hash>.jsonl`,
   **regardless of the agent's tool grants** — confirmed by direct inspection of a completed
   `planner-449` transcript in this session's own `subagents/` directory (final assistant
   message contained the exact `{"status":"ready","plan_path":...}` return contract in a fenced
   ` ```json ` block). This is not a new mechanism this plan invents; it is the harness's own
   write path, already relied on by an *existing* piece of this codebase.
3. `scripts/lib/worker-json/{transcript.ts,extract.ts,validate.ts,resolve-role.ts}` already
   implement exactly this extraction (`readTranscriptTail` + `extractWorkerJson` +
   `validateWorker`), built for the Cursor `SubagentStop` hook's fallback path (`extract.ts`'s
   `extractFromHookInput`, `hook-schemas.md` § SubagentStop hook, "Extraction order" item 3).
   That hook only **validates** (blocks or allows the Cursor handoff) — it never emits the
   extracted JSON anywhere the orchestrator can consume it, and it is gated on Cursor's
   `.cursor/hooks.json` install, which this session (Claude Code, confirmed via
   `$CLAUDE_CODE_SESSION_ID` in env) does not run. So today, for a Claude Code orchestrator, the
   extraction *library* exists but nothing *invokes* it for a dropped return. That gap — not a
   missing agent-side emission — is what this plan closes.
4. Verified empirically that a raw `.jsonl` transcript cannot be fed to `extractWorkerJson`
   directly the way `readTranscriptTail` currently does for Cursor's (plain-text) transcript
   format: each JSONL line is itself a balanced `{...}` envelope
   (`{"type":"assistant","message":{...}}`), so brace-matching over the raw file finds envelope
   objects, not the worker's inner JSON. Confirmed against a real transcript: the actual return
   payload lives inside the **last** `type: "assistant"` line's `message.content[].text` field.
   This plan adds the missing JSONL-unwrapping step (Task 1) rather than assuming the existing
   function already handles it.

**Consequence for Touch-Paths**: `queue.json`'s pre-populated (router-time) `touch_paths` for
this issue lists `src/agents/{reviewer,router,hunter}.md`. This plan does **not** touch any of
the three, and does not touch `investigator.md` either — see the Touch-Paths section below for
the replacement list and the hot-file-contention rationale (team-lead flagged `reviewer.md` as
contended with #449/#603 in this wave).

**Explicitly out of scope** (surfaced later on the same issue thread, not part of the original 5
ACs, and a different failure class from "read-only agent return dropped"):

- The `worker-492` "rung-1 uncommitted worktree" sub-class (an `implementer` failure — `write`
  capability, different durability ladder) and its proposed post-barrier `git status`
  worktree-inspection step.
- The `worker-consistency` inbound-`SendMessage`-latency finding — the issue's own follow-up
  comment retracted this as a loss and reclassified it as latency, with a different prescription
  (response-window contract, orchestrator ack) that this plan does not implement.

Both are real, both are already recorded on the issue thread for a future pass; bundling either
into this fix risks exactly the scope-creep this campaign's V-SCOPE-01/V-PARETO-01 gates exist to
catch, and neither blocks closing the original 5 ACs. Recommend a follow-up issue if the next
wave doesn't already have one open for them.

## Objective

Teach the orchestrator's background-worker barrier to treat a dropped return from a read-only
worker (`router`, `reviewer`, `hunter`, `investigator`) as **recoverable**, not lost: distinguish
"return arrived" / "worker signaled completion but no return arrived" / "neither arrived" at
Triage, and on the middle case, recover the return from the worker's own durably-persisted Claude
Code transcript before falling back to a name-addressed `SendMessage` re-request. Never silently
collapse a recoverable drop into "worker returned nothing to report."

## Touch-Paths

- `scripts/lib/worker-json/transcript.ts` — add `extractLastAssistantText()`
- `scripts/validate-worker-json.ts` — add `--recover-transcript <path> --role <role>` CLI mode
- `scripts/validate-worker-json.test.ts` — tests for both of the above
- `src/references/orchestrator-runtime.md` — § Background worker barrier / Triage: three-case
  distinction + recovery ladder
- `src/references/recovery-protocol.md` — new `§10 Dropped worker return recovery`
- `src/references/orchestrator-delegation.md` — § Worker spawn model: mandatory deterministic
  spawn `name:` convention
- `src/references/worker-schemas.md` — § Barrier triage: one cross-reference bullet only (budget
  constraint below), plus all generated dist trees per `scripts/lib/build/targets.ts`

**Not touched, deliberately** (see AC Reassessment): `src/agents/router.md`,
`src/agents/reviewer.md`, `src/agents/hunter.md`, `src/agents/investigator.md`,
`src/agents/orchestrator.md` (already a pure pointer to `orchestrator-runtime.md` — verified, no
edit needed), `src/references/checkpoint-protocol.md` (the `## In-flight workers` row format
`"<role> on #<issue>"` already makes the spawn `name` derivable as `<role>-<issue>`; no new field
needed there).

## Documentation Impact

`docs_impact: true` (router). This plan's Touch-Paths **are** the affected documentation — these
`src/references/*.md` files are the campaign's own protocol specification, not a separate
concern from the code change. No companion `documentation/` tree file needs updating:

- `ARCHITECTURE.md` § Active Constraints: the design/analyze-route staging mechanism
  (`planner.md` §4.8 Trigger A / Step 4 Trigger B) is not reachable from a Standard-track plan —
  not applicable.
- `DESIGN.md`: no UI surface touched — not applicable.
- `documentation/reference/product-principles.md`: read (gated by
  `docs_governance.companion_files: true`, confirmed in `.blackhole/config.json`).
  `rulings_revision: 4`. All three active rulings (R-001 documentation-integration-floor, R-002
  merge-mode-no-default, R-003 decision-gates-carry-an-executive-summary) checked — none
  constrains orchestrator recovery behavior or `src/references/` edits. `ruling_conflicts: []`.
- No new `documentation/decisions/ADR-*.md`: search-before-write performed (grepped
  `documentation/` for "subagent transcript" / "return channel" / "dropped return" / "worker
  return" — no match, confirming no existing doc to update). This plan's mechanism choice is an
  implementation detail within the existing recovery framework (`recovery-protocol.md` already
  has 9 numbered sections of exactly this kind of protocol detail), not a novel architectural
  decision requiring the Design Track's ADR machinery.

## Critical Files

- `scripts/validate-worker-json.ts` — the exact validator a live Cursor `SubagentStop` hook
  invokes via `templates/hooks/subagent-stop-validate.json` (`failClosed: true`); a regression
  here blocks every Cursor subagent handoff, not just this recovery path. The new CLI mode must
  be strictly additive — existing `--hook`/`--role --file`/`--role --json` behavior must be
  provably unchanged (Task 5's regression check).
- `scripts/lib/worker-json/transcript.ts` — shared by the same Cursor hook path
  (`extractFromHookInput` → `readTranscriptTail`). The new `extractLastAssistantText()` must be
  additive (new export), never a modification of `readTranscriptTail`'s existing signature or
  behavior.

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| JSON-from-text extraction | `extractWorkerJson()` (fenced ` ```json ` block, else last balanced `{...}`) | `scripts/lib/worker-json/extract.ts` — reuse verbatim, do not re-implement (`V-INT-02`) |
| Per-role schema validation | `validateWorker(role, data)` dispatching to `validators/<role>.ts` | `scripts/lib/worker-json/validate.ts` — reuse verbatim |
| Transcript byte-tail read | `readTranscriptTail(path, maxBytes)` | `scripts/lib/worker-json/transcript.ts` — reuse verbatim; new code adds a JSONL-unwrap step in front of it, not a replacement |
| CLI arg parsing style | Manual `for` loop over `argv`, no dependency, flags via `arg === '--x' && argv[i+1]` | `scripts/validate-worker-json.ts` `parseCliArgs()` — extend in the same style |
| Test style for this module | `describe`/`test` blocks, `fs.mkdtempSync(path.join(os.tmpdir(), '<label>-'))` + `afterEach` cleanup, one `describe` per function | `scripts/validate-worker-json.test.ts` — follow the existing `readTranscriptTail`/`extractFromHookInput` `describe` blocks exactly |
| Atomic write for durable state | `<file>.tmp` + `mv`, never partial-write | `blackhole-state.md` § Write protocol — **not invoked by this plan**: no queue/ledger/plan-file writes happen here, only a read-and-print recovery script; noted so a future edit doesn't assume this plan wrote durable state it didn't |
| `notes:` free-form provenance tags | e.g. `awaiting-ruling-recheck`, `blocked-escalated:<class>:<reason>` | `queue-dag.md` — this plan adds three more values (`recovered-via-transcript`, `recovered-via-resend`, `lost-respawned`) to the same existing free-form field, not a new schema field |
| `§N` numbered cross-reference style | `recovery-protocol.md` already has `§1`–`§9`; new content is `§10`, cross-linked from `orchestrator-runtime.md` by name, not restated | `recovery-protocol.md` |
| Content-gate budget | `CONTENT_GATE_BUDGETS['src/references/worker-schemas.md'] = { maxSectionLoc: 179, maxFileLoc: 950 }`, current 937 LOC (13 headroom) | `scripts/lib/build/facts.ts` — hard `bun run verify` BLOCK past 950; this plan's edit to `worker-schemas.md` must add ≤10 net lines |

## Task Breakdown

- [ ] **TDD Baseline Verification**: `with-test-lock bun test` and `with-test-lock bun run
  verify` to confirm current green baseline before any edit; quote pass/fail counts. — **AC**:
  baseline counts recorded in completion evidence, 0 failures.
- [ ] **Write Failing Tests — `extractLastAssistantText`**: add a `describe('extractLastAssistantText')`
  block to `scripts/validate-worker-json.test.ts` (import from the new export) covering: (a) a
  well-formed multi-line JSONL fixture where the last `type: "assistant"` line's
  `message.content[].text` contains a fenced ` ```json ` block — asserts the exact text is
  returned; (b) a byte-tail-truncated leading line that fails `JSON.parse` — asserts it is
  skipped without throwing and the correct last-assistant text is still returned; (c) a JSONL
  fixture with no `type: "assistant"` lines — asserts `null`; (d) a JSONL fixture whose last
  assistant line has only `type: "tool_use"` content blocks (no `text`) — asserts `null` (a
  content-less final turn is not a recoverable return; the recovery ladder falls through to the
  `SendMessage` re-request, it does not synthesize an answer from an earlier turn). — **AC**:
  tests exist and fail (`extractLastAssistantText` not yet exported).
- [ ] **Implement `extractLastAssistantText`**: in `scripts/lib/worker-json/transcript.ts`, split
  input on `\n`, parse each non-empty line with `try { JSON.parse(line) } catch { continue }`
  (silently skips a truncated leading line from a byte-tail read), filter `type === 'assistant'`,
  take the last match, join `message.content[]` entries where `type === 'text'` with no
  separator, return the joined string or `null` if empty/absent. Export alongside
  `readTranscriptTail`. — **AC**: all 4 new tests pass; existing `readTranscriptTail` tests
  unmodified and still pass.
- [ ] **Write Failing Tests — `--recover-transcript` CLI mode**: add a
  `describe('recover-transcript CLI mode')` block covering: (a) valid transcript + matching role
  → stdout is the exact validated JSON object, exit 0; (b) transcript path does not exist → exit
  1, non-empty stderr; (c) transcript has no assistant JSON → exit 1, non-empty stderr; (d)
  transcript's extracted JSON fails role-schema validation (e.g. a `router` transcript missing
  `route.task_type`) → exit 1, stderr lists the validation errors (reuse
  `printValidationErrors`). Call the CLI's exported functions directly (not `Bun.spawn`), matching
  this file's existing test style for `runCli`. — **AC**: tests exist and fail (flag not yet
  parsed).
- [ ] **Implement `--recover-transcript` CLI mode**: extend `parseCliArgs()` with
  `--recover-transcript <path>` and reuse the existing `--role <role>` flag; in `main()`, when
  both are present (and `--hook`/`--file`/`--json` absent), run: `readTranscriptTail(path,
  200_000)` → on `null`, stderr `"transcript not found or unreadable: <path>"`, exit 1 →
  `extractLastAssistantText(tail)` → on `null`, stderr `"no assistant message found in
  transcript"`, exit 1 → `extractWorkerJson(text)` (existing, throws) → catch, stderr the error
  message, exit 1 → `validateWorker(role, json)` → on non-empty errors, `printValidationErrors`,
  exit 1 → else `console.log(JSON.stringify(json))`, exit 0. — **AC**: all 4 new tests pass;
  `bun run scripts/validate-worker-json.ts --hook` and `--role --file`/`--role --json` modes
  provably unchanged (existing test suite for those modes still green, 0 modified assertions).
- [ ] **Formalize the spawn-name convention**: in `orchestrator-delegation.md` § Worker spawn
  model, add: every background `Agent` spawn for a campaign worker (`router`, `planner`,
  `implementer`, `reviewer`, `investigator`, `hunter`) MUST pass an explicit `name:
  "<role>-<issue-number>"` (matching the existing `## In-flight workers` row convention
  `"<role> on #<issue>"` in `checkpoint-protocol.md`, no new field there) — this is what makes a
  worker's Claude Code subagent transcript deterministically locatable at recovery time
  (`agent-a<name>-*.jsonl`). — **AC**: the literal string `name: "<role>-<issue-number>"` (or
  equivalent unambiguous instruction) is present in the section; `bun run build` and `bun run
  verify` still pass (no cross-reference-integrity break).
- [ ] **Add the three-case Triage distinction + recovery ladder**: in `orchestrator-runtime.md` §
  Background worker barrier → Triage, add: (A) return arrived → existing step 1 unchanged; (B)
  worker signaled completion (idle/available notification or harness completion signal) but no
  return payload arrived → run the recovery ladder below, then treat the recovered JSON
  identically to case A; (C) neither signal arrived → still genuinely in-flight, no recovery
  attempted, barrier keeps waiting. Recovery ladder for case B, stop at first success: (1) if
  `$CLAUDE_CODE_SESSION_ID` is set, glob
  `~/.claude/projects/*/$CLAUDE_CODE_SESSION_ID/subagents/agent-a<name>-*.jsonl` (the exact
  `name` this worker was spawned with, previous task); on more than one match, take the most
  recently modified; run `bun run scripts/validate-worker-json.ts --recover-transcript <path>
  --role <role>`; exit 0 → parse stdout as the recovered return, tag `notes:
  recovered-via-transcript`. (2) On step 1's absence/failure (unset env var, empty glob, or
  non-zero script exit), `SendMessage` the worker by its spawn `name` asking it to re-emit its
  final status JSON verbatim; wait for the next idle/completion signal; retry step 1 once against
  any new transcript content; on success, tag `notes: recovered-via-resend`. (3) If both fail,
  classify **Permanent** (§ Error Classification), append a Failed-Approaches entry naming the
  worker and both failed recovery attempts, tag `notes: lost-respawned`, and re-spawn the worker
  fresh rather than loop. Cross-reference `recovery-protocol.md` §10 for the full retrieval-path
  table, do not restate it here. — **AC**: the section contains all three case labels and cites
  `--recover-transcript`; `bun run build` regenerates every dist mirror without a
  cross-reference-integrity failure (`bun run verify`).
- [ ] **Add `recovery-protocol.md` §10**: new `## §10 Dropped worker return recovery` section
  documenting: the failure signature observed this session (idle/completion notification
  delivered for all workers in a batch, return payload delivered for none — 8/8 then 7/7 across
  two turns); the three retrieval paths from the original issue body and their **observed**
  outcomes — completion-notification payload (never carries the return; notification and return
  are independent channels), mailbox/`SendMessage` re-request (succeeded once, failed once in
  the same session — not guaranteed, use as the second rung only), on-disk transcript read
  (reliable when `$CLAUDE_CODE_SESSION_ID` is set; **caveat: an undocumented Claude Code harness
  internal, not a public contract — if the `agent-a<name>-*.jsonl` path convention stops matching
  after a harness upgrade, the glob returns empty and step 1 no-ops safely into the
  `SendMessage` fallback; file a fast-follow issue rather than hand-patching the glob pattern**);
  the terminal both-failed case pointing at the existing Failed-Approaches log
  (`checkpoint-protocol.md` § Failed-Approaches Log). — **AC**: `§10` heading present; a
  bidirectional cross-reference exists between this section and `orchestrator-runtime.md`'s new
  Triage text (grep both files for each other's filename).
- [ ] **Add the worker-schemas.md cross-reference (budget-constrained)**: under § Barrier triage,
  add one bullet: "**Missing return (recoverable):** when a worker signals completion but no
  return arrives, see `orchestrator-runtime.md` § Background worker barrier → Triage and
  `recovery-protocol.md` §10 — never collapse into 'worker returned nothing to report'." —
  **AC**: `wc -l src/references/worker-schemas.md` ≤ 950 after the edit; net added lines ≤ 10 (of
  the 13-line headroom measured at plan time); `bun run verify`'s content-gate check
  (`V-CONTENTGATE-01`) passes.
- [ ] **Regenerate dist trees**: `bun run build`. — **AC**: exit 0; `git status --porcelain`
  shows only the expected mirrors for the 6 edited source files (per `scripts/lib/build/targets.ts`
  — `.claude/`, `.cursor/`, `plugins/blackhole/`, `plugins/blackhole-claude/`, `skills/`,
  `agents/`, `codex-*`, `.agents/build/`, root `references/`, as applicable to each source file's
  own target set); no unexpected file outside that set.
- [ ] **Verify Integrity**: `with-test-lock bun test` and `with-test-lock bun run verify` full
  suite green; confirm no coverage regression on `scripts/lib/worker-json/transcript.ts` or
  `scripts/validate-worker-json.ts` vs. the TDD-baseline measurement (`V-TEST-09`). — **AC**: 0
  test failures; `bun run verify` exit 0; coverage on both changed files ≥ baseline, quoted in
  completion evidence.

## Execution Strategy & Stop Conditions

- If `$CLAUDE_CODE_SESSION_ID` is unset in the orchestrator's Bash environment at recovery time
  → **skip the transcript glob entirely** (do not attempt it, do not error) and go straight to
  the `SendMessage` re-request rung. This is a harness-capability check, not a fault.
- If the transcript glob matches more than one file for the same worker `name` (name reuse across
  turns) → take the most recently modified match only; if `mtime` is tied/unavailable → **abort
  transcript recovery for that worker** and fall through to `SendMessage` re-request rather than
  risk applying a stale prior-turn return.
- If `scripts/validate-worker-json.ts --recover-transcript` exits non-zero for any reason
  (missing file, no assistant text, extraction failure, schema-validation failure) → **do not
  retry the same file** — proceed immediately to the `SendMessage` re-request rung.
- If both recovery rungs fail for a worker → **classify Permanent, append a Failed-Approaches
  entry, tag `notes: lost-respawned`, and re-spawn fresh** — never leave the issue silently stuck
  `in-flight` past this point; the existing Blocked-Iteration Escalation counter is unaffected
  and still applies.
- If the `worker-schemas.md` diff exceeds 10 net added lines → **cut content back under the
  line before proceeding** — crossing the 950-line ceiling is a `bun run verify` hard BLOCK
  (`V-CONTENTGATE-01`), not a warning to fix later.
- If `bun run build` produces any dist-tree diff outside the expected mirror set for the 6 edited
  source files → **stop and treat as a build-script defect** — never hand-patch a generated
  file to make the diff look right.
- If the Critical-File regression check (existing `--hook`/`--file`/`--json` CLI modes) shows any
  behavior change → **stop and revert the CLI-mode addition**, redesign as a fully separate code
  path before re-attempting — a live Cursor hook's `failClosed: true` behavior must never be
  collaterally altered by this fix.

## Sprint Contract

Definition of done is the per-task `— **AC**:` conditions above, restated:

1. `extractLastAssistantText` correctly isolates the final assistant turn's text from a raw
   Claude Code subagent `.jsonl` transcript, handling a truncated leading line and a text-less
   final turn.
2. `scripts/validate-worker-json.ts --recover-transcript <path> --role <role>` prints the
   recovered, schema-validated worker JSON to stdout on success and fails loudly (non-zero exit,
   stderr message) on every failure mode, with zero change to existing CLI modes.
3. `orchestrator-runtime.md` explicitly distinguishes the three Triage cases and specifies a
   two-rung recovery ladder (transcript read, then name-addressed re-request) before any
   "worker produced neither" conclusion.
4. `recovery-protocol.md` §10 records the failure signature, all three original retrieval paths
   with their observed outcomes, and the terminal both-failed handling.
5. `orchestrator-delegation.md` mandates the deterministic spawn-name convention the recovery
   ladder depends on.
6. Full test suite and `bun run verify` green, `bun run build` clean, no coverage regression on
   changed files.

Tasks with no narrower AC than "tests and linters pass" (dist regeneration, integrity
verification) use that as their definition of done.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no persisted-state schema change; the new `notes:` values are free-form-field literals per the existing `queue-dag.md` convention, not a schema addition |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries an inline `— **AC**:` |
| `critical_files_exist` | PASS — both `## Critical Files` paths (`scripts/validate-worker-json.ts`, `scripts/lib/worker-json/transcript.ts`) verified present on disk at plan time |
| `mitigation_concrete` | PASS — every `## Execution Strategy & Stop Conditions` bullet pairs its risk to a testable "if X then skip/abort/revert/stop" action, no bare "monitor"/"be careful" language |

## References

- Issue: https://github.com/CorentinLumineau/blackhole/issues/566 (title, body, and all 7
  comments read in full before planning)
- `scripts/lib/worker-json/transcript.ts`, `extract.ts`, `validate.ts`, `resolve-role.ts`,
  `types.ts` — existing extraction/validation primitives reused, not re-implemented (`V-INT-02`)
- `scripts/validate-worker-json.ts`, `scripts/validate-worker-json.test.ts` — CLI + test
  extension site
- `src/references/hook-schemas.md` § SubagentStop hook — the existing (Cursor-only) consumer of
  the same extraction library; confirms the "Extraction order" precedent this plan follows
- `src/references/orchestrator-runtime.md` §§ Background worker barrier, Error Classification
- `src/references/recovery-protocol.md` §§1–9 (existing numbered-section convention this plan's
  §10 follows)
- `src/references/orchestrator-delegation.md` § Worker spawn model
- `src/references/checkpoint-protocol.md` § In-flight workers (row format the spawn-name
  convention derives from, unchanged by this plan)
- `scripts/lib/build/facts.ts` `CONTENT_GATE_BUDGETS` — `worker-schemas.md` 950-line hard
  ceiling, 937 measured at plan time (13 headroom)
- `documentation/reference/product-principles.md` (`rulings_revision: 4`, checked, no conflicts)
- Live evidence verified this session: `~/.claude/projects/-home-clumineau-e-xpertsolutions-lan-Documents-Git-perso-blackhole/1fcecd3f-b9a3-4449-b3b8-d4ac9ccd30bd/subagents/agent-a1a50142e3d155cda.jsonl`
  (confirmed final-assistant-text extraction works); `$CLAUDE_CODE_SESSION_ID` env var present
  in this session's Bash environment and matches its own project-slug session directory
