---
issue: "#570 (batched: #570, #567, #565 — one PR, one EXPECTED_CHECK_COUNT bump; owner exception in .blackhole/config.json wave_scheduling.batched_checks_pr, granted 2026-08-11 turn-6)"
plan_base_commit: 2573225
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #570 (batch: #570 + #567 + #565)

## Objective

Land three independent `bun run verify` checks in one PR under the owner-granted batching
exception, each closing its own issue:

1. **#570** — `queue-coherence.check.ts`: mechanical coherence assertions over the live
   `.blackhole/queue.json` (dependency coherence, phase/artifact consistency, in-flight
   coherence). **Advisory (WARN)** — never fails `bun run verify`, per #570's own AC and the
   config grant's landing-safety requirement.
2. **#567** — `vcode-severity-sync.check.ts`: pins every agent-prose/reference-prose severity
   restatement of a `V-*` code in `src/agents/*.md`/`src/references/*.md` to
   `blackhole-vcodes.md`'s SSOT value, and separately fails any severity stated **by
   cross-reference** to a sibling code (the "live wire" pattern). **Blocking (BLOCK)** — zero
   known live violations (verified below).
3. **#565** — `vcode-citation.check.ts`: resolves every `blackhole-vcodes.md` row's `Primary
   enforcement site` cell to an actual file + section, and asserts the row's code appears inside
   that section's body. **Blocking (BLOCK)**, landing with two cited, named exemptions (not a
   blanket allow-list) for the two violations found during planning — see § Known Violations.

**Sizing assessment**: three checks stays inside the batching grant's own guardrail — each is an
independently-scoped module with its own test file (no god-module), and #567/#565 share exactly
one small parser extraction, not a merged concern. Splitting further into three waves would only
reproduce the `EXPECTED_CHECK_COUNT` contention the grant exists to dissolve. Not recommending a
further split.

**Reuse decision (`V-INT-02`)**: `blackhole-vcodes.md`'s pipe-table is already parsed three times
in this codebase (`adr-status.check.ts`'s `parseIndexStatusMap`, `doc-health.check.ts`'s
`parseRootIndexRows` — both 5-column `INDEX.md` schema, tracked for consolidation at #573 — and
`ground-truth.check.ts`'s `parseVcodeEnforcementSites`, which parses this exact table already but
only extracts `{code, site}` for `V-GROUND-02`). Rather than add a 4th/5th divergent parser, this
plan adds **one** new shared helper, `parseVcodeTableRows` (in `scripts/lib/check-common.ts` —
the designated shared-helper home per its own header comment), returning `{code, severity,
site}[]` in a single pass, consumed by both new vcode checks. `ground-truth.check.ts`'s existing
`parseVcodeEnforcementSites` is **not** touched or replaced — it sits outside this batch's
Touch-Paths, is already tested, and unifying it is a separate fast-follow (same disposition
`doc-health.check.ts`'s header comment already gives the INDEX.md-parser pair: "a
single-consumer extraction would be `V-YAGNI-03`... revisit via a fast-follow"). Cross-check-file
imports between `*.check.ts` modules are not a pattern this codebase uses anywhere (verified:
every `from './checks/*.check.ts'` import in the repo is from a `verify.*.test.ts` file, never
from another `*.check.ts` — ADR-007 R6's "never any `*.check.ts` module" import rule, avoiding
cycles) — `check-common.ts` is the only legal shared-logic path, confirming the design above.

**Module-split decision (config-grant constraint: "not a licence for a god-module")**: #567 and
#565 get **separate files**, not one. They read the same table but do different jobs: #567 scans
*agent/reference prose* for severity restatements (regex/false-positive-heavy, prose domain);
#565 resolves *file/heading structure* for the enforcement-site column (filesystem/heading
domain, no agent-prose scanning at all). This mirrors the codebase's own precedent for the
INDEX.md-parser pair: `doc-health.check.ts` and `adr-status.check.ts` share a near-identical
parser idiom yet are kept in **separate domain files** because their concerns (doc-tree health vs.
ADR-status enum) differ — sharing an input is not sharing a concern.

## Touch-Paths
- `scripts/checks/queue-coherence.check.ts` (new)
- `scripts/verify.queue-coherence.test.ts` (new)
- `scripts/checks/vcode-severity-sync.check.ts` (new)
- `scripts/verify.vcode-severity-sync.test.ts` (new)
- `scripts/checks/vcode-citation.check.ts` (new)
- `scripts/verify.vcode-citation.test.ts` (new)
- `scripts/lib/check-common.ts` (add `parseVcodeTableRows`)
- `scripts/lib/check-common.test.ts` (add its tests)
- `scripts/lib/build/facts.ts` (bump `EXPECTED_CHECK_COUNT`, one line, from a live `bun run
  verify` run — never hand arithmetic)

## Documentation Impact

`documentation/reference/check-utils-blast-radius.md` — its `## CheckResult consumers` table is
maintained explicitly "after adding or removing a `scripts/checks/*.check.ts` module" (its own §
Maintenance). Add 3 rows (`queue-coherence.check.ts`, `vcode-severity-sync.check.ts`,
`vcode-citation.check.ts`), bump `28 → 31` domain modules and `29 → 32` direct consumers in its
"Count:" line and header, and append one sentence to its refresh-history paragraph naming this
batch (`#570/#567/#565`), matching the existing pattern for the #462 and #498 refresh notes. No
other `documentation/` file names a check count or the vcodes-table row count in a way these
additions would invalidate (`VCODE_TABLE_ROW_COUNT` is untouched — see § Design Decision:
vcodes-table row count below).

