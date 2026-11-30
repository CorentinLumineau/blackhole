---
issue: 495
plan_base_commit: 41ae5bb
track: quick
task_type: refactor
ui_gate: null
rulings_checked_at: 4
---

# Issue #495 — V-code namespace leg A: renumber the 3 mercure ID collisions (ADR-021 D5)

## Objective

Carry ADR-021 D5's already-made decision to implementation: rename blackhole's `V-DOC-02/04`
and `V-DOC-05` to two new blackhole-owned IDs (freeing both for mercure's meanings), and make
the deliberate `V-PARETO-02` divergence explicit in `blackhole-vcodes.md` instead of silent.
No behavior change — every renamed rule keeps its existing detection logic, trigger, and
severity. This is a pure identifier rename plus one documentation sentence.

**Chosen replacement IDs (collision-checked against both namespaces — do not re-decide):**

| Old ID | New ID | Meaning (unchanged) | Severity |
|---|---|---|---|
| `V-DOC-02/04` | **`V-DOCSYNC-01`** | Public-API and design docs updates in the same PR | BLOCK |
| `V-DOC-05` | **`V-DOCFACT-01`** | Documentation prose asserts a factual/arithmetic claim contradicted by repo-checkable evidence | WARN |

Collision check performed against (a) every `V-` prefix currently in
`src/references/blackhole-vcodes.md` (full table read this turn — 64 rows, prefixes: SOLID,
DRY, KISS, YAGNI, PAT, TEST, SEC, INT, FIX, PARETO, DOC, DOC-GOV, RULE, ADA, UX, CONFIG, SCOPE,
API, THREAT, UI, PERF, BRANCH, WORKTREE, GIT, MERGE, HUNT, AUTO, VIS, HOOK — no `DOCSYNC` or
`DOCFACT` prefix exists), and (b) mercure's V-code namespace as declared in
`mercure-quality-audit-criteria.md` Phase 3 / `mercure-enforcement-contract.md` (mercure's own
`V-DOC-*` range stops at `V-DOC-07`; `V-DOC-GOV-*` stops at `04`; no `DOCSYNC`/`DOCFACT` prefix
exists there either — and the multi-word-prefix convention already has precedent on mercure's
side: `V-DELEG`, `V-CHOICE`, `V-ASSET`, `V-EXT`). Picking new prefixes instead of continuing the
shared `V-DOC-*` sequence (e.g. `V-DOC-08`) is deliberate: it removes blackhole from a numeric
range mercure is actively extending, so this exact collision class cannot recur here.

**`V-PARETO-02` is explicitly kept** (not renumbered) — 40 hits, 18 files, 9 carrying a
`## Scoring — V-PARETO-02 SSOT` heading (live count this turn; the issue body's "13 files" is
stale — trust this plan's number). Per D5, renumbering a declared 9-file SSOT is disproportionate;
the fix is a documented-divergence sentence added to the row itself.

## Live site counts (re-verified this turn — supersede the issue body's numbers)

| ID | Sites | Source |
|---|---|---|
| `V-DOC-02/04` | 6 distinct files under `src/` | `grep -rln 'V-DOC-02/04\|V-DOC-04\b\|V-DOC-02\b' src/` |
| `V-DOC-05` | 2 files, 4 line-sites under `src/` | `grep -rn 'V-DOC-05' src/` |
| `V-PARETO-02` | 40 hits / 18 files / 9 SSOT headings | `grep -rn 'V-PARETO-02' src/` / `grep -rl … \| wc -l` / `grep -rl '## Scoring — V-PARETO-02 SSOT' src/ \| wc -l` |
| `VCODE_TABLE_ROW_COUNT` | 64 (unchanged by this issue — a rename, not a row add/remove) | `scripts/lib/build/facts.ts:31` |
| `EXPECTED_CHECK_COUNT` | 44 (unchanged — no new glob-discovered check file added) | `scripts/lib/build/facts.ts:117` |

Additional sites the issue body did not enumerate, found by this plan's own live grep and
in scope because leaving them stale breaks `bun run verify` (test files asserting the literal
old ID strings):

- `scripts/review-aggregate.test.ts` (1 test asserts `vcode: 'V-DOC-02/04'`)
- `scripts/router-local-analyze.test.ts` (2 tests assert the `V-DOC-05` table row and the
  reviewer.md `V-DOC-05` heading string)
- `scripts/validate-worker-json.test.ts` (1 test description references `V-DOC-02/04`)
- `fixtures/worker-json/reviewer-complete-vdoc-finding.json` (fixture `vcode` field)

## Touch-Paths

- `src/references/blackhole-vcodes.md`
- `src/references/config-template.md`
- `src/references/phase-implement.md`
- `src/references/phase-review.md`
- `src/agents/implementer.md`
- `src/agents/reviewer.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the six paths above are
  build sources under `src/**`; do not hand-edit `.cursor/`, `.claude/`, `skills/`, `codex-*`,
  `.agents/build/`, `plugins/` — run `bun run build` to regenerate them)
- `scripts/checks/ground-truth.check.ts` (new structural pin, not a build source — hand-edited)
- `scripts/verify.ground-truth.test.ts` (tests for the new pin, written before the pin per TDD)
- `scripts/review-aggregate.test.ts`
- `scripts/router-local-analyze.test.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/reviewer-complete-vdoc-finding.json`

**Explicitly out of scope**: `V-ADA-01`/`V-DOC-GOV-01` severity downgrades (issue #496, leg B).
Do not touch `documentation/decisions/ADR-021-durable-artifact-staging.md` (the decision record
this plan executes — read-only input, not a Touch-Path).

## Sequencing note (live collisions on the same table — read before editing)

- **#438** (ready, standard-track plan on disk) adds an *Enforcement Site* column to every row
  of `blackhole-vcodes.md`. If #438 lands first, the table is 4-column, not 3-column — apply
  this plan's Code-column edits to whichever column position the row now has; do not assume the
  original layout or hardcode line numbers.
- **#496** (leg B, blocked, depends on this issue per `queue.json` `blocks: [496]`) edits the
  same table's severity values. This plan's diff must land and merge before #496 starts, per the
  existing DAG — no action needed here beyond not touching #496's rows (`V-ADA-01`,
  `V-DOC-GOV-01`).
- **PR #500** (open, held on a V-THREAT-01 BLOCK) adds a `V-SEC-11` row. That row is additive
  and does not share a line with this plan's two renamed rows — low conflict risk, but re-derive
  `VCODE_TABLE_ROW_COUNT` live after rebasing rather than trusting the 64 in this plan if #500
  has merged by execution time.

Always derive `VCODE_TABLE_ROW_COUNT`, `EXPECTED_CHECK_COUNT`, and the table's current column
count live before editing — never hardcode against this plan's snapshot.

## Task Breakdown

1. **Rename in `blackhole-vcodes.md`; add the `V-PARETO-02` divergence sentence.**
   Replace the `V-DOC-02/04` row's Code cell with `V-DOCSYNC-01` and the `V-DOC-05` row's Code
   cell with `V-DOCFACT-01` (Rule/Severity columns unchanged). Append to the `V-PARETO-02` row's
   Rule cell: `— diverges from mercure's V-PARETO-02 (gold-plating / polish without user value,
   MEDIUM); kept per ADR-021 D5 because renumbering the 9-file SSOT heading is disproportionate;
   mercure's meaning, if ever adopted here, takes a fresh unused code`.
   — **AC**: `grep -c '^| V-' src/references/blackhole-vcodes.md` still prints `64`;
   `grep -q 'V-DOC-02/04' src/references/blackhole-vcodes.md` exits 1 (absent);
   `grep -q '^| V-DOC-05 |' src/references/blackhole-vcodes.md` exits 1 (absent);
   `grep -q '| V-DOCSYNC-01 |' src/references/blackhole-vcodes.md` exits 0;
   `grep -q '| V-DOCFACT-01 |' src/references/blackhole-vcodes.md` exits 0;
   `grep -q "diverges from mercure's V-PARETO-02" src/references/blackhole-vcodes.md` exits 0.

2. **Rename the mention in `config-template.md` (2 sites, same line-pair context).**
   Both the `docs_governance.severity_overrides` row description and the prose line below it
   currently read `pre-existing V-DOC-02/V-DOC-04 BLOCK severity` — replace with
   `pre-existing V-DOCSYNC-01 BLOCK severity` in both places.
   — **AC**: `grep -c 'V-DOCSYNC-01' src/references/config-template.md` prints `2`;
   `grep -q 'V-DOC-02\|V-DOC-04' src/references/config-template.md` exits 1.

3. **Rename the mention in `phase-implement.md`.**
   The Stop-condition bullet's `(V-DOC-02/04, implementer.md step 6's Companion-doc sync
   bullet)` → `(V-DOCSYNC-01, implementer.md step 6's Companion-doc sync bullet)`.
   — **AC**: `grep -q 'V-DOCSYNC-01' src/references/phase-implement.md` exits 0;
   `grep -q 'V-DOC-02/04' src/references/phase-implement.md` exits 1.

4. **Rename the mention in `phase-review.md`.**
   `**Docs Currency (`V-DOC-02/04`)**` → `**Docs Currency (`V-DOCSYNC-01`)**`.
   — **AC**: `grep -q 'Docs Currency (`V-DOCSYNC-01`)' src/references/phase-review.md` exits 0;
   `grep -q 'V-DOC-02/04' src/references/phase-review.md` exits 1.

5. **Rename the mention in `implementer.md`.**
   `**Companion-doc sync (`V-DOC-02/04`)**:` → `**Companion-doc sync (`V-DOCSYNC-01`)**:`.
   — **AC**: `grep -q 'Companion-doc sync (`V-DOCSYNC-01`)' src/agents/implementer.md` exits 0;
   `grep -q 'V-DOC-02/04' src/agents/implementer.md` exits 1.

6. **Rename both mentions in `reviewer.md` (§9 and §18).**
   §9 heading `### 9. Public-API / Docs Currency (`V-DOC-02/04`)` and its body's
   `V-code `V-DOC-02/04`` → `V-DOCSYNC-01` in both spots. §18 heading
   `### 18. Documentation Prose Factual Accuracy (`V-DOC-05`)`, its body's
   `V-code `V-DOC-05`` and its scope-limits closing line `do not file `V-DOC-05`.` → all three
   → `V-DOCFACT-01`.
   — **AC**: `grep -c 'V-DOCSYNC-01' src/agents/reviewer.md` prints `2`;
   `grep -c 'V-DOCFACT-01' src/agents/reviewer.md` prints `3`;
   `grep -q 'V-DOC-02/04\|V-DOC-05' src/agents/reviewer.md` exits 1.

7. **Regenerate the compiled dist trees.** Run `bun run build` so `.cursor/`, `.claude/`,
   `skills/`, `codex-*`, `.agents/build/`, `plugins/` pick up steps 1–6's edits. Do not
   hand-edit any generated file.
   — **AC**: `grep -rl 'V-DOC-02/04\|V-DOC-05' .cursor/ .claude/ skills/ codex-* .agents/build/ plugins/ 2>/dev/null` returns nothing (empty).

8. **Add a structural pin in `ground-truth.check.ts` — write the test first.**
   In `scripts/verify.ground-truth.test.ts`, add a `describe('findVcodeNamespaceDrift', …)`
   block (new import from `./checks/ground-truth.check.ts`) asserting: (a) a table containing
   `| V-DOC-02/04 |` or a bare `| V-DOC-05 |` row returns a non-null message naming the retired
   id; (b) a table missing `V-DOCSYNC-01` or `V-DOCFACT-01`, or containing either more than
   once, returns a non-null message; (c) the current real `blackhole-vcodes.md` content returns
   `null`. Then in `scripts/checks/ground-truth.check.ts`, export
   `RETIRED_VCODE_IDS = ['V-DOC-02/04', 'V-DOC-05']`, export
   `REPLACEMENT_VCODE_IDS = ['V-DOCSYNC-01', 'V-DOCFACT-01']`, export
   `findVcodeNamespaceDrift(vcodesContent: string): string | null` (parses the table's Code
   column same as the existing row-count regex's line-start anchor, checks retired-absent and
   replacement-exactly-once), and call it from `checkGroundTruth()`, pushing its message into
   the existing `errors` array (reuse the `V-GROUND-01` result id — do not mint a new check
   result or a new glob-discovered check file, so `EXPECTED_CHECK_COUNT` is untouched).
   — **AC**: `bun test scripts/verify.ground-truth.test.ts` passes (run under resource-frugal
   gating — see Stop Condition below); `grep -q 'findVcodeNamespaceDrift' scripts/checks/ground-truth.check.ts` exits 0; `grep -q 'findVcodeNamespaceDrift' scripts/verify.ground-truth.test.ts` exits 0.

9. **Update the three existing tests + fixture that hardcode the retired IDs.**
   `scripts/review-aggregate.test.ts`: rename the test title and the `vcode: 'V-DOC-02/04'`
   fixture literal (both occurrences in that test block) to `V-DOCSYNC-01`.
   `scripts/router-local-analyze.test.ts`: rename the `describe`/`test` titles and the
   `/\| V-DOC-05 \|.*\| WARN \|/` regex to match `V-DOCFACT-01`; update the
   `'Documentation Prose Factual Accuracy (`V-DOC-05`)'` string assertion to `V-DOCFACT-01`.
   `scripts/validate-worker-json.test.ts`: rename the test description
   `'valid V-DOC-02/04 finding'` to `'valid V-DOCSYNC-01 finding'`.
   `fixtures/worker-json/reviewer-complete-vdoc-finding.json`: change `"vcode": "V-DOC-02/04"`
   to `"vcode": "V-DOCSYNC-01"`.
   — **AC**: `grep -rq 'V-DOC-02/04\|V-DOC-05' scripts/review-aggregate.test.ts scripts/router-local-analyze.test.ts scripts/validate-worker-json.test.ts fixtures/worker-json/reviewer-complete-vdoc-finding.json` exits 1 (no matches anywhere).

10. **Full verify.** Run `bun run verify` (resource-frugal gate first — see Stop Condition).
    — **AC**: exit code 0; output contains no `FAIL` line for `V-GROUND-01`, `V-DOCTABLE-01`,
    or any `ground-truth` / `vcode` named check.

## Codebase Conventions

| Convention | Where established | Applies here |
|---|---|---|
| Pure exported check functions, tested in a paired `verify.<domain>.test.ts` before being wired into the domain's `runChecks()` | `scripts/checks/ground-truth.check.ts` + `scripts/verify.ground-truth.test.ts` (existing `findRowCountMismatch`/`findRosterScanMismatch` pattern) | Task 8's `findVcodeNamespaceDrift` follows this exactly — same file pair, same "two-sided, named-mismatch string, never a boolean" return shape |
| V-code table row = `^\| V-` line-start anchor, one row per line | `ground-truth.check.ts:60` | Reused by Task 8's parser — do not introduce a second table-parsing regex (`V-INT-02`) |
| Compiled dist trees are never hand-edited; `bun run build` regenerates them from `src/` | `blackhole-protocol.md` § Campaign state vs. agent handoff dirs | Task 7 |

## Stop Condition

- Every AC above is grep-verifiable and re-runnable; do not mark this issue done on narrative
  confidence — quote the actual grep/test output.
- Before `bun test` or `bun run verify` (Tasks 8, 10): check `free -m` MemAvailable and
  `cut -d' ' -f1 /proc/loadavg` ÷ `nproc` per the resource-frugal gate; scoped `bun test
  scripts/verify.ground-truth.test.ts` while iterating, full `bun run verify` once at the end.
  Prefer `with-test-lock` if on PATH.
- If `#438` has already merged by execution time, re-open this plan's Task 1 against the
  widened table rather than assuming a 3-column layout.
- If any AC fails after 2 fix attempts on the same file, stop and escalate — do not silently
  broaden Touch-Paths to chase a failure into an unlisted file.
