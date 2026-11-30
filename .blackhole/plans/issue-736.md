---
issue: #736
plan_base_commit: 09f2ef31
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #736

## Objective
Strip every issue-number (`#NNN`) and finding-ID (`F-NNNNN`) citation, and every "review round N"
incident-archaeology phrase, out of `//` and `/** */` comments in
`scripts/hooks-validate-file.test.ts` (`V-DOC-06`), while leaving the load-bearing technical
rationale in place and leaving every `test('#NNN: ...')` / `describe('... (#NNN)', ...)` title
string untouched — those are the accepted V-DOC-06 carve-out (issue number in the regression
test's own name), not a `//` comment, and this file already uses that carve-out consistently.
Comment-only change; zero behavior change; zero test-count change.

Router's local grep undercounted the site list (`~15` comment blocks, lines it named). A
full sweep of this planning pass — matching `#[0-9]{2,}`, `F-[0-9]{5}`, and the literal phrase
"review round" across every `//` line comment and the file's one `/** */` block comment,
excluding `test(`/`describe(` title strings — finds **21 comment blocks across 27 physical
comment lines** (`grep -cE "^\s*(//|\*|/\*\*).*(#[0-9]{2,}|F-[0-9]{5}|review round)"
scripts/hooks-validate-file.test.ts` reads `27` at `09f2ef31`; full line list in Task 1's AC and
Task 13's sweep pattern below). This is the same issue, not scope creep: the router's line list
was a representative sample from a quick grep, not an exhaustive count; the full list is the
actual work this issue asks for.

## Touch-Paths
- `scripts/hooks-validate-file.test.ts`

(Not under `src/**` and not a build source per `scripts/lib/build/targets.ts` — no generated
dist tree to enumerate. Single file, comment-only.)

## [docs_governance.enabled] Documentation Impact
None — comment-only edit inside a test file under `scripts/`; no `documentation/` tree consumer
is affected. Matches the router's `docs_impact: false`. Not a `documentation/`-tree change, so
`doc-governance.md` search-before-write/canonical-naming do not apply.

## Codebase Conventions
- **V-DOC-06 definition and carve-out** — `.claude/rules/blackhole-vcodes.md:61`: "Incident
  archaeology in source comments — issue/PR number, 'found by review of X', or change-history
  prose embedded in a comment (a regression test may carry its issue number in the **function
  name** only)." Enforcement site: `src/agents/reviewer.md` §26 (`reviewer.md:625-649`), whose
  **Incident-archaeology check** names the exact patterns this issue is about (`#\d+`, "found by
  review of X", "previously this only checked Y", "or equivalent change-history/incident prose")
  and whose **Non-goal** clause is binding on this edit: "never flag a comment that is the single
  canonical explanation of a subtle invariant... appearing at exactly one site... remove *copies*
  and *history*, never the one load-bearing explanation." Every edit below removes the ID/history
  citation only; the surrounding technical rationale (why the property under test matters) is
  kept verbatim wherever it does not itself restate history.
- **The file's own established carve-out pattern** — every `test('#NNN: ...')` call
  (`scripts/hooks-validate-file.test.ts:177,194,210,...,638`, 20 occurrences) and the one
  `describe('... (#580)', ...)` call (`:659`) already puts the issue number in the test/describe
  **title string**, not a `//` comment. This is the accepted carve-out, already used correctly
  and consistently throughout the file — Task Breakdown leaves every one of these 21 title
  strings untouched. Do not "fix" them; they are not the defect.
- **No new check module** — `V-DOC-06` is a review-time judgment audit
  (`reviewer.md` §26), not a `scripts/checks/*.check.ts` structural gate; this issue needs no new
  `.check.ts` file, no `facts.ts` export, and no `EXPECTED_CHECK_COUNT` change (retired by #704 —
  never plan to reintroduce it, per campaign context above). Confirmed by grep:
  `rg -l "hooks-validate-file" scripts/checks/` — no existing check module references this test
  file. This mirrors the `V-INT-02` "no new structural check" precedent already used for a prior
  Quick-track plan in this campaign (`.blackhole/plans/issue-747.md`, `## Codebase Conventions`).
- **Comment style already in the file** — `//` line comments for in-body test rationale, one
  `/** ... */` JSDoc block at the top of the file (`:28-31`) for the shared `permissionDecision`/
  `permissionReason` helper contract. Edits preserve both comment forms; only their content
  changes.

## Execution Strategy & Stop Conditions
- **Scope boundary (binding, not advisory)**: only `#[0-9]{2,}` issue/PR-number citations,
  `F-[0-9]{5}` finding-ID citations, and the literal phrase "review round" are in scope. General
  past-tense narrative prose without an explicit ID citation (e.g. "the fix widens containment
  to...", "`allWorktreeRoots` used to trust... unconditionally") is **not** touched by this plan
  even where it reads as mildly historical — rewriting all such prose file-wide is a materially
  larger, more subjective V-DOC-06 pass than this `size:s` issue asks for (`V-SCOPE-01`: no
  refactoring of untouched-by-this-issue prose). If a reviewer later wants that broader pass,
  it is a separate issue, not a scope amendment to this one.
- **Stop condition — accidental test-title edit**: if any edit under Task Breakdown below
  touches a `test(` or `describe(` call's title string (the first argument), stop immediately
  and revert that specific edit — the carve-out exists precisely to keep those citations. Verify
  before commit: `grep -cE "test\('#[0-9]" scripts/hooks-validate-file.test.ts` must read `20`
  and `grep -cE "describe\('.*#[0-9]" scripts/hooks-validate-file.test.ts` must read `1`, exactly
  matching the pre-edit baseline in Task 1 — any deviation means a title string was touched;
  revert and redo that one edit from the file content, not from memory.
- **Stop condition — test count drift**: this is a comment-only change. If the post-edit test run
  (Task 12) reports a pass count different from the Task 1 baseline (33), halt and diff the file
  against `git show 09f2ef31:scripts/hooks-validate-file.test.ts` — a test-count change means a
  `test(`/`describe(`/`for` line was accidentally altered, not just a comment, and must be
  reverted to the exact pre-edit structure before re-attempting the comment edit.
- **Stop condition — grep sweep non-zero**: if Task 13's sweep grep (`^\s*(//|\*|/\*\*).*(#[0-9]
  {2,}|F-[0-9]{5}|review round)`) returns any match after all edits, do not mark the issue done —
  either an edit in Task Breakdown was skipped, or a site outside this plan's list was found.
  Re-run the full-file discovery grep from Task 1's baseline evidence, diff the site list against
  Task Breakdown's 21 blocks, and add any newly-found site as an additional edit before re-running
  the sweep — never suppress the sweep or narrow its pattern to make it pass.

## Task Breakdown

- [ ] **Task 1 — TDD Baseline Verification**: Before editing anything, run
  `bun test scripts/hooks-validate-file.test.ts` and record the pass count, and re-run the
  discovery sweep `grep -nE "^\s*(//|\*|/\*\*).*(#[0-9]{2,}|F-[0-9]{5}|review round)"
  scripts/hooks-validate-file.test.ts` to confirm the site list below still matches the branch
  head (no drift from `09f2ef31` if another PR touched this file first).
  — **AC**: `bun test` output shows `33 pass, 0 fail` (30 static `test(` call sites; one is a
  `for (const filePath of NON_STRING_FILE_PATH)` loop over 4 items, `test(` at line 663,
  yielding `30 - 1 + 4 = 33` runtime tests); the baseline sweep grep returns exactly the 21-block
  site list enumerated in Tasks 2-10 below (line numbers may have shifted by a handful of lines
  if `09f2ef31` is not literally the implementer's branch head — match by comment *content*,
  quoted in this plan, not by line number).

- [ ] **Task 2 — Top-of-file docblock + inline F-ID (3 sites)**:
  1. `:15` — `// Behavioral contract for the Write|Edit PreToolUse gate (#447). Covers the three
     block classes` → `// Behavioral contract for the Write|Edit PreToolUse gate. Covers the
     three block classes` (drop `(#447)`).
  2. `:28` — `/** Structured stdout contract the PreToolUse harness reads (review round 1,
     F-00052):` → `/** Structured stdout contract the PreToolUse harness reads:` (drop
     `(review round 1, F-00052)`).
  3. `:45` — `      // Exit 2 feeds stderr (not stdout) back to the calling model (F-00052).` →
     `      // Exit 2 feeds stderr (not stdout) back to the calling model.` (drop `(F-00052)`).
  — **AC**: `grep -nE "#447|F-00052|review round" scripts/hooks-validate-file.test.ts` returns
  zero matches.

- [ ] **Task 3 — Leaf-resolution symlink comment (1 site, `:91-94`)**: `  // F-00048 (review
  round 1): containment used to resolve only the target's *dirname*, so a` → `  // Containment
  used to resolve only the target's *dirname*, so a` (drop `F-00048 (review round 1): `,
  capitalize `Containment`); the following 3 lines (`symlink at the leaf itself...` /
  `then a Write to...` / `exists.`) are unchanged.
  — **AC**: `grep -n "F-00048" scripts/hooks-validate-file.test.ts` returns exactly 1 remaining
  match (the inline reference inside Task 8's `:614-616` block, not yet edited at this point in
  the task order — full-file zero is verified by Task 13).

- [ ] **Task 4 — `#507` worktree-family cluster (2 sites)**:
  1. `:171-176` — drop the `#507: ` prefix and the `(F-00087)` parenthetical:
     ```
     // The hook process's own process.cwd() is wherever the harness happened to spawn it from
     // (typically the main clone, regardless of which worktree a worker is actually operating in),
     // so resolving containment from it treats every sibling worktree as "outside" and denies a
     // worker's own legitimate writes into its worktree. The payload's `cwd` field names
     // the tool call's actual working directory; the fix widens containment to every worktree of
     // that repo family (`git worktree list`), not just the one the hook process happens to sit in.
     ```
  2. `:207-209` — drop the `#507 AC3: ` prefix:
     ```
     // When the payload carries no `cwd` field at all (older harness versions, or a direct
     // manual invocation), the hook must fall back to the hook process's own process.cwd() rather
     // than crashing or silently skipping containment.
     ```
  — **AC**: `grep -nE "#507" scripts/hooks-validate-file.test.ts` returns exactly the 3
  `test('#507: ...')` title-string matches (`:177,194,210` — line numbers may have shifted by
  −1 from Task 2/3 edits; match by content) and zero `//`-comment matches.

- [ ] **Task 5 — `#510`/`F-00088` scratchpad_dir cluster (6 sites)**:
  1. `:221-227` — drop the `#510/F-00088: ` prefix and delete the trailing archaeology sentence
     (`This is the missing deny-side test F-00089 flagged — the pre-fix behavior allowed this
     exact case.`) entirely — the preceding sentences already state the property under test:
     ```
     // `allWorktreeRoots` used to trust every worktree `git worktree list --porcelain`
     // reported unconditionally — `git worktree add` is ungated (no bash-pattern blocks it), so one
     // such call from inside a legitimate worktree permanently widened the Write/Edit containment
     // allow-list to an arbitrary directory. Orchestrator-reproduced: a worktree registered under an
     // unrelated parent dir (neither nested under the main clone nor under a configured
     // `scratchpad_dir`) must now be excluded from the root set, so a Write into it is denied.
     ```
  2. `:250-254` — drop the `#510 ` prefix only; keep `property 2:` and the trailing
     `(property 7)` cross-reference — that numbering is a pre-existing file-internal convention,
     not an issue/PR/finding-ID citation, and is out of this plan's scope boundary (see
     Execution Strategy):
     ```
     // property 2: a worktree nested under the campaign's configured `scratchpad_dir` (the
     // documented location for worker worktrees, e.g. `/tmp/blackhole-campaign/wt-42`) is accepted,
     // not just worktrees nested under the main clone. The hook process is spawned from `mainRepo`
     // while the payload names the scratchpad worktree as `cwd` — proving `scratchpad_dir` is read
     // via `mainCloneRoot(payload.cwd)`, not the hook process's own `process.cwd()` (property 7).
     ```
  3. `:279-281` — drop `#510 `, keep `property 6:`:
     ```
     // property 6: the scratchpad_dir value is realpath'd through the same resolution as every
     // other containment comparison — a symlinked scratchpad_dir must still accept a worktree
     // created under its real target, not just under the literal symlink path.
     ```
  4. `:317-318` — drop `#510 `, keep `property 4:`:
     ```
     // property 4: a malformed .blackhole/config.json must fall back to main-clone-only
     // containment, never fall open to trusting an unparseable value's worktree anyway.
     ```
  5. `:342-343` — drop `#510 `, keep `property 4:`:
     ```
     // property 4: a config.json that parses fine but carries no scratchpad_dir key must also
     // fall back to main-clone-only, not silently trust the worktree anyway.
     ```
  6. `:366-368` — drop `#510 `, keep `property 5:`, and replace the inline `F-00088` citation
     with a generic description of the same failure class:
     ```
     // property 5: a bare system temp dir as scratchpad_dir would accept a worktree created
     // almost anywhere under it — the same failure reopened through config instead of
     // through an ungated `git worktree add`. Must be rejected, falling back to main-clone-only.
     ```
  — **AC**: `grep -nE "#510|F-00088|F-00089" scripts/hooks-validate-file.test.ts` returns exactly
  the 6 `test('#510: ...')` title-string matches and zero `//`-comment matches; `grep -c
  "property [0-9]" scripts/hooks-validate-file.test.ts` still reads `6` (unchanged — the
  `property N` labels themselves are preserved, only `#510`/`F-00088` tokens removed).

- [ ] **Task 6 — Malformed-stdin comment (1 site, `:528-531`)**: `  // F-00051 (review round 1):
  a malformed stdin payload used to be swallowed into `{}`, which` → `  // A malformed stdin
  payload used to be swallowed into `{}`, which` (drop `F-00051 (review round 1): `, capitalize
  `A`); the following 3 lines are unchanged.
  — **AC**: `grep -n "F-00051" scripts/hooks-validate-file.test.ts` returns zero matches.

- [ ] **Task 7 — `#714` and `#620` blocks (2 sites)**:
  1. `:387-391` — drop the `#714: ` prefix:
     ```
     // BARE_TEMP_DIRS is built with path.resolve() (no symlink resolution), so a bare temp
     // root reached only through a symlinked ancestor evades classification — the same defect that
     // makes os.tmpdir() (/var/folders/... on darwin, realpath /private/var/folders/...) slip past
     // the check on macOS. Reproduced portably here via a fresh symlink whose target is the
     // worker's own realpath'd temp root, so the failure is observable on Linux CI too.
     ```
  2. `:417-420` — drop the `#620: ` prefix, capitalize `When`:
     ```
     // When BLACKHOLE_ASSIGNED_WORKTREE is set to a registered family worktree, containment
     // narrows to that single root — writes inside it are allowed, writes to the main clone or a
     // sibling worktree are denied with outside-assigned-worktree. Unset or invalid env → fail-open
     // to today's all-roots containment (no regression for orchestrator / non-campaign sessions).
     ```
  — **AC**: `grep -nE "#714|#620" scripts/hooks-validate-file.test.ts` returns exactly the 1
  `test('#714: ...')` and 5 `test('#620: ...')` title-string matches (`:421,433,448,478,490` —
  the `without assigned worktree env, main-clone writes remain allowed` test at `:478` is a
  `#620` title too, not just the 4 asserting the assigned-worktree behavior directly), zero
  `//`-comment matches.

- [ ] **Task 8 — `#512` no-git-context cluster (5 sites)**:
  1. `:557-560` — drop the `#512: ` prefix, drop the `(the pre-#512 fail-open)` parenthetical:
     ```
     // Outside a git context, `allWorktreeRoots` has nothing to resolve, so the check falls
     // back to bounding writes to the payload's own cwd subtree rather than skipping containment
     // outright. The pattern-based system-path checks never depended on git
     // and must still fire first, unaffected by the fallback.
     ```
  2. `:572-574` — drop `#512: `, capitalize `Outside`:
     ```
     // Outside a git context, a write inside the payload cwd's own subtree is the routine case
     // (an agent working within its own session directory) and must not be denied just because
     // containment could not be resolved from git.
     ```
  3. `:592-594` — drop `#512: the residual gap this issue closes — `, capitalize `Outside`:
     ```
     // Outside a git context, a target that matches no
     // denylist pattern but resolves outside the payload's own cwd subtree must now be denied rather
     // than accepted as "anywhere on disk".
     ```
  4. `:614-616` — drop `#512: `, capitalize `A`, replace the inline `F-00048` citation with a
     generic description:
     ```
     // A Write target that is itself a symlink escaping the payload cwd subtree, with no git
     // context, must also be denied — the same leaf-resolution handling applies to the cwd
     // fallback bound exactly as it does to the worktree-root bound.
     ```
  5. `:634-637` — drop `#512 follow-up: `, capitalize `The`, replace the inline `#510/F-00088`
     citation with a generic description:
     ```
     // The cwd fallback bound is only as narrow as `cwd` itself. A session whose
     // cwd resolves to a bare temp root is no narrower than accepting everything — the same
     // breadth check already applied to `scratchpad_dir`, reusing `isAcceptableScratchpadDir`
     // rather than a second breadth check. Must be refused, not silently trusted as a
     // containment root.
     ```
  — **AC**: `grep -nE "#512|F-00048" scripts/hooks-validate-file.test.ts` returns exactly the 5
  `test('#512: ...')` title-string matches, zero `//`-comment matches (this also clears the
  `F-00048` occurrence deferred from Task 3's AC note).

- [ ] **Task 9 — `#580` uncaught-exception block (1 site, `:650-658`)**: this is the one block
  needing a reword beyond prefix-stripping — the archaeology is baked into past tense
  ("Before this fix, that fell through to...") and a citation of a working-note path, not just a
  removable token:
  ```
  // Uncaught-exception fail-open regression: a non-string `file_path` reaches
  // `hook-event-log.js`'s `resolveExistingAncestor` (line 96, `path.resolve(p)`, reached via
  // `isUnderRoot`←`isInsideAnyRoot` from the worktree-containment check at main() line 101) and
  // throws a `TypeError` outside every existing try/catch. An uncaught exception here falls
  // through to bun's default exit 1 — the wrapper's (claude-native-settings.ts) fail-OPEN
  // condition — converting what should be a refusal into a silent allow of the V-SEC-11 gate.
  // Every non-string shape is exercised, not just one, to prove the fix closes the defect class
  // rather than a single type.
  ```
  Leave the `describe('validate-file-changes.js — uncaught validator crash fails closed, not
  open (#580)', ...)` title string at `:659` untouched — it is the carve-out.
  — **AC**: `grep -nE "\(#580\)|investigation note|issue-580-investigation" scripts/hooks-validate-file.test.ts`
  returns exactly 1 match, the `describe(` title string (`:659`); zero `//`-comment matches.

- [ ] **Task 10 — describe/test title strings, negative control (0 edits, verification only)**:
  Confirm no title-string carve-out was touched by Tasks 2-9.
  — **AC**: `grep -cE "test\('#[0-9]" scripts/hooks-validate-file.test.ts` reads `20`;
  `grep -cE "describe\('.*#[0-9]" scripts/hooks-validate-file.test.ts` reads `1` — both identical
  to the Task 1 baseline count.

- [ ] **Task 11 — Property-numbering preservation, negative control (0 edits, verification
  only)**: Confirm Task 5's `property N` labels were preserved, not swept up by the ID removal.
  — **AC**: `grep -c "property [0-9]" scripts/hooks-validate-file.test.ts` reads `6`, identical
  to the pre-edit count.

- [ ] **Task 12 — Full regression run**: Run `bun test scripts/hooks-validate-file.test.ts` on
  the fully-edited file.
  — **AC**: `33 pass, 0 fail` — identical pass count to Task 1's baseline (comment-only change,
  zero behavior drift). Any other count means a `test(`/`describe(`/loop line was accidentally
  altered — see Execution Strategy's test-count stop condition.

- [ ] **Task 13 — Full-file sweep (the master AC)**: Sweep the entire file for any remaining
  V-DOC-06 citation outside a `test(`/`describe(` title string.
  — **AC**: `grep -cE "^\s*(//|\*|/\*\*).*(#[0-9]{2,}|F-[0-9]{5}|review round)"
  scripts/hooks-validate-file.test.ts` reads `0`. Scope path: the whole of
  `scripts/hooks-validate-file.test.ts` (single file, no wider tree walk). Exemption: none — the
  pattern already excludes `test(`/`describe(` lines by anchoring to a leading `//`/`*`/`/**`
  comment marker, so this is a true zero-exemption sweep-to-zero over the file's comment content.

## Sprint Contract
Every task above carries its own `— **AC**:`; the blanket "all tests and linters pass" phrasing
applies only where a task has no narrower AC (none here — every task has one, and Task 12/13
additionally serve as the whole-file regression + sweep gate).

## References
- Issue: #736 (`[Discovery]` — router body-hash computed from title + orchestrator hint only,
  `gh issue view` unreachable at handle time; local grep against
  `scripts/hooks-validate-file.test.ts` at `09f2ef31` independently confirms and supersedes the
  router's approximate `~15` estimate with the exhaustive 21-block list above)
- `.claude/rules/blackhole-vcodes.md:61` (`V-DOC-06` definition + carve-out)
- `src/agents/reviewer.md:625-649` (§26 Comment Discipline Audit — detection, exemption,
  non-goal)
- `.blackhole/plans/issue-747.md` (`## Codebase Conventions`, "No new structural check"
  precedent for a Quick-track, comment/doc-only fix in this campaign)
- Prior work on this file, `#714`/`#728` (both merged) — the orchestrator hint's stated blocker;
  no further dependency on either for this comment-only edit