## Critical Files
None — no pre-existing sensitive touchpoint (database client, auth config, secrets) is touched.
All Touch-Paths above are either new files or a designated shared-helper library.

## Codebase Conventions

| Concern | Convention | Citation |
|---|---|---|
| `CheckResult` shape, `root`, `read()` | Import from `./check-utils.ts` only | `scripts/checks/check-utils.ts` |
| Tree walking | `walkMdFilesAbs`/`walkMdFiles` from `scripts/lib/check-common.ts` — never local `fs.readdirSync` recursion | `scripts/lib/check-common.ts` |
| Cross-domain shared logic | Lives in `scripts/lib/check-common.ts`; `*.check.ts` files never import each other (ADR-007 R6, cycle avoidance) | `scripts/lib/check-common.ts` header comment; verified via `grep -rn "from '\.\./checks/.*\.check\.ts'" scripts/checks` → 0 hits |
| Domain file shape | Pure `runChecks(): CheckResult[]` export, no side effects beyond `fs.readFileSync`, glob-discovered by `verify.ts`, no central registry | every existing `scripts/checks/*.check.ts` |
| File-absent SKIP | Return `{ id, ok: true }` immediately, no read/parse attempted, when the target file doesn't exist yet | `parity-matrix.check.ts` (`MATRIX_PATH`), `playbook.check.ts` (`V-PLAN-01`) |
| Advisory (WARN) severity encoding | `ok: true` always, violation text goes in `detail` only — never `ok: false` | `doc-health.check.ts`'s `evaluateFrontmatterPresence`/`evaluateCanonicalNaming`/`evaluateDocTreeHealth` (`V-DOC-GOV-02/03`, `V-DOCHEALTH-03`) |
| Blocking (BLOCK) severity encoding | `ok: false` with `detail` naming every violation | every check returning non-empty `errors`/`missing`/`mismatched` arrays, e.g. `ground-truth.check.ts` |
| Named, cited exemption lists (not blanket allow-lists) | A small exported constant array, each entry justified inline by comment citing an issue number | `ground-truth.check.ts`'s `RETIRED_VCODE_IDS`/`REPLACEMENT_VCODE_IDS` |
| Pipe-table row parsing idiom | Skip non-`|`-leading lines; `line.split('|').map(c => c.trim())`; first data cell discriminates header/separator rows (`V-` / `ADR-` prefix, or `path` header literal) | `adr-status.check.ts#parseIndexStatusMap`, `doc-health.check.ts#parseRootIndexRows`, `ground-truth.check.ts#parseVcodeEnforcementSites` (cited as prior art, not imported — see reuse decision above) |
| `--campaign-dir`-style live-vs-fixture path resolution | Not reused here — see § Design Decision: queue.json path resolution below (deliberate divergence, not an oversight) | `playbook.check.ts#resolveCampaignPaths` |

## Design Decisions (record before implementation)

