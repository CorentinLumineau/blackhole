---
issue: #718
plan_base_commit: 09f2ef31
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #718

## Objective

Land R-12b of the v0.21.0 remediation plan
(`documentation/plans/plan-retrospective-v0.21.0-remediation.md` § R-12b): one sentence in
`src/references/blackhole-protocol.md` § Orchestrator discipline stating the mechanical-vs-
judgment rule ("a step whose output is a pure function of files or JSON is a script invocation;
prose holds only judgment", citing ADR-003), plus a new advisory check `V-PROSE-01` (WARN) that
flags any fenced code block in `src/agents/*.md` containing a literal `cat <<` heredoc that
writes (directly via `>`/`>>` or via a later `mv`) into `documentation/` or
`.blackhole/staged/`. R-10 (`scripts/carry-staged-artifacts.ts`, issue #715) already merged and
removed the last literal heredoc-based doc-write scaffolding from agent prose, so the check must
report zero findings on landing — this closes the loop by making that absence enforced instead
of incidental.

## Touch-Paths

- `src/references/blackhole-protocol.md` (§ Orchestrator discipline — add one bullet)
- `src/references/blackhole-vcodes.md` (new `V-PROSE-01` row)
- `scripts/checks/prose-heredoc.check.ts` (new)
- `scripts/verify.prose-heredoc.test.ts` (new)
- `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT` 89 → 90, line 31 only)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the two `src/references/`
  edits propagate through the normal build — `.claude/rules/`, `.cursor/rules/`, `skills/`,
  `codex-*`, `.agents/build/`, `plugins/`)

No other file changes. `scripts/verify.ts` auto-discovers the new check module by glob
(`scripts/verify.ts:4`) — no registration edit needed.

**Hot-file warning**: this plan touches both `scripts/lib/build/facts.ts` and
`src/references/blackhole-vcodes.md` — both are wave-locked to one worker at a time per campaign
convention. The orchestrator must sequence this issue's implement step so it does not overlap
another in-flight worker editing either file.

## Documentation Impact

`docs_governance.enabled: true`, `write_governance: true`. No `documentation/` file is created,
restructured, or superseded by this change — the two edited files
(`src/references/blackhole-protocol.md`, `src/references/blackhole-vcodes.md`) are `src/`
build-source prose that compiles into `.claude/rules/` etc., not `documentation/` tree content,
and the new check module lives under `scripts/checks/`. `None — src/ prose + script sources
only, no documentation/ artifact created.` No durable-artifact staging applies (nothing to stage
under `.blackhole/staged/718/`).

## Codebase Conventions

