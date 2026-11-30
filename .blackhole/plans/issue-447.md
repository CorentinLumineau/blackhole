---
issue: #447
plan_base_commit: ca7ad1e
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 2
---

# Plan - Issue #447

## Objective

Ship a real PreToolUse safety gate for unattended workers: both redistributable plugin bundles
(`plugins/blackhole/`, `plugins/blackhole-claude/`) get a `hooks/hooks.json` wiring `PreToolUse`
matchers for `Bash` and `Write|Edit` to two hook scripts that block destructive commands / secret
and system-path writes before they execute, record every match durably (independent of the
calling agent's own cooperation), and hand the record to the orchestrator so a BLOCK-tier refusal
is never silent. Destructive-command and sensitive-path patterns live as JSON data, not inlined
conditionals (OCP) — and the file-write pattern set is the single shared artifact issue #448
consumes for its pre-`git add` staging check (V-INT-02, V-DRY-01).

**Track rationale**: multi-file build-pipeline change (new hook scripts + pattern data + a new
build-tree copy function + two new drift-detection facts constants + a new V-code pair + an
orchestrator triage step) — clears Standard by a wide margin, matches the `track: standard`
directive already given.

**Pareto gate**: Gain = 8 (high — audit's own Priority-64 ranking, the single highest-priority
gap across 273 classified mechanisms; the only class of gate in the whole campaign that fires
*before* damage lands, per the issue's own "why it matters" framing). Effort = 5 (m — genuine
investigation surfaces a real multi-file mechanism, not the `size:s`/effort:3 the queue label
implied before analysis). Priority = 8 × (11 − 5) = **48** ≥ 30. Gate passes comfortably even
under the more conservative effort estimate.

**Rulings check**: `documentation/reference/product-principles.md` read, `rulings_revision: 2`.
R-001 (documentation-integration floor) does not apply — this plan adds no `documentation/` tree
content and does not reduce blackhole's existing doc-governance posture. `ruling_conflicts: []`.

## Touch-Paths

New files (SSOT, hand-authored, not compiled through the `src/` markdown pipeline — raw
JSON/JS content would be corrupted by `processFile`'s trailing `<!-- GENERATED -->` marker, so
these live under `templates/hooks/`, the existing precedent for verbatim-copied hook content):

- `templates/hooks/pretooluse/hooks.json`
- `templates/hooks/pretooluse/patterns/bash-patterns.json`
- `templates/hooks/pretooluse/patterns/file-patterns.json`
- `templates/hooks/pretooluse/utils/pattern-loader.js`
- `templates/hooks/pretooluse/utils/hook-event-log.js`
- `templates/hooks/pretooluse/validate-bash-command.js`
- `templates/hooks/pretooluse/validate-file-changes.js`
- `scripts/checks/hooks.check.ts`
- `scripts/verify.hooks.test.ts`
- `scripts/hooks-validate-bash.test.ts`
- `scripts/hooks-validate-file.test.ts`

Modified files:

- `scripts/lib/build/trees.ts` — new `copyHooksDir(destRoot)`, called from `compileGeminiTree`
  next to the existing `copyTemplatesDir(destRoot)` call.
- `scripts/lib/build/facts.ts` — `EXPECTED_CHECK_COUNT` 36 → 38; `VCODE_TABLE_ROW_COUNT` 62 → 64.
- `src/references/blackhole-vcodes.md` — add `V-HOOK-01` (BLOCK), `V-HOOK-02` (WARN) rows.
- `src/references/worker-schemas.md` — new `## PreToolUse hook events (.blackhole/hook-events/)`
  section.
- `src/references/orchestrator-runtime.md` — new Triage step 1b (hook-event ingestion).

`src/references/*.md` entries above, plus all generated dist trees per
`scripts/lib/build/targets.ts`. `templates/hooks/pretooluse/**` is a build source reached by
`compileGeminiTree`; its generated copies (`plugins/blackhole/hooks/**`,
`plugins/blackhole-claude/hooks/**`, `.agents/build/hooks/**` as a side effect of the shared
tree-compiler call site) are likewise generated output of `bun run build`, never hand-edited.

**Explicitly out of scope** (do not touch): `src/agents/implementer.md` (owned by #448 — the
orchestrator's coordination note reserves it); `.claude/` (compileClaudeNativeTarget), `.cursor/`
(compileCursorTarget), top-level `agents/`/`skills/`/`references/` (compileSkillsTarget),
`codex-agents/`/`codex-skills/` (compileCodexTarget), and root `.claude-plugin/` — see Design
Decision 1 below for why these are deliberately not reached.

## Critical Files

- `scripts/lib/build/trees.ts` — shared by all three `compileGeminiTree` call sites
  (`plugins/blackhole`, `plugins/blackhole-claude`, `.agents/build/`); a mistake here silently
  breaks or omits hooks across every marketplace-facing target at once.
- `scripts/lib/build/facts.ts` — `VCODE_TABLE_ROW_COUNT`/`EXPECTED_CHECK_COUNT` are
  drift-detection constants (`ground-truth.check.ts`); an off-by-one here fails CI for an
  unrelated future PR, not this one.
- `templates/hooks/pretooluse/patterns/*.json` — the actual safety boundary; a malformed or
  overly-narrow pattern is the exact "hallucinated command with zero interception" scenario this
  issue exists to close.
- `templates/hooks/pretooluse/validate-bash-command.js`,
  `templates/hooks/pretooluse/validate-file-changes.js` — a bug here either fails open (silently
  reintroduces the gap) or fails closed on a false positive (stalls every future tool call in an
  unattended worker with no human watching to unblock it — see Execution Strategy below).

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| Verbatim (non-templated) shipped content | `copyTemplatesDir`-style `fs.cpSync(src, dest, {recursive:true})`, no `processFile` pass | `scripts/lib/build/trees.ts:copyTemplatesDir` (existing) — `copyHooksDir` mirrors it exactly for `templates/hooks/pretooluse/` → `<destRoot>/hooks/` |
| Cross-target doc citation | `{{AGENT_DIR}}` placeholder, resolved per compile target by `compileContent` | Established in `blackhole-protocol.md`, `blackhole-state.md`, `orchestrator-dispatch.md`, `campaign-prompt.md`, `orchestrator-delegation.md` — reused verbatim in `worker-schemas.md`'s new section, first use in that file |
| Worker-writable, orchestrator-consumed side channel | Durable file(s) under `.blackhole/`, written by non-agent code, read+cleared by orchestrator Triage — never written by the agent/worker process, never mutated by parallel batches | `resume-request.json` (`worker-schemas.md` § SubagentStop resume hook) is the precedent; `.blackhole/hook-events/` follows the same shape but as one-file-per-event (not a single merged record) since concurrent worktrees must not race on read-modify-write of a shared file |
| Static structural check | One `scripts/checks/{domain}.check.ts` exporting `runChecks(): CheckResult[]`, glob-discovered by `scripts/verify.ts`, paired with `scripts/verify.{domain}.test.ts` | `config-gate.check.ts` / `verify.config-gate.test.ts` is the modeled pair for `hooks.check.ts` / `verify.hooks.test.ts` |
| Behavioral hook test (spawn + stdin) | `Bun.spawn` invoking the script under test, feeding hook-shaped JSON on stdin, asserting exit code + stdout JSON | `scripts/validate-worker-json.test.ts`'s `--hook` mode tests are the modeled pattern |
| Drift-detection constants | `VCODE_TABLE_ROW_COUNT` / `EXPECTED_CHECK_COUNT` in `scripts/lib/build/facts.ts`, independently cross-checked against a filesystem/table scan by `ground-truth.check.ts` / `verify.ts` | Any V-code table row addition or check-file addition bumps the matching constant in the same PR — `ground-truth.md` |
| **#448 coordination (shared pattern data)** | Canonical SSOT: `templates/hooks/pretooluse/patterns/file-patterns.json` (repo-root-relative, always present in blackhole's own checkout). Mirror copies land at `{{AGENT_DIR}}/hooks/patterns/file-patterns.json` for `.claude`-marketplace and Gemini-family targets only (see Design Decision 1) | #448 (`src/agents/implementer.md`'s pre-`git add` check) MUST read this file rather than defining a second sensitive-filename list. Shape: `{"version":1,"blockedSystemPaths":[...],"pathTraversal":[...],"sensitiveFiles":[{"id":..,"pattern":<JS-regex-source>,"flags":"i","reason":..}]}` — #448 needs only the `sensitiveFiles` array. Sequencing: #448 should merge **after** this PR lands (the file and its schema must exist and be stable before something cites it) |

## Database/API Schema Changes

New schemas introduced by this issue (no existing schema is modified):

| Artifact | Before | After |
|---|---|---|
| `plugins/blackhole/hooks/`, `plugins/blackhole-claude/hooks/` | absent | `hooks.json` (`PreToolUse` matchers for `Bash`, `Write\|Edit`), `patterns/bash-patterns.json`, `patterns/file-patterns.json`, `utils/pattern-loader.js`, `utils/hook-event-log.js`, `validate-bash-command.js`, `validate-file-changes.js` |
| `hooks.json` shape | n/a | `{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"bun run ${CLAUDE_PLUGIN_ROOT}/hooks/validate-bash-command.js","timeout":5}]},{"matcher":"Write\|Edit","hooks":[{"type":"command","command":"bun run ${CLAUDE_PLUGIN_ROOT}/hooks/validate-file-changes.js","timeout":5}]}]}}` |
| `bash-patterns.json` shape | n/a | `{"version":1,"blockPatterns":[{"id":str,"pattern":<regex-source>,"flags":str,"reason":str}, ...],"warnPatterns":[...]}` |
| `file-patterns.json` shape | n/a | `{"version":1,"blockedSystemPaths":[...],"pathTraversal":[...],"sensitiveFiles":[...]}` (same per-entry shape as above) |
| `.blackhole/hook-events/<event-id>.json` | absent | New schema — see Task 9 / `worker-schemas.md` addition. One file per block/warn event, worktree-independent unique filename (e.g. `<iso-ts>-<pid>-<rand>.json`) |
| `blackhole-vcodes.md` table | 62 rows | 64 rows (+`V-HOOK-01` BLOCK, +`V-HOOK-02` WARN) |
| `scripts/lib/build/facts.ts` | `EXPECTED_CHECK_COUNT = 36`, `VCODE_TABLE_ROW_COUNT = 62` | `38`, `64` |

## Execution Strategy & Stop Conditions

- **Fail-closed only on pattern-load failure.** If either `patterns/*.json` fails to parse at
  hook-invocation time, `validate-bash-command.js`/`validate-file-changes.js` denies the tool
  call unconditionally (cannot tell safe from dangerous without pattern data) — matches
  mercure's own `runHook(main, { critical: true })` precedent. This is a deliberate,
  documented trade-off (liveness for safety) that is safe in practice **only because** Task 7's
  static check (`hooks.check.ts`) validates both pattern files at `bun run scripts/verify.ts`
  time, so a malformed pattern file should never reach a shipped build. If Task 7 is skipped or
  weakened, this stop condition's safety argument no longer holds — do not ship without it.
- **Fail-open, per-check, on dynamic-check plumbing failure.** If `git rev-parse --show-toplevel`
  fails (e.g. invoked outside a git context), skip only the outside-worktree sub-check (log a
  stderr warning) — do not fail the entire hook closed. The static system-path/sensitive-file
  checks do not depend on git and must still run.
- **If `bun run build` fails after wiring `copyHooksDir`**, do not hand-edit any dist tree to
  work around it — fix `trees.ts`/`paths.ts` and rebuild. Dist trees are generated output; a
  hand-patch would silently diverge from the next real build.
- **If bumping `VCODE_TABLE_ROW_COUNT`/`EXPECTED_CHECK_COUNT` causes `ground-truth.check.ts` or
  `verify.ts`'s count-mismatch warning to fire for an unrelated reason** (e.g. the actual counts
  don't land on 64/38), stop and recount — do not adjust the constant to match an unexplained
  scan result blindly; recount the source table/check directory first.
- **Do not extend scope to `.claude/` native, Cursor, skills.sh, or Codex targets** (Design
  Decision 1) — if mid-implementation this looks necessary for #448 to function inside this
  repo's own dogfooding loop, stop and flag it as a follow-up rather than silently widening this
  PR's Touch-Paths.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` and `bun run scripts/verify.ts` before any
  change. — **AC**: both commands run; pass/fail counts quoted in the completion evidence
  (`verify.ts` currently reports 36 checks passing).
- [ ] **Write failing build-pipeline test**: Add `scripts/verify.hooks.test.ts` asserting
  `plugins/blackhole/hooks/hooks.json` and `plugins/blackhole-claude/hooks/hooks.json` exist,
  parse as JSON, and contain a `PreToolUse` array with matchers `Bash` and `Write|Edit`; and that
  `hooks/patterns/bash-patterns.json` / `hooks/patterns/file-patterns.json` exist under both
  roots and parse as JSON. — **AC**: test file exists and fails (files don't exist yet) for the
  expected reason.
- [ ] **Write failing behavioral tests**: Add `scripts/hooks-validate-bash.test.ts` (spawns
  `templates/hooks/pretooluse/validate-bash-command.js` via `Bun.spawn`, feeds hook-shaped stdin
  JSON for one representative command per class: `rm -rf /` → deny/exit 2; `git push --force` →
  allow/exit 0 + warn record; a benign `ls` → allow/exit 0, no record) and
  `scripts/hooks-validate-file.test.ts` (same idiom for `validate-file-changes.js`: write to
  `/etc/passwd` → deny; write outside the worktree root → deny; write to `.env` → allow + warn
  record; write to `src/foo.ts` inside the worktree → allow, no record). — **AC**: both test
  files exist and fail (scripts don't exist yet) for the expected reason.
- [ ] **Author pattern JSON data**: Write `templates/hooks/pretooluse/patterns/bash-patterns.json`
  (block tier: root/home `rm -rf`, raw disk writes, `mkfs`, `dd ... of=/dev`, `curl|sh`,
  `wget|sh`, fork bomb, `chmod 777 /`; warn tier: `git push --force`, `git reset --hard`,
  `git clean -fd`, `npm publish`, SQL `drop`/`truncate`, secret-looking literals in the command
  string) and `templates/hooks/pretooluse/patterns/file-patterns.json` (`blockedSystemPaths`:
  `/etc/`, `/usr/`, `/var/`, `/root/`, `/(s)?bin/`, `/boot/`, `/proc/`, `/sys/`,
  `C:\Windows\`/`C:\Program Files`; `pathTraversal`: `../`, `..\`; `sensitiveFiles`: `.env`(+
  suffixed), `credentials.json`, `secrets.json`, `.pem`, `.key`, `.crt`, `id_rsa*`,
  `id_ed25519*`, `.ssh/`, `.aws/credentials`, `.netrc`, `.npmrc`, `.pypirc`). Every entry has
  `id`, `pattern` (JS regex source string), `flags`, `reason`. — **AC**: both files parse via
  `bun -e 'JSON.parse(await Bun.file(path).text())'`; every `pattern` string compiles via
  `new RegExp(pattern, flags)` without throwing (a small inline validation script, not shipped).
- [ ] **Implement hook scripts**: `templates/hooks/pretooluse/utils/pattern-loader.js` (loads +
  compiles the two pattern JSON files, relative to its own `__dirname` — no `${CLAUDE_PLUGIN_ROOT}`
  dependency for *loading*, only the `hooks.json` `command` field needs it to locate the entry
  script); `templates/hooks/pretooluse/utils/hook-event-log.js` (resolves the main clone via
  `git rev-parse --git-common-dir`, writes one uniquely-named JSON file per event to
  `<main-clone>/.blackhole/hook-events/`, per the schema in Task 9); `validate-bash-command.js`
  (block tier → `decision: "deny"`, exit 2, log event; warn tier → allow, exit 0, log event; no
  match → allow, exit 0, no event); `validate-file-changes.js` (blocked system path / path
  traversal / outside-worktree → deny; sensitive filename → allow + warn event; no match → allow,
  no event). — **AC**: Task 3's behavioral tests now pass.
- [ ] **Wire build pipeline**: add `copyHooksDir(destRoot)` to `scripts/lib/build/trees.ts`
  (`fs.cpSync(path.join(templatesDir, 'hooks', 'pretooluse'), path.join(destRoot, 'hooks'), {
  recursive: true })`), call it from `compileGeminiTree` next to the existing
  `copyTemplatesDir(destRoot)` line. — **AC**: Task 2's build-pipeline test now passes; `bun run
  build` produces `plugins/blackhole/hooks/hooks.json` and
  `plugins/blackhole-claude/hooks/hooks.json` on disk (also `.agents/build/hooks/hooks.json` as
  a side effect of the shared call site — expected, not a defect).
- [ ] **Add static structural check**: `scripts/checks/hooks.check.ts` exporting `runChecks()`
  returning two `CheckResult`s — one verifying `hooks/hooks.json` exists, parses, and its
  `PreToolUse` array covers both `Bash` and `Write|Edit` matchers in **both**
  `plugins/blackhole/` and `plugins/blackhole-claude/`; one verifying both `patterns/*.json`
  files exist, parse, and every entry's `pattern`+`flags` compiles as a `RegExp` in **both**
  roots. Pair with `scripts/verify.hooks.test.ts` extended to cover the check module itself (not
  just file presence). Bump `EXPECTED_CHECK_COUNT` 36→38 in `scripts/lib/build/facts.ts`. —
  **AC**: `bun run scripts/verify.ts` reports 38 checks, all passing, no count-mismatch warning.
- [ ] **Document V-HOOK-01/02**: add both rows to `src/references/blackhole-vcodes.md`'s table
  (`V-HOOK-01` BLOCK — "PreToolUse hook denied a destructive/unsafe Bash or Write/Edit call;
  event must be ingested into findings-ledger.json before the issue advances past implement";
  `V-HOOK-02` WARN — "PreToolUse hook flagged a risky-but-allowed call for review"). Bump
  `VCODE_TABLE_ROW_COUNT` 62→64 in `scripts/lib/build/facts.ts`. — **AC**: `grep -c "^| V-"
  src/references/blackhole-vcodes.md` returns 64; `ground-truth.check.ts`'s check passes.
- [ ] **Document the hook-events schema**: add `## PreToolUse hook events
  (.blackhole/hook-events/, #447)` to `src/references/worker-schemas.md` — install/behavior
  prose, the event JSON schema table, the fail-closed/fail-open split from Execution Strategy,
  and the orchestrator consumption contract. — **AC**: section present; schema table lists
  `hook`, `tool`, `decision`, `tier`, `pattern_id`, `worktree`, `detail` with allowed values.
- [ ] **Wire orchestrator triage ingestion**: add step "1b. Hook event ingestion" to
  `src/references/orchestrator-runtime.md`'s `### Triage (idempotent)` list — glob
  `.blackhole/hook-events/*.json` before validating each completed worker's return JSON, resolve
  `issue_ref` from the event's `worktree` field against `queue.json`'s in-flight `worktree`
  paths, append a `V-HOOK-01`/`V-HOOK-02` findings-ledger row (`phase: "implement"`) via the
  existing dedup-then-append protocol (`findings-ledger.md` § Write protocol), delete the
  ingested file. — **AC**: step present, numbered `1b`, cites `V-HOOK-01`/`V-HOOK-02` and the
  existing findings-ledger write protocol by reference (no re-derivation of the atomic-write
  steps).
- [ ] **Rebuild + verify no drift**: run `bun run build`, then `git status` — every changed dist
  path must trace to one of this plan's `src/references/*.md` or
  `templates/hooks/pretooluse/**` edits, nothing else. — **AC**: `git status --porcelain`
  reviewed; no unexplained dist-tree diff.
- [ ] **Verify Integrity**: `bun test` and `bun run scripts/verify.ts` both green. — **AC**: full
  suite pass/fail counts and verify output quoted in the completion evidence; zero regressions
  vs. the Task 1 baseline.

## Sprint Contract

Every task above carries its own `— **AC**:` condition; there is no task without one
(`ac_mapping`, Standard-track quality gate). Definition of done for the issue as a whole: both
`plugins/blackhole/hooks/` and `plugins/blackhole-claude/hooks/` ship a valid `hooks.json` wiring
`PreToolUse` for `Bash` and `Write|Edit`; both pattern JSON files are data (verified compilable
as RegExp, not inlined conditionals); a BLOCK-tier match denies the call **and** produces a
`.blackhole/hook-events/` record the orchestrator ingests into `findings-ledger.json` as
`V-HOOK-01`; `bun test` and `bun run scripts/verify.ts` both green with the updated counts (38
checks, 64 V-code rows).

## Design Decisions

1. **Scope: two marketplace/plugin roots only — not `.claude/`, Cursor, skills.sh, Codex, or root
   `.claude-plugin/`.** The issue's own evidence citation lists `plugins/blackhole/`,
   `plugins/blackhole-claude/`, and `.claude-plugin/` as "verified absent," but
   `scripts/lib/build/manifests.ts`'s own comment on `buildClaudeMarketplace` establishes that
   the root `.claude-plugin/plugin.json` exists for manifest-schema completeness only —
   `marketplace.json`'s `source` field points at `./plugins/blackhole-claude` specifically "to
   keep maintainer-only repo-root `.claude/` content out of every consumer's install surface."
   Root `.claude-plugin/` is not an independent consumer-facing plugin content root in this
   repo's own architecture; shipping hooks there would be inert. Cursor/Codex/skills.sh installs
   vendor blackhole's full source tree (submodule-style), so `templates/hooks/pretooluse/` is
   already reachable there at a stable repo-relative path with zero extra plumbing — matching the
   exact rationale already documented for `copyTemplatesDir` not needing to touch those targets.
   `.claude/` (this repo's own dogfooding install) is the one genuine trade-off: this session's
   *own* live campaign runs through it and would not gain hook protection from this PR. Extending
   `compileClaudeNativeTarget` to also receive the `hooks/` tree, and wiring
   `.claude/settings.json`'s native project-level hook config, is a reasonable follow-up but is a
   different, riskier change (settings.json is often partially user-owned) — flagged as a
   follow-up rather than folded into this "size: s"-labeled issue.
2. **BLOCK vs WARN tiering deviates from mercure's interactive 3-tier model.** Mercure's hooks
   have an `ask` tier (live human confirmation) that has no equivalent for an unattended worker —
   there is no one to ask. This plan collapses mercure's block/warn/ask/info into two tiers:
   BLOCK (irreversible, zero legitimate use case — system paths, path traversal, outside-worktree
   writes, destructive commands) and WARN (allowed but recorded — sensitive filenames, risky-but-
   sometimes-legitimate git/npm/SQL operations). Sensitive filenames are WARN, not BLOCK, because
   a coarse regex (e.g. `\.env\..+$`) has real false-positive risk against legitimate files like
   `.env.example`; falsely blocking those would stall a worker with no human watching to
   intervene, which is a worse outcome than a flagged-but-allowed write. This is within the
   issue's own degrees of freedom — its AC requires BLOCK tier for destructive commands
   specifically, not for every file-write pattern class.
3. **No project/env pattern-override extension (unlike mercure's `.claude/bash-patterns.json` +
   `MERCURE_BASH_PATTERNS`).** The issue's OCP requirement is "adding one is not a code change" —
   satisfied by shipping *all* default patterns as data. A consumer-overridable extension point
   is a real feature mercure has, but nothing in this issue asks for it, and adding it now is
   speculative surface with no current consumer (V-YAGNI-01). Can be added later without
   reshaping the pattern-loader contract.
4. **`.blackhole/hook-events/` is a directory of one-file-per-event, not a single merged record
   like `resume-request.json`.** Multiple worktrees can be in flight concurrently; a shared
   single-file record would need the same atomic-merge machinery `resume-request.json` already
   has (`dedupe_key`/`coalesce_until`), but per-event unique filenames eliminate the write-race
   entirely with less code (KISS) — no read-modify-write coordination needed at write time, only
   at orchestrator-consumption time (which is already serialized per the single-writer
   invariant).

## References

- Issue evidence: `documentation/audits/mercure-parity-surface.md` § 5b, Priority 64 row.
- Mercure reference implementation (not vendored, read for design grounding only):
  `~/Documents/Git/ai/mercure/mercure-plugin/hooks/{hooks.json,validate-bash-command.js,
  validate-file-changes.js,utils/pattern-loader.js}`.
- Precedent for worker-writable/orchestrator-consumed side channel:
  `src/references/worker-schemas.md` § SubagentStop resume hook, `.blackhole/resume-request.json`
  schema.
- Precedent for verbatim (non-templated) shipped content:
  `scripts/lib/build/trees.ts:copyTemplatesDir`.
- Single-writer invariant: `src/references/blackhole-state.md` § Single-writer invariant.
- ADR-009 isolation rationale: `scripts/lib/build/manifests.ts` (`buildClaudeMarketplace` comment).