**`queue.json` path resolution.** `playbook.check.ts`'s `resolveCampaignPaths()` defaults to
`fixtures/queue.example.json` and only reads a live campaign's `queue.json` when `bun run
verify --campaign-dir <dir>` is passed explicitly — and `verify.ts`'s `main()` never passes that
flag, so in ordinary CI/`bun run verify` runs, `V-PLAN-01` checks the **fixture**, not live state.
That's correct for `V-PLAN-01` (fixture schema conformance is exactly what it's for) but wrong
for #570: #570 exists precisely because nothing checks the **live** queue. So
`queue-coherence.check.ts` resolves `.blackhole/queue.json` at the repo root directly, with no
CLI plumbing: absent (fresh checkout, CI, `.blackhole/` is gitignored) → `{ ok: true }` for all
three checks immediately, same file-absent-SKIP discipline as `parity-matrix.check.ts`. Present
(an active campaign checkout) → evaluated for real. This makes the check a no-op everywhere
except inside a running campaign's own worktree, which is exactly its intended audience.

**Forge parity is explicitly out of scope for this check.** #570's AC list includes "every open
forge issue carrying the campaign label has a `queue.json` entry, and vice versa." No existing
`scripts/checks/*.check.ts` module performs a network call (`gh`, `fetch`, etc.) — `runChecks()`
is documented and tested as a pure, offline function (`runFullBuildOnce`'s local `bun run build`
spawn is the only precedent for any `spawnSync`, and that's filesystem-local, not network).
Adding a `gh issue list` call here would make `bun run verify` non-deterministic, network-
dependent, and violate the resource-frugal-testing constraint against uncoordinated fan-out.
Dependency coherence, phase/artifact consistency, and in-flight coherence are all resolvable from
`.blackhole/queue.json` plus the local filesystem alone, and cover 3 of #570's 4 ACs — including
the three concrete incidents named in the issue body (#464/#468/#492 stale-blocked; #450/#451
phantom-implement). Forge parity (the #558 missing-entry class) needs a different mechanism —
recommend a fast-follow issue for a `campaign-audit`-mode step that runs `gh issue list` and
diffs it against `queue.json` (SKILL.md already has a `campaign-audit` mode; this extends it,
it does not need a new `bun run verify` check). File that fast-follow issue as part of this
batch's implementation (Task Breakdown, below) rather than silently dropping the AC.

**Branch existence is not checked for `phase: implement`.** #570's AC says "requires a worktree
or branch or PR or a plan artifact." Worktree-on-disk, PR-number-present, and plan-artifact-on-
disk are all pure filesystem/JSON checks; branch existence needs a `git branch --list` shell-out,
which no other check in this file class performs. Three of the four signals already cover the
concrete incident in the issue body (#450/#451 had none of the four); requiring the fourth for
completeness is disproportionate complexity for a WARN-severity advisory check. Documented here,
not silently dropped.

**`blackhole-vcodes.md`'s table is not extended with the new codes.** `V-SEVSYNC-*`, `V-CITE-*`,
and `V-QUEUE-*` are `verify.ts` self-consistency codes (the same namespace as `V-GROUND-*`,
`V-ADR-*`, `V-DOCHEALTH-*`, `V-STOP-*`, `V-SCHEMA-*`, `V-JQEMPTY-*` — none of which appear in
`blackhole-vcodes.md`'s table), not reviewer-facing PR-audit codes. `VCODE_TABLE_ROW_COUNT` in
`facts.ts` is untouched by this batch.

## Known Violations (must land green — team-lead directive)

**#567 (`vcode-severity-sync`): zero known live violations.** Verified by reading every
`src/agents/*.md`/`src/references/*.md` occurrence of `/same (severity|treatment|classification)
as/i` co-located with a literal `BLOCK`/`WARN` token in the same bullet block: the only 7 hits
(`reviewer.md:165,267,348,361,426,481,579`) are all the UNTRUSTED-data-handling cross-reference
("same treatment as § 10's UNTRUSTED note" / `<UNTRUSTED-FORGE-DATA>`), and **none of those 7
bullet blocks contains a `BLOCK`/`WARN` token** — they're display-safety notes, not severity
restatements, so the matcher (which requires a severity token co-occurring in the block —
see § Matcher Design) correctly ignores all 7. Every literal severity restatement found
(`reviewer.md:161-164, 253, 305, 315-316, 321, 331, 334, 343, 358`, etc.) was spot-checked
against `blackhole-vcodes.md` and agrees. **This check lands `BLOCK`-severity with a clean
tree — no exemptions needed.**

**#565 (`vcode-citation`): two known violations, found by an offline whole-file presence scan
(section-scoped resolution may find no more, but treat this list as a floor, not a ceiling —
implementer must re-run after building the real check and extend the exemption list, citing a
real issue, if section-scoping surfaces additional rows):**

| Code | Cited site | What fails | Exemption citation |
|---|---|---|---|
| `V-SEC-10` | `router.md § Local-analyze confidence-boost mechanism` | Section exists (heading `## Local-analyze confidence-boost mechanism (ADR-004 step 5b)` at `router.md:115`); the literal string `V-SEC-10` never appears anywhere in `router.md` | Already tracked: **#564** |
| `V-AUTO-01` | `scripts/design-aggregate.ts + planner.md §4.8` | Both files exist; `§4.8` is a two-level subsection-number citation into `planner.md`'s prose numbering (Design Track subsection 8, "Gate"), not a literal `###`-level heading — falls to the whole-file fallback tier (see § Matcher Design); the literal string `V-AUTO-01` never appears in either file | **No tracking issue exists yet** — file one at implementation time (Task Breakdown, below) and cite it in the exemption list |

Both are named, cited, individually-justified exemptions (2 entries, each with a real issue
number) — not a blanket allow-list, satisfying #565's own AC ("existing rows that fail must be
fixed or explicitly exempted with a stated reason; a blanket allow-list defeats the check").

## Matcher Design

### `vcode-severity-sync.check.ts` (`V-SEVSYNC-01`, `V-SEVSYNC-02`, both BLOCK)

1. `parseVcodeTableRows(vcodesContent)` (new, in `check-common.ts`) → `{code, severity, site}[]`,
   keyed by the table's own `Code` column string verbatim (combined-code rows like
   `V-ADA-05/06/07` or `V-KISS-01 / V-YAGNI-01` stay as one string key — the SSOT table itself
   uses combined rows, so agent prose citing the same combined form is a direct string match
   after whitespace normalization: strip spaces immediately adjacent to `/`).
2. `findBulletBlocks(mdContent)` — split on `\n(?=\*   )` (this repo's agent files use exactly
   this `*   **Bold**: text` bullet convention throughout — verified against every scanned file),
   tracking each block's starting line number for citation.
3. `classifyBlock(block)` — extract every `` `V-[\w/-]+` `` code token in the block; detect a
   literal severity token (`` `BLOCK` ``/`` `WARN` `` backtick-quoted, or bare `BLOCK`/`WARN`
   immediately after a dash per the `— severity BLOCK` prose convention); detect the
   cross-reference phrase `/same (severity|treatment|classification) as/i`.
4. **Classification rule (the false-positive guard):** a block matching the cross-reference
   phrase is only a *severity* cross-reference (→ `V-SEVSYNC-02`, unconditional fail) when the
   block **also** contains a severity token. A cross-reference phrase with **no** severity token
   in the same block (the UNTRUSTED-note shape) is not a severity statement at all — skip, no
   finding. This one rule is what keeps the 7 known "same treatment as" occurrences green without
   an exclude-list keyed on `§ 10`/`UNTRUSTED` text (a text-content exclude-list would itself be
   a second, fragile heuristic — this rule instead falls out of what a severity restatement
   structurally requires: a severity token).
5. A block with a severity token and **no** cross-reference phrase → literal restatement(s):
   for each code token found, compare its stated severity to `parseVcodeTableRows`'s SSOT value
   for that exact code-key string; mismatch → `V-SEVSYNC-01`, citing `file:line`, code, stated
   vs. SSOT severity.

**Fixtures (unit, synthetic strings — not full agent files, per V-TEST-05 "known-bad fixture
proving the matcher fires before it works"):**
- Known-bad literal mismatch: a fixture code+severity pair contradicting a fixture SSOT map →
  must produce a `V-SEVSYNC-01`-shaped violation.
- Known-bad cross-reference: `` "same severity as `V-FAKE-01` — `BLOCK`." `` → must produce a
  `V-SEVSYNC-02`-shaped violation regardless of whether the referenced code's severity is
  currently correct.
- Known-good literal restatement matching SSOT → no violation.
- **Regression fixture reproducing the 5 real `reviewer.md` UNTRUSTED-note lines verbatim**
  (lines 267, 348, 361, 426, 481 content, copied as string literals) → must NOT fire. This is the
  explicit false-positive regression test the issue names.
- Live-tree assertion: `runChecks()` against the real `src/agents/*.md` +
  `src/references/*.md` tree → expect `ok: true` for both codes (documents the "lands green"
  claim above as an executable test, not just plan prose).

### `vcode-citation.check.ts` (`V-CITE-01`, `V-CITE-02`, both BLOCK, 2 named exemptions)

1. Reuse `parseVcodeTableRows` for `{code, site}`.
2. `parseCitationCell(site)` → `{file, sectionRef}[]`, split on `" + "` for multi-file cells
   (e.g. `scripts/design-aggregate.ts + planner.md §4.8`); per segment, extract a trailing
   `§N` (single integer only — matches this file's numbered-heading convention, e.g.
   `reviewer.md §10`) or `§ Name` (free text up to end-of-segment or opening paren, e.g.
   `doc-governance.md § Search-Before-Write`) as `sectionRef`; a segment with neither, or a
   multi-level ref like `§4.8`, gets `sectionRef: null` (whole-file fallback tier — documented
   in § Design Decisions rather than building an outline-numbering resolver for one row,
   `V-YAGNI-01`).
3. `resolveSection(fileContent, sectionRef)`:
   - Numeric `§N` → find a `^#{2,4}\s*N\.\s` heading line, extract body until the next heading of
     equal-or-higher level. Not found → resolution failure (`V-CITE-01`).
   - Named `§ Name` → find a heading line whose text (stripped of `#`/backticks) equals or starts
     with `Name`. Not found → resolution failure (`V-CITE-01`).
   - `null` → no resolution attempted; whole-file fallback (§ below). Never a `V-CITE-01` failure
     by itself — only "file doesn't exist" fails `V-CITE-01` for a `null`-ref segment.
4. `codeAppearsIn(searchText, code)` — for a combined code key, split on `/`/`,`/whitespace into
   sub-codes (`V-ADA-05/06/07` → `['V-ADA-05','V-ADA-06','V-ADA-07']`); satisfied if **at least
   one** sub-code's literal string appears in `searchText` (permissive by design — the AC's core
   intent is "the site binds the code," not "every combined sub-code is individually pinned at
   the same citation," and an ALL-match would risk false positives on legitimately-combined rows
   this plan already verified are fine, e.g. `V-KISS-01`/`V-YAGNI-01` at `reviewer.md §12`).
5. Per row: resolve every citation segment; `V-CITE-01` if any segment has a `sectionRef` that
   fails to resolve (file exists but named/numbered section doesn't); `V-CITE-02` if, across all
   segments' resolved bodies (or whole file for `null`-ref segments), `codeAppearsIn` is false
   everywhere — unless the code is in the exemption list (`KNOWN_CITATION_EXEMPTIONS = ['V-SEC-10'
   /* #564 */, 'V-AUTO-01' /* file new issue, cite here */]`).

**Fixtures:**
- Known-bad: fixture row citing a fixture file with a `§N` that doesn't exist in the fixture
  content → `V-CITE-01`.
- Known-bad: fixture row citing a real, resolvable section whose body doesn't contain the code →
  `V-CITE-02`.
- Known-good: fixture row whose section body does contain the code → no violation.
- Exemption test: a fixture row for `V-SEC-10`-shaped input (or the exact string) with a
  non-binding section → confirmed skipped, not reported.
- Live-tree assertion: `runChecks()` against real `blackhole-vcodes.md` + agent/reference files
  → expect the only two `V-CITE-02` near-misses to be exactly the two exempted codes (a stronger
  assertion than plain `ok: true` — proves the exemption list isn't hiding a third, unnoticed
  violation).

### `queue-coherence.check.ts` (`V-QUEUE-01/02/03`, all WARN — `ok: true` always)

1. File-absent SKIP: `.blackhole/queue.json` doesn't exist → all three `{ ok: true }`
   immediately.
2. `findStaleBlockedIssues(issues)` (pure — takes the already-`JSON.parse`d `issues` map): for
   each issue with `status: 'blocked'` and non-empty `depends_on`, if **every** `depends_on`
   entry that has a corresponding `issues.<n>` entry in the same queue resolves to `status` ∈
   `{merged, closed}` — and at least one `depends_on` entry does resolve in-queue (don't flag on
   all-unknown deps) — it's a violation. A `depends_on` entry absent from `issues{}` entirely is
   treated as unresolved (conservative — no forge lookup, per § Design Decisions). → `V-QUEUE-01`.
3. `findPhaseArtifactMismatches(issues, { worktreeExists, planArtifactExists })`: `phase:
   'implement'` requires `(worktree set && worktreeExists(worktree)) || pr != null ||
   planArtifactExists(issueNumber)`; `phase: 'plan'` requires a `route` object present. Violation
   otherwise. → `V-QUEUE-02`.
4. `findOrphanedInFlightWorktrees(issues, worktreeExists)`: `status: 'in-flight'` with a non-null
   `worktree` that doesn't exist on disk → violation. (Worker-liveness — "names a live worker" —
   is deliberately not duplicated here; that's `V-STOP-01`'s existing job at stop time, which has
   the live worker-id list this offline check doesn't. This check adds the every-turn,
   worktree-on-disk leg V-STOP-01 doesn't run continuously — a clean division, not
   `V-INT-03`/`V-INT-02` overlap.) → `V-QUEUE-03`.
5. `checkQueueCoherence()` wrapper does the one `fs.readFileSync`/`JSON.parse` and the two
   `fs.existsSync` closures, calls the three pure functions above, returns 3 `CheckResult`s, all
   `ok: true` with `detail` set when non-empty (per the WARN-severity encoding convention).

**Fixtures (all as in-memory JS objects, no temp files needed for the pure functions; one
temp-dir test via `makeTempDir` for the file-absent-SKIP branch, matching `doc-health`'s own test
shape):**
- Known-bad dependency coherence: an issue `blocked` with `depends_on: [10]` where
  `issues["10"].status === "merged"` → `findStaleBlockedIssues` must report it. Reproduces the
  exact #464/#468/#492 shape from the issue body.
- Known-good: same shape but `issues["10"].status === "ready"` → no report.
- Known-bad phase/artifact: `phase: "implement"`, `worktree: null`, `pr: null`, no plan artifact
  on disk → reported. Reproduces the exact #450/#451 shape.
- Known-bad in-flight: `status: "in-flight"`, `worktree: "/nonexistent/wt-1"` → reported.
- File-absent: temp dir with no `queue.json` → all three checks `{ ok: true }`, no detail.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `with-test-lock bun test` and `with-test-lock bun run
  verify` to confirm the stated baseline (1132 tests / 53 checks, 0 fail) before any edit. — **AC**:
  baseline pass/fail counts quoted in the completion evidence, matching 1132/53/0-fail or a
  documented explanation of any drift.
- [ ] **Write Failing Tests — shared parser**: Add `parseVcodeTableRows` tests to
  `scripts/lib/check-common.test.ts` against synthetic table fixtures before writing the
  implementation. — **AC**: new tests exist and fail (function not yet exported) before
  implementation.
- [ ] **Implement `parseVcodeTableRows`**: Add to `scripts/lib/check-common.ts`, `{code,
  severity, site}[]`, reusing the established pipe-table-row idiom. — **AC**: the new
  `check-common.test.ts` tests pass; existing `check-common.test.ts` tests still pass unmodified.
- [ ] **Write Failing Tests — severity sync**: Author `scripts/verify.vcode-severity-sync.test.ts`
  per § Matcher Design's 5 fixtures before writing `vcode-severity-sync.check.ts`. — **AC**: tests
  exist and fail (module doesn't exist yet).
- [ ] **Implement `vcode-severity-sync.check.ts`**: `V-SEVSYNC-01`/`V-SEVSYNC-02`, both `BLOCK`.
  — **AC**: all 5 fixtures pass; `runChecks()` against the live tree returns `ok: true` for both
  codes.
- [ ] **Write Failing Tests — citation resolution**: Author
  `scripts/verify.vcode-citation.test.ts` per § Matcher Design's 5 fixtures before writing
  `vcode-citation.check.ts`. — **AC**: tests exist and fail (module doesn't exist yet).
- [ ] **Implement `vcode-citation.check.ts`**: `V-CITE-01`/`V-CITE-02`, both `BLOCK`, with
  `KNOWN_CITATION_EXEMPTIONS = ['V-SEC-10', 'V-AUTO-01']`. — **AC**: all 5 fixtures pass;
  `runChecks()` against the live tree returns `ok: true` for both codes with exactly 2 codes
  present in the exemption list (test asserts the exemption list length, so a silently-growing
  allow-list would fail CI).
- [ ] **File the V-AUTO-01 tracking issue**: `gh issue create` for "no `V-AUTO-01` citation binds
  the code at its enforcement site (scripts/design-aggregate.ts + planner.md §4.8)" — same shape
  as #564, cite this batch's PR. — **AC**: issue number obtained and substituted into the
  exemption-list comment in `vcode-citation.check.ts` before the PR is opened.
- [ ] **File the forge-parity fast-follow issue**: `gh issue create` for extending
  `campaign-audit` mode with a live `gh issue list`-vs-`queue.json` diff (the AC this batch
  deliberately descopes — see § Design Decisions). — **AC**: issue filed, number noted in the PR
  description under "Deferred from #570."
- [ ] **Write Failing Tests — queue coherence**: Author `scripts/verify.queue-coherence.test.ts`
  per § Matcher Design's 5 fixtures before writing `queue-coherence.check.ts`. — **AC**: tests
  exist and fail (module doesn't exist yet).
- [ ] **Implement `queue-coherence.check.ts`**: `V-QUEUE-01/02/03`, all `WARN` (`ok: true`
  always). — **AC**: all 5 fixtures pass, including the file-absent-SKIP temp-dir case.
- [ ] **Update `check-utils-blast-radius.md`**: add 3 consumer rows, bump both counts, append one
  refresh-history sentence. — **AC**: `28 → 31` and `29 → 32` both updated; 3 new rows present.
- [ ] **Bump `EXPECTED_CHECK_COUNT`**: run `with-test-lock bun run verify` after all three checks
  exist, read the actual discovered count from its output, set that literal (never
  hand-arithmetic). — **AC**: `bun run verify` prints no "expected N checks, ran M" warning.
- [ ] **Verify Integrity**: `with-test-lock bun test` and `with-test-lock bun run verify` full
  suite green. — **AC**: 0 test failures, `bun run verify` exit code 0, output quoted in
  completion evidence (expected count now baseline + 7: 2 severity-sync + 2 citation + 3
  queue-coherence, subject to the live-run correction above).

## Sprint Contract

Every task above carries its own machine-verifiable AC (quoted inline). Definition of done for
any task without a narrower AC: full test suite green + `bun run verify` exit 0 + no
`EXPECTED_CHECK_COUNT` mismatch warning.

## Execution Strategy & Stop Conditions

- Build `check-common.ts`'s `parseVcodeTableRows` and its tests first — both new vcode checks
  depend on it; if this file's content-budget or existing tests would need non-trivial rework to
  accommodate the new export, **stop and re-scope** rather than force it in (KISS/YAGNI; the
  function is additive-only per this plan's design, so a forced rework signals a wrong
  assumption about the existing table format).
- After building `vcode-citation.check.ts`, if the live-tree run finds **any** `V-CITE-02`
  violation beyond the two named in § Known Violations, **stop and add a third named, cited
  exemption** (filing a new tracking issue first) rather than silently widening the exemption
  list's matching logic (e.g. never turn `KNOWN_CITATION_EXEMPTIONS` into a prefix/glob match —
  that reintroduces the "blanket allow-list defeats the check" failure mode the issue warns
  against).
- After building `vcode-severity-sync.check.ts`, if the live-tree run finds **any**
  `V-SEVSYNC-01`/`V-SEVSYNC-02` violation (contradicting this plan's "zero known violations"
  finding), **stop and re-verify** the false-positive guard (§ Matcher Design step 4) against the
  specific triggering line before assuming the line is a genuine drift — the whole point of this
  check is that such drift is easy to miss by eye, so a first-run hit deserves a second look
  before landing a fix.
- If `EXPECTED_CHECK_COUNT`'s live-run value differs from this plan's estimated `+7`, that is not
  itself a stop condition — accept the live-run number as authoritative and move on (never
  hand-adjust to match the plan's estimate).

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no schema change; `EXPECTED_CHECK_COUNT` is a plain numeric literal bump, not a schema |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries an inline `— **AC**:` |
| `critical_files_exist` | PASS (vacuous — `## Critical Files` lists none) |
| `mitigation_concrete` | PASS — every `## Execution Strategy & Stop Conditions` bullet pairs its risk to a testable "if X then stop/re-scope/add-exemption" action, no bare "monitor"/"be careful" language |