| Concern | Convention | Citation |
|---|---|---|
| Check module shape | One exported constant/regex set + one `check*()` function returning `CheckResult` + a `runChecks(): CheckResult[]` domain entrypoint that `verify.ts` glob-discovers | `scripts/checks/single-writer.check.ts:1-40` |
| Shared `CheckResult` type / repo-root reader | Never redeclare `CheckResult` or hand-roll `fs.readFileSync(path.join(root, ...))` — import `read`, `root`, `CheckResult` from `check-utils.ts` | `scripts/checks/check-utils.ts:6-10` |
| Listing `src/agents/*.md` (non-recursive, matches the literal glob) | `listFiles('src/agents')` — never `walkMdFilesAbs` (that one is recursive; wrong shape for this issue's non-recursive `src/agents/*.md` scan target) | `scripts/lib/check-common.ts:58-62` (used non-recursively at `scripts/checks/ground-truth.check.ts:75`) |
| Declared roster of agent filenames | `AGENT_MD_FILES` (`Set<string>` of `${name}.md`) — reuse to assert the scan covers every declared agent, never hand-list agent names again | `scripts/lib/build/facts.ts:13-14` |
| V-code row-count fact | `VCODE_TABLE_ROW_COUNT` — bump by exactly the number of new rows added to `blackhole-vcodes.md`'s table (`V-GROUND-01` compares this against a live `awk`/regex count of `^\| V-` rows) | `scripts/lib/build/facts.ts:31`, enforced at `scripts/checks/ground-truth.check.ts:86-87` |
| V-code table row format + placement | `\| CODE \| Rule \| Severity \| Primary enforcement site \|` — place the new row in the prose-discipline cluster, directly after `V-DOC-07` and before `V-ADR-01` (both prose/comment-discipline-adjacent WARN codes) | `src/references/blackhole-vcodes.md:68-69` |
| Citation-cell resolution for a `.ts` enforcement site with no section | A bare `scripts/checks/<file>.check.ts` citation (no `§`) resolves via `fs.existsSync` whole-file fallback — `V-CITE-01/02` then requires the code string (`V-PROSE-01`) to literally appear somewhere in that file, which the `id: 'V-PROSE-01'` return value already satisfies | `scripts/checks/vcode-citation.check.ts` (`resolveFile`, `codeAppearsIn`) |
| "Passes on the live tree" regression test | `describe('runChecks live tree', ...)` block asserting `runChecks().find(r => r.id === '<CODE>').ok === true` against the actual repo content (no fixture) | `scripts/verify.config-registration.test.ts:89-94` |
| Fixture-based check tests (marker/pattern-style checks, not build-tree checks) | Inline template-literal fixtures per test case — `scripts/lib/test-fixtures.ts` is for distribution-tree population, not applicable to this string-pattern check | `scripts/verify.single-writer.test.ts:13-30` |

## Execution Strategy & Stop Conditions

- **Detection algorithm** (write to `scripts/lib` or directly in the check module — implementer's
  call; keep it in the check file unless a second consumer emerges, `V-YAGNI-03`): scan
  `src/agents/*.md` for fenced ``` code blocks. Within each fenced block, track whether a `cat
  <<` line (regex `/cat\s*<</`) has been seen; once seen, scan subsequent lines in the *same
  block* for a redirect/move target under a flagged prefix (regex
  `/(>{1,2}|mv\s+\S+\s+)\s*['"]?[^\s'"]*(documentation\/|\.blackhole\/staged\/)/`, matching both
  a same-line `cat <<'EOF' > documentation/foo.md` and a later `mv /tmp/x.md
  .blackhole/staged/N/foo.md`). A match flags the `cat <<` line number (1-indexed), one flag per
  heredoc. **The scan is fence-scoped and redirect-line-scoped, not whole-block substring
  matching** — the word "documentation/" appearing only in heredoc *body* prose (not on a
  redirect/`mv` line) must never flag. **Stop condition**: if the implementer finds this
  two-regex design cannot express a real heredoc shape present in the live corpus without
  producing a false positive/negative, stop and re-derive from the actual failing fixture rather
  than loosening the regex ad hoc — the corpus is small (8 files) and should be read directly.
- **Zero-on-landing verification**: after writing the check, run it against the live
  `src/agents/*.md` tree and confirm zero hits — R-10 (#715, merged) already replaced every
  literal fenced heredoc doc-write in agent prose with a script invocation; the remaining
  mentions are prose descriptions of the mechanism ("Bash heredoc + atomic `mv`"), never inside
  a fenced block with an actual `cat <<` line. If this does NOT come back zero, that is a real
  live finding, not a plan/check bug — stop, do not suppress it, and escalate rather than
  weakening the detection to force a pass.
- **Comment discipline (V-DOC-06)**: no `#718` (or any issue/PR number) in source comments in
  the new check file or test file. If a provenance header comment is wanted (matching this
  repo's existing per-file header convention, e.g. `scripts/checks/single-writer.check.ts:3-6`),
  cite the plan item id `R-12b` and/or `ADR-003`, never the raw issue number. A regression test
  asserting issue-718-specific behavior may carry `issue-718` in its **test/function name**
  only (e.g. `test('issue-718: zero live findings after R-10', ...)`), never in a comment.
- **Content-gate budget**: `src/references/blackhole-protocol.md` is not in
  `CONTENT_GATE_BUDGETS` (`scripts/lib/build/facts.ts`) — no ceiling check applies to the
  one-bullet addition.

## Task Steps

- [ ] **TDD Baseline Verification**: run the project's existing test suite before any edit. —
  **AC**: baseline `bun test` pass/fail counts captured and quoted in the completion evidence.
- [ ] **Write failing tests** (`scripts/verify.prose-heredoc.test.ts`, before the check module
  exists): cover (1) same-line `cat <<'EOF' > documentation/foo.md` inside a fence → 1 hit at
  the correct line; (2) `cat <<'EOF' > /tmp/x.md` ... `mv /tmp/x.md
  .blackhole/staged/1/foo.md` inside one fence → 1 hit at the `cat <<` line; (3) heredoc
  redirected only to a non-flagged path (`/tmp/scratch.md`, no later `mv` to a flagged prefix)
  → 0 hits; (4) heredoc body text containing the literal string `documentation/` as prose, with
  the redirect itself targeting `/tmp/` only → 0 hits (proves redirect-line scoping, not
  whole-block substring matching); (5) `cat <<` and `documentation/` co-occurring only in plain
  prose outside any ``` fence → 0 hits (proves fence scoping); (6) a `runChecks() live tree`
  test asserting `runChecks().find(r => r.id === 'V-PROSE-01')!.ok === true` against the actual
  `src/agents/*.md` corpus (no fixture — see Codebase Conventions row 7). — **AC**: all 6 cases
  present as `test()` blocks; running `bun test scripts/verify.prose-heredoc.test.ts` fails
  (module `scripts/checks/prose-heredoc.check.ts` does not yet exist).
- [ ] **Implement `scripts/checks/prose-heredoc.check.ts`**: export `findHeredocDocWrites(mdContent:
  string): number[]` per the Execution Strategy algorithm, a `checkProseHeredocInAgentProse():
  CheckResult` returning `id: 'V-PROSE-01'` with `detail` listing every `<file>:<line>` hit
  joined `'; '` when non-empty, and `runChecks(): CheckResult[]`. — **AC**: all 6 tests from the
  prior task pass; `bun test scripts/verify.prose-heredoc.test.ts` green.
- [ ] **Add the `V-PROSE-01` row** to `src/references/blackhole-vcodes.md`, immediately after
  the `V-DOC-07` row (line 68) and before `V-ADR-01` (line 69):
  `| V-PROSE-01 | A fenced code block in \`src/agents/*.md\` contains a \`cat <<\` heredoc that
  writes (directly or via \`mv\`) into \`documentation/\` or \`.blackhole/staged/\` — such steps
  are a pure function of files/JSON and belong in a \`scripts/<name>.ts\` invocation, not agent
  prose (ADR-003) | WARN | scripts/checks/prose-heredoc.check.ts |`. — **AC**: `awk '/^\|
  V-/{c++} END{print c}' src/references/blackhole-vcodes.md` reports 90 (was 89); the new row's
  `V-PROSE-01` string appears verbatim inside `scripts/checks/prose-heredoc.check.ts` (satisfies
  `V-CITE-02`'s `codeAppearsIn` check).
- [ ] **Bump `VCODE_TABLE_ROW_COUNT`** in `scripts/lib/build/facts.ts:31` from `89` to `90`. —
  **AC**: `scripts/checks/ground-truth.check.ts`'s `V-GROUND-01` row-count comparison passes
  (fact value equals the live `awk` count from the prior task).
- [ ] **Add the mechanical-vs-judgment sentence** to `src/references/blackhole-protocol.md` §
  Orchestrator discipline (after the existing "File new issues for discoveries" bullet, current
  line 77), verbatim: `- A step whose output is a pure function of files or JSON is a \`bun run
  scripts/<name>.ts\` invocation; prose holds only judgment (ADR-003).` — **AC**: the sentence
  appears verbatim (modulo the leading `-` bullet marker) in
  `src/references/blackhole-protocol.md` under § Orchestrator discipline.
- [ ] **Rebuild dist trees**: `bun run build`. — **AC**: exits 0; `git status --porcelain`
  scoped to the touched source paths plus their known generated targets (per
  `scripts/lib/build/targets.ts`) shows no untracked/unexpected diffs outside those trees.
- [ ] **Verify Integrity**: `bun run verify` and full `bun test`. — **AC**: both green, output
  quoted in the completion evidence; specifically confirm `V-PROSE-01: ok: true` (zero live
  findings), `V-GROUND-01: ok: true` (row count synced), `V-CITE-01`/`V-CITE-02: ok: true`
  (citation resolves and the code string appears in the check file), and no `V-CONTENTGATE-*`
  regression.

## Sprint Contract

Definition of done for every task above is its own `— **AC**:` clause; there is no task in this
plan without a narrower AC than "tests and linters pass" (the boilerplate baseline/integrity
tasks are the only ones using that generic phrasing, and only because their own scope literally
is the full-suite result).
