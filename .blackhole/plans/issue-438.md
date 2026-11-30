---
issue: #438
plan_base_commit: ca7ad1e
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
depends_on_recommendation: [447, 448]
---

# Plan - Issue #438

## Objective

`src/references/blackhole-vcodes.md` declares five V-codes with zero real enforcement anywhere
in the codebase — most seriously `V-FIX-01` (BLOCK, the campaign's "root cause, not symptom"
guarantee). This plan (a) gives each of the five a genuine enforcement site or a documented
downgrade, (b) adds a 4th **Enforcement Site** column to the table so this class of drift is
decidable by inspection, and (c) adds a `scripts/checks/` check that structurally asserts every
row carries a non-empty site. Research during planning (see § Findings below) also surfaced a
6th case matching the issue's own predicted false-positive class (`V-SEC-10`, already genuinely
enforced but never cited) — folded into the same column-population pass.

**Pareto gate**: Gain 8/10 (closes a false BLOCK-severity assurance restated into every
implementation/review agent prompt, plus a mechanical regression guard against recurrence) ×
Effort 5/10 (mostly mechanical grep-and-cite across a table already ~90% self-documenting per
`reviewer.md`'s numbered-section headers; concentrated judgment only on the 6 special cases) →
Priority = 8 × (11 − 5) = 48 ≥ 30. Clears the gate.

**Sequencing constraint (binding)**: `src/references/blackhole-vcodes.md` is reserved by #447
(implementing now, adds `V-HOOK-01`/`V-HOOK-02`) with #448 (`V-SEC-11`) queued behind it. This
plan's row-count and row-list observations below are a **planning-time snapshot only**
(62 rows, `EXPECTED_CHECK_COUNT` 36) — implementation MUST NOT start until both #447 and #448
have merged to `main`, and every task that enumerates rows must re-derive the live list at
execution time (`awk '/^\| V-/{c++} END{print c}' src/references/blackhole-vcodes.md`), never
reuse this plan's captured numbers. **Recommendation to orchestrator**: set
`queue.json`'s `issues.438.depends_on: [447, 448]` — the planner has no `queue.json` write
access (single-writer invariant), so this is a recommendation, not an applied mutation.

## Findings (verified during planning — grep evidence, not the issue's claims taken on faith)

| Code | Declared | Verified reality | Root cause |
|---|---|---|---|
| `V-FIX-01` (BLOCK) | Fixes address root cause, documented | Zero literal citation anywhere. Real *procedural* enforcement exists at `implementer.md` § Bugfix Gate's "Root-Cause Verification gate (unconditional)" (mandates a Decision Record before the first edit, no bypass) — but carries no `V-FIX-01` tag. `reviewer.md` §15 only WARNs (`V-DECISION-01`, explicitly disclaimed as repo-local) on a missing decision record, for all 4 `kind`s alike, and its own **Non-goal** clause states it never checks record *content* — so nothing anywhere verifies "root cause, not symptom" at BLOCK severity | Two gaps compounding: (1) no citation on the real implementer-side gate, (2) reviewer-side check is uniformly WARN across all 4 decision-record kinds, never distinguishing the root-cause case up to BLOCK |
| `V-SOLID-03` (BLOCK, bundled `V-SOLID-01/03`) | SRP + substitutability | `reviewer.md` §3 checklist has only "Single Responsibility Principle (SRP) followed". Zero mention of LSP/substitutability anywhere in `src/` | Bullet was never added when the row was created |
| `V-DRY-03` (WARN, bundled `V-DRY-02/03`) | 3–10-line dup + magic values | `reviewer.md` §3 checklist has `V-DRY-01` (>10-line) and `V-DRY-04` (template copy-paste) only. `implementer.md:57` mentions `V-DRY-02/03` as **implementer guidance** (write-time), not a reviewer audit. No reviewer-side check exists | Bundled row's second half never got a matching reviewer bullet |
| `V-CONFIG-01` (WARN) | New config/env keys follow naming, registered | Zero citations outside the table row itself. `config-gate.check.ts`'s `V-CONFGATE-01` is a different code (campaign-launch confirmation-gate marker check, unrelated) | Never implemented |
| `V-SEC-10` (WARN) | Local-analyze false-positive verification before counting a raise | **Not actually a gap.** `router.md` § "False-positive verification" describes the exact fixture/comment/string-literal/real classification algorithm word-for-word, unconditionally applied before any match counts toward a raise — genuinely enforced, generation-time, in the router agent's own prompt. It simply never carries the literal `V-SEC-10` tag. `scripts/router-local-analyze.test.ts:66-71` even asserts the table row's existence, but that test reads `src/references/blackhole-vcodes.md`, not `router.md`, so it doesn't catch the missing citation either | Same failure mode the issue's own notes predicted for `V-AUTO-01`: structural enforcement with no literal tag, invisible to grep |
| `V-AUTO-01` (BLOCK) — issue's named false-positive example | Autonomous design proceeds without a `design-aggregate.ts` verdict | Confirmed correct as a false positive: `planner.md` §4.8 Gate is genuinely unconditional ("The planner MUST NOT substitute its own judgment... the script is the sole source of the verdict"). Included here only to be swept into the new column with the rest, not because it needs a behavior fix | — |

**Conclusion on the "column only covers the central table" question** (posed in the spawn
scope): the Enforcement Site column is scoped correctly to `blackhole-vcodes.md` and should
**not** be extended to the ~13 repo-local codes that already live outside it (`V-DECISION-01`,
`V-SPEC-01`, `V-GROUND-01`, `V-CONFGATE-01`, `V-PMATRIX-01`, `V-ADR-01/02/03`, `V-VCODE-01`,
`V-PHASE-01`, `V-PLAN-01`, `V-SKILL-01`, `V-ADADOC-01`, `V-AGENTDIR-01`, and this plan's own new
`V-ENFORCE-01`). The specific failure mode this issue reports — a **declaration** with no
matching **enforcement** elsewhere — requires two separate assertion sites to drift apart from
each other. Repo-local codes are defined *at* their own enforcement site (inline in the
`.check.ts` file or the reviewer.md bullet that audits them); declaration and enforcement are
the same string in the same file, so there is nothing for them to drift from. Sibling planner
#462's choice to mint `V-DOCHEALTH-01/02/03` outside the table follows this exact precedent and
reinforces the conclusion rather than undercutting it — it's independent confirmation that
"repo-local, self-citing" is the established pattern for a new code, not a workaround invented
to dodge file contention. A column on the central table is the complete fix for the reported
failure mode, not a partial one. (A separate, smaller finding — repo-local codes have no single
catalog/index for discovery, unlike the table — is noted but out of scope here; not fixing it,
per Pareto discipline.)

## Touch-Paths

- `src/references/blackhole-vcodes.md`
- `src/agents/reviewer.md`
- `src/agents/router.md`
- `src/agents/implementer.md`
- `scripts/checks/vcode-enforcement-site.check.ts` (new)
- `scripts/verify.vcode-enforcement-site.test.ts` (new)
- `scripts/lib/build/facts.ts`

plus all generated dist trees per `scripts/lib/build/targets.ts` for the four `src/**` sources
above (`.claude/`, `.cursor/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/*` — do not
hand-enumerate; run `bun run build` and let the target list drive it).

## Critical Files

- `src/references/blackhole-vcodes.md` — contended hub file; #447, #448, #441 (renumbering),
  and possibly #469 (effort code) all touch this same file in the same wave. This plan is the
  most invasive of the set (a column on every row). Merge only after #447+#448 land; expect a
  rebase before starting.
- `scripts/lib/build/facts.ts` — holds `VCODE_TABLE_ROW_COUNT` and `EXPECTED_CHECK_COUNT`,
  both moving targets shared by the whole verify pipeline. A wrong value breaks `bun run verify`
  for every other in-flight issue, not just this one.
- `src/agents/reviewer.md` — the merge gate for every PR in the campaign. An imprecise edit to
  §3, §5, or §15 silently changes BLOCK/WARN behavior campaign-wide.

## Codebase Conventions

| Concern | Convention | Evidence |
|---|---|---|
| Check-file shape | `export const runChecks = (): CheckResult[] => [...]`, one concern per file, glob-discovered by `scripts/verify.ts` (no central registry) | `scripts/verify.ts` comment; every file in `scripts/checks/` |
| Check/test pairing | `scripts/checks/{domain}.check.ts` ↔ `scripts/verify.{domain}.test.ts` | `companion-docs.check.ts` / `verify.companion-docs.test.ts`, `config-gate.check.ts` / `verify.config-gate.test.ts`, etc. — universal across all 21 existing check files |
| Row detection anchor | `^\| V-` line-start match (skips header/separator rows for free) | `ground-truth.check.ts:60` (`vcodes.match(/^\| V-/gm)`) |
| Repo-local (non-table) V-code convention | Define the code inline at its own enforcement site (a `.check.ts` file comment, or a reviewer.md bullet with a "repo-local — not yet in blackhole-vcodes.md" disclaimer); never a second declaration site | `V-DECISION-01`, `V-SPEC-01`, `V-GROUND-01`, `V-CONFGATE-01`, `V-PMATRIX-01`, `V-ADR-*`, #462's `V-DOCHEALTH-*` |
| `CheckResult` primitives | Reuse `read()`/`root` from `scripts/checks/check-utils.ts`; do not reimplement file reading | `check-utils.ts` |
| Row/table parsing helper | No shared `splitRow` exists in `scripts/lib/check-common.ts`. `parity-matrix.check.ts` has a module-local, unexported `splitRow` — it also does header/separator detection this task doesn't need (blackhole-vcodes.md rows are unambiguously anchored by `^\| V-`, no table-boundary search required). Reuse Check verdict: **none found appropriate to reuse** — write a small (~4-line) local `|`-split-and-trim helper inline in the new check file; this is under the `V-DRY-01` 10-line BLOCK threshold and does not warrant extracting a 2nd-consumer shared abstraction (`V-YAGNI-03`) | `scripts/lib/check-common.ts` (no such export); `parity-matrix.check.ts`'s `splitRow` (local, unexported, different scope) |
| Reviewer section citation style | `{file}.md §{number}` for numbered `###` sections (e.g. `reviewer.md §3`), `{file}.md § {Heading Text}` for prose files without numbering (e.g. `router.md § False-positive verification`) | `reviewer.md`'s 23 numbered `###` sections; `router.md`'s prose headings |
| Config key naming | Dot-notation, snake_case segments (e.g. `docs_governance.enabled`, `kaizen.max_issues_per_wave`, `autonomy.confidence_threshold`) | `src/references/config-template.md` |

## Database/API Schema Changes

- **`blackhole-vcodes.md` table schema**: `| Code | Rule | Severity |` (3 columns) →
  `| Code | Rule | Severity | Enforcement Site |` (4 columns). **Append-only — the new column
  MUST be the last column on every row, never inserted before Severity.** Verified during
  planning that every existing consumer of this table either counts `^\| V-` lines
  (`ground-truth.check.ts` — column-count-agnostic), does a non-anchored `.includes()` substring
  match ending at `| BLOCK` / `| WARN` (`coverage-regression.check.ts`'s
  `VCODES_TEST09_REQUIRED_MARKERS`, `companion-docs.check.ts`'s `findMissingCompanionVcodes`),
  or a non-`$`-anchored regex `/\| V-CODE \|.*\| SEVERITY \|/` (`router-local-analyze.test.ts`,
  6 describe blocks) — none of these anchor to end-of-line, so appending content after the
  severity cell is **TRANSPARENT** to all of them. Inserting the column in any other position
  would be **BREAKING** to all of them. This ordering constraint is the load-bearing invariant
  of this whole plan — do not deviate.
- **`scripts/lib/build/facts.ts`**: `EXPECTED_CHECK_COUNT` increments by exactly 1 (the new
  check file returns exactly one `CheckResult`). Read the live on-disk value at implementation
  time and add 1 to it — do not hardcode 36 or 38, both are stale by the time this runs.
  `VCODE_TABLE_ROW_COUNT` is **not** touched by this plan — no rows are added or removed, only a
  column.
- No `.blackhole/queue.json` or `findings-ledger.json` schema changes.

## Dependency Blast-Radius

| Consumer (file:line) | Classification | Note |
|---|---|---|
| `scripts/checks/ground-truth.check.ts:60-61` | TRANSPARENT | Counts `^\| V-` lines only; column-count-agnostic |
| `scripts/checks/coverage-regression.check.ts:17` (`VCODES_TEST09_REQUIRED_MARKERS`) | TRANSPARENT | `.includes()` substring ending at `| BLOCK`; new trailing column doesn't break the match, provided append-only ordering is followed |
| `scripts/checks/companion-docs.check.ts:7` (`findMissingCompanionVcodes`) | TRANSPARENT | Bare `content.includes(code)` on the code token only |
| `scripts/router-local-analyze.test.ts` (6 describe blocks, e.g. lines 66-136) | TRANSPARENT | `/\| V-CODE \|.*\| SEVERITY \|/` — non-`$`-anchored, matches regardless of trailing content |
| `scripts/checks/playbook.check.ts:63-75` (`validateVcodeReferences`, V-VCODE-01) | TRANSPARENT | Operates on code tokens (`/\| (V-[A-Z]+-\d+)/g`) and a 50%-unreferenced aggregate threshold; unaffected by a new column. (This is also *why* the 5-code gap this issue reports was never caught — a 50%-of-62-rows threshold tolerates far more than 5 silently-unenforced rows. Left unchanged — a different, complementary concern from this plan's per-row check, not a replacement) |

5 consumers found (≥3 trigger). All TRANSPARENT under the append-only invariant above; 0
BREAKING, 0 DEPRECATION.

## Execution Strategy & Stop Conditions

1. **Sequencing gate (blocking, non-negotiable)**: confirm #447 and #448 are merged to `main`
   before touching any file. If either is still open, stop and re-check later — do not plan
   around a captured row list.
2. **Baseline first**: `with-test-lock bun test` must be green before any edit.
3. **Append-only column, always**: every edit to a table row MUST add the 4th cell at the end.
   If a row edit accidentally lands the new cell before `Severity`, stop immediately and fix
   before continuing — this is the one mistake that turns a TRANSPARENT blast radius into a
   BREAKING one across 4 files.
4. **Full-suite re-check after the column pass**: `with-test-lock bun test` green again before
   starting the 5 targeted remedies (step ordering matters — isolates "did the column addition
   alone break anything" from "did a targeted remedy break something").
5. **Escalation cap on the full-table sweep**: while populating the Enforcement Site column for
   every live row, if more than 3 additional rows are found with **zero** real citation anywhere
   (beyond the 6 already identified in § Findings), stop adding new enforcement inline. For each
   such row, cite the nearest related check if one exists, or leave an explicit
   `— gap, see #<new-issue>` marker (never leave the cell blank — that would fail the new
   check), and file one follow-up issue via `gh issue create` covering the whole batch, with a
   `deferred_to_issue` ledger entry. Do not let this issue's scope balloon into a second
   table-wide enforcement audit.
6. **Build + verify, in that order**: `bun run build` (regenerate dist trees) then
   `with-test-lock bun run verify` then `with-test-lock bun test` (full suite) — all three green
   before opening the PR.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `with-test-lock bun test` to confirm all existing tests
  pass before any edit. — **AC**: baseline suite run, pass/fail counts quoted in the completion
  evidence.

- [ ] **Confirm sequencing precondition**: verify #447 and #448 are merged to `main` (e.g.
  `gh pr list --state merged --search "447 OR 448"` or check `git log` for their merge commits);
  `git pull`/rebase to pick up their new rows. — **AC**: `awk '/^\| V-HOOK-01|^\| V-HOOK-02|^\| V-SEC-11/' src/references/blackhole-vcodes.md`
  returns all 3 rows present in the live file before proceeding.

- [ ] **Add the Enforcement Site column (structural)**: edit `src/references/blackhole-vcodes.md`'s
  header row to `| Code | Rule | Severity | Enforcement Site |` and separator row to
  `|------|------|----------|-------------------|`; add one sentence under the file's existing
  intro prose noting the column's purpose and that `scripts/checks/vcode-enforcement-site.check.ts`
  (`V-ENFORCE-01`) enforces its presence. For every live row (re-enumerated per step above, not
  this plan's 62-row snapshot), append a 4th cell citing the primary enforcement site in
  `{file} §{section}` / `{file} § {Heading}` form (see § Codebase Conventions). For the
  majority of rows this is a fast mechanical pass: `reviewer.md`'s 23 numbered `###` sections
  already embed the V-code(s) they audit in the heading text (e.g. `### 16. Threat Model Audit
  (\`V-THREAT-01/02/03\`)` → cite `reviewer.md §16`); codes not in `reviewer.md` mostly live in
  `blackhole-protocol.md`, `router.md`, `orchestrator.md`, or `planner.md` — grep each code
  token across `src/agents/*.md` and `src/references/*.md` (excluding `blackhole-vcodes.md`
  itself) to find its real audit/enforcement prose, not merely a passing mention. — **AC**:
  interim mechanical check —
  `awk -F'|' '/^\| V-/{gsub(/^[ \t]+|[ \t]+$/,"",$5); if ($5=="") print $2}' src/references/blackhole-vcodes.md`
  prints nothing (every row's 4th cell is non-empty); confirmed later by
  `scripts/checks/vcode-enforcement-site.check.ts`'s `findRowsMissingEnforcementSite` returning
  `[]` once that check exists (added in a later task in this same PR).

- [ ] **V-FIX-01 remedy** (BLOCK, kept BLOCK — genuine enforcement added, not downgraded): in
  `src/agents/implementer.md` § Bugfix Gate, retitle the bullet
  `**Root-Cause Verification gate (unconditional)**` to
  `**Root-Cause Verification gate (unconditional, \`V-FIX-01\`)**` (citation only, no behavior
  change — the gate's mandate is already unconditional/no-bypass). In `src/agents/reviewer.md`
  §15, replace the single uniform "Finding on gap (`V-DECISION-01`, `WARN`...)" bullet with a
  kind-conditional split: `kind: "root-cause"` → `V-FIX-01`, `BLOCK`; `kind: "refactor" |
  "reuse" | "improvement"` → `V-DECISION-01`, `WARN`, repo-local (unchanged). Set
  `blackhole-vcodes.md`'s `V-FIX-01` row Enforcement Site to
  `implementer.md § Bugfix Gate (Root-Cause Verification gate); reviewer.md §15 (kind: root-cause)`.
  — **AC**: `reviewer.md` §15 no longer emits `V-DECISION-01` for a missing `root-cause` record;
  a new/updated test in `scripts/verify.vcode-enforcement-site.test.ts` or an existing
  `router-local-analyze.test.ts`-style fixture asserts `reviewer.md` contains both
  `` `V-FIX-01` `` and the kind-conditional bullet text.

- [ ] **V-SOLID-03 remedy** (BLOCK, add enforcement): in `src/agents/reviewer.md` §3, add a bullet
  directly after the existing SRP bullet: "Liskov Substitution Principle (LSP) followed — a
  subtype/implementation is substitutable for its base/interface without surprising precondition
  tightening, postcondition weakening, or contract violation (`V-SOLID-03`)." Set the
  `V-SOLID-01/03` row's Enforcement Site to `reviewer.md §3`. — **AC**: `reviewer.md` contains
  the literal string `` `V-SOLID-03` `` inside § 3's checklist (not just the table row).

- [ ] **V-DRY-03 remedy** (WARN, add enforcement, covers `V-DRY-02` too since the row is
  bundled): in `src/agents/reviewer.md` §3, add a bullet: "3–10-line duplication (`V-DRY-02`)
  and repeated magic values/literals (`V-DRY-03`) — flag as `WARN`." Set the `V-DRY-02/03` row's
  Enforcement Site to `reviewer.md §3`. — **AC**: `reviewer.md` contains both `` `V-DRY-02` ``
  and `` `V-DRY-03` `` inside § 3's checklist.

- [ ] **V-SEC-10 remedy** (WARN, citation-only, zero behavior change): in `src/agents/router.md`,
  change `**False-positive verification** (x-analyze Phase 2.5 parity):` to
  `**False-positive verification** (\`V-SEC-10\`, x-analyze Phase 2.5 parity):`. Set the
  `V-SEC-10` row's Enforcement Site to `router.md § False-positive verification`. — **AC**:
  `router.md` contains the literal string `` `V-SEC-10` `` immediately preceding "x-analyze
  Phase 2.5 parity"; `with-test-lock bun test` still green (behavior-preserving change).

- [ ] **V-CONFIG-01 remedy** (WARN, add enforcement): in `src/agents/reviewer.md` §5 Integration
  Coherence, add a bullet: "`V-CONFIG-01` (Config key naming/registration, `WARN`): new keys
  added to `.blackhole/config.json` follow the established dot-notation snake_case convention
  (e.g. `docs_governance.enabled`, `kaizen.max_issues_per_wave`) and are documented in
  `src/references/config-template.md`'s field table." Set the `V-CONFIG-01` row's Enforcement
  Site to `reviewer.md §5`. — **AC**: `reviewer.md` contains the literal string
  `` `V-CONFIG-01` `` inside § 5.

- [ ] **New check + test**: write `scripts/checks/vcode-enforcement-site.check.ts` exporting
  `findRowsMissingEnforcementSite(vcodesContent: string): string[]` (splits each `^\| V-`
  line on `|`, trims cells, flags the code when the 4th cell is empty/absent) and
  `runChecks(): CheckResult[]` returning one `{ id: 'V-ENFORCE-01', ok, detail? }` result,
  mirroring the shape of `companion-docs.check.ts`. Write the paired
  `scripts/verify.vcode-enforcement-site.test.ts` with fixture cases: all rows have a site (→
  `[]`), one row missing a site (→ returns exactly that code), a row whose site cell is
  whitespace-only (→ still flagged). — **AC**: `with-test-lock bun test
  scripts/verify.vcode-enforcement-site.test.ts` passes; running the check against the real
  `src/references/blackhole-vcodes.md` after the column-population task returns `ok: true`.

- [ ] **Bump `EXPECTED_CHECK_COUNT`**: in `scripts/lib/build/facts.ts`, read the live value of
  `EXPECTED_CHECK_COUNT` and increment it by 1. — **AC**: `with-test-lock bun run verify`
  prints no "expected N checks, ran M" warning.

- [ ] **Rebuild + full verification**: `bun run build`, then `with-test-lock bun run verify`,
  then `with-test-lock bun test` (full suite). — **AC**: all three commands exit 0; `git status`
  shows only the expected dist-tree diffs (no unrelated drift) plus the 7 Touch-Path source
  files.

- [ ] **Escalation check**: if step 3 (column population) surfaced more than 3 additional
  zero-citation rows beyond the 6 in § Findings, file the follow-up issue and ledger entry per
  § Execution Strategy step 5 before opening the PR; otherwise skip. — **AC**: either no new
  issue was needed (documented in the PR body), or a `gh issue create` link plus a
  `deferred_to_issue` ledger row exists.

## Sprint Contract

Every task above carries its own `— **AC**:` condition; this section is a pointer, not a
restatement. Definition of done for any task without a narrower AC: `with-test-lock bun test`
and `with-test-lock bun run verify` both green. The PR must not merge unless every AC above
independently passes — the acceptance criteria are the actual gate, this paragraph is not a
substitute "looks fine overall" fallback.
