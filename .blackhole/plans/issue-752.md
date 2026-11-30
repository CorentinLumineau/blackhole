---
issue: "#752"
plan_base_commit: 50a85faf
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #752

## Objective

`carryManifest()` (`scripts/lib/carry-staged-artifacts.ts`) writes to two manifest-supplied
paths — `entry.staged_path` (read) and `entry.target_path` (written) — with no check that either
resolved path stays inside the root it is supposed to be bounded by. The manifest is
model-authored JSON produced by `planner`/`investigator` agents whose context includes untrusted
forge issue bodies (`blackhole-state.md` § Staging). A crafted issue body is a plausible
prompt-injection vector that steers a producing agent into staging an entry whose `target_path`
(or `staged_path`) escapes its root; the carry step then performs the write without a human
reading each entry — which is exactly the point of mechanizing it (issue #715). This plan adds a
containment gate closing that gap, without weakening any of the file's existing skip/throw
behavior.

## Root Cause (verified against source, not assumed)

- `carryManifest` (`scripts/lib/carry-staged-artifacts.ts:216-218`, current `main` at
  `50a85faf`) computes `stagedAbs = path.join(stagingRoot, entry.staged_path)` and
  `targetAbs = path.join(repoRoot, entry.target_path)`, then reads/writes at those paths
  unconditionally. `validateEntries` (`:66-94`) — the only prior gate — checks field presence and
  the `target_kind` enum only; it performs no path-shape or containment validation.
- **The originally-scored trust-model objection does not hold, and the issue's own provenance
  says why**: `deriveConcernSlug()` (`scripts/lib/concern-slug.ts`) sanitizes hard
  (`replace(/[^a-z0-9]+/g, '-')`) and is genuinely traversal-proof, but it feeds
  `planTargetPath()`/`reviewTargetPath()` only — verified via grep, it is never called on this
  code path. `target_path`/`staged_path` in a manifest entry are free JSON text an LLM producer
  writes directly; nothing forces them through the sanitizer. The SSOT sanitizer is correct and
  irrelevant to this defect.
- **The defect surface changed shape since #752 was filed.** PR #773 (issue #760, merged as
  `50a85faf`) gave `carryManifest` a second root: `stagedAbs` now resolves against
  `opts.stagingRoot` (default `repoRoot`) while `targetAbs` always resolves against `repoRoot`
  (`:198-211`, two-root resolution design note). There are now two independent join sites, each
  needing its own containment check against its own root — a single "must be under repoRoot"
  assertion would be wrong for `staged_path` whenever `stagingRoot !== repoRoot` (the production
  invocation shape per `implementer.md` § Carry Staged Artifacts, main clone as `stagingRoot`,
  worktree as `repoRoot`).
- **Not the root cause** (ruled out): `validateEntries`'s field/enum checks, `decideCopyMode`,
  the frontmatter rewrite, and the `append_row` dedup helpers are all unaffected — none of them
  resolve or write a filesystem path; the defect is isolated to the two `path.join` computations
  in `carryManifest`'s write loop and the write calls that immediately follow them.

## Design Rulings

Answering the four questions this plan is required to rule on, not leave open.

**1. Containment rule per join site (two roots, two rules, stated separately — never one shared
`repoRoot` assertion).**
- `stagedAbs = path.join(stagingRoot, entry.staged_path)` must resolve inside `stagingRoot`.
- `targetAbs = path.join(repoRoot, entry.target_path)` must resolve inside `repoRoot` — this
  bounds at the repo root, not at `documentation/`, so the existing `ARCHITECTURE.md`
  root-level `append_row` target (outside `documentation/`, inside the repo) keeps carrying
  unchanged. `opts.stagingRoot` defaults to `repoRoot` (`:211`), so when a caller never passes
  `--staging-root` both rules collapse to the same root, matching pre-#760 behavior exactly.

**2. Where the check belongs: inside `carryManifest`, not the CLI, and not inside
`validateEntries` either.**
- Not the CLI (`scripts/carry-staged-artifacts.ts`): the CLI is one caller; `carryManifest` is
  the library every caller (present and future) goes through. A CLI-only check protects nothing
  it doesn't already indirectly protect, and duplicates the join-path logic the library already
  owns (V-INT-02, V-SOLID-01 — one component owns "is this write allowed").
- Not `validateEntries`: that function's signature is `(entries: unknown[])` — it never receives
  `repoRoot`/`stagingRoot` and is called directly, with that exact signature, by 6 existing tests
  in `scripts/lib/carry-staged-artifacts.test.ts`. Widening it to take both roots is a breaking
  signature change to a function whose entire contract today is "shape validation only," to add a
  concern (path safety against a caller-supplied root) that has nothing to do with field
  presence. `carryManifest` already computes `stagedAbs`/`targetAbs` once per entry and already
  has both roots in scope — the check is one `if` per computed path, placed immediately after
  those two `path.join` calls, before either path is touched by `fs`.

**3. Failure mode: skip, not throw — and explicitly distinguished from the existing fatal throw
a few lines below it.**
`carryManifest` already draws this line once, and this fix reuses it rather than inventing a
third failure class:
- **Fatal throw** (`:220-228`, unchanged by this plan): a *declared* `staged_path` that is not
  found under `stagingRoot`. This signals a broken **invocation** — the caller passed a
  `stagingRoot` that doesn't have the files the manifest promised — and halts the whole carry,
  because every other entry's result is now suspect too.
- **Validation-level skip** (`validateEntries`, `:79-89`; the passing precedent test at
  `scripts/carry-staged-artifacts.test.ts:99-132`): a malformed field is *that entry's* problem
  and never blocks a different producer's valid entry from carrying.
- A containment violation is **entry-scoped adversarial content**, not a caller misconfiguration
  — the same classification as a malformed field, not the same as an absent staged file. It
  therefore joins the skip side: push `{ index, reason }` onto the same `skipped` array
  `validateEntries` returned, `continue` to the next entry, and let everything else in the
  manifest still carry. This also means the CLI's existing exit-code contract
  (`scripts/carry-staged-artifacts.ts:62-64` — exit 1 only when *nothing at all* carried) needs
  no new branch: a manifest with one escaping entry and one valid entry still exits 0 (matches
  the line-99 precedent's semantics); a manifest where every entry escapes exits 1 (matches the
  line-213 precedent).

**4. `path.resolve` + prefix comparison is not sufficient — symlink resolution matters, and this
codebase has already paid for getting this wrong once.**
Commit `100b8124` (#734, closing #714) fixed exactly this defect class in
`templates/hooks/pretooluse/utils/hook-event-log.js`: `BARE_TEMP_DIRS` was built with
`path.resolve()`, which does not follow symlinks, so a bare temp root reached only through a
symlinked ancestor slipped past the breadth guard. That file's fix — and the primitive this plan
reuses the *algorithm* of — is `resolveExistingAncestor` (walk up to the nearest existing
ancestor, `fs.realpathSync` it) plus `isUnderRoot` (compare both sides through that same
resolution). The identical class of gap applies here: `documentation/` (or any intermediate
directory in a `target_path`) could itself be a symlink pointing outside `repoRoot`, and a
`new_file` entry's leaf routinely does not exist yet, so a bare `fs.realpathSync(targetAbs)`
would throw — the ancestor walk-up is required, not optional.
**Not literally imported**: `hook-event-log.js` is a CommonJS template mirrored by the build
system into multiple platform-specific hook dist trees (`.claude/hooks/...`,
`plugins/blackhole/hooks/...`); `scripts/lib/*.ts` is a disjoint Bun/ESM module tree with no
shared build target. There is no existing bridge between the two, and grep confirms
`resolveExistingAncestor` has never been referenced from `scripts/`. The fix below
re-implements the same ~10-line algorithm locally in `scripts/lib/carry-staged-artifacts.ts` —
duplication of an *algorithm* across two genuinely disjoint runtimes, not duplication of a
*module* that could be imported (V-INT-02 does not apply between modules with no shared build
target). `scripts/lib/hook-event-triage.ts:53`'s `resolveWorktreePath` was checked as a possible
existing TS-side helper and rejected: it does `fs.realpathSync(path.resolve(p))` with a
catch-fallback to bare `path.resolve(p)` on failure — for a `new_file` target that doesn't exist
yet, that fallback silently drops all symlink protection on every intermediate directory, which
is precisely the case this plan needs to catch. It is reused nowhere by this plan; a new,
walk-up-capable helper is required.

**Corrects one literal AC bullet, empirically.** The issue's AC asks for a test proving "an
absolute `target_path` (e.g. `/tmp/escape.md`) is likewise skipped — `path.join` does not
neutralize it the way callers often assume." Verified directly (`bun -e`, this plan's
provenance-checking obligation): `path.join('/repo/root', '/etc/passwd')` evaluates to
`/repo/root/etc/passwd` — `path.join`, unlike `path.resolve`, does **not** treat an absolute
later segment as an anchor reset; it concatenates and lexically normalizes. A bare absolute
`target_path` therefore stays contained under `repoRoot` today and is not itself an escape
vector through the `path.join` calls this file actually uses (confirmed: `path.join`, not
`path.resolve`, at `:217-218`). The containment gate (Design Ruling 1-3) still runs against it —
robustly, since it checks the *resolved outcome*, not which join function produced it — so this
is not a hole; it is a corrected test expectation. Task 2 below adds the absolute-path case as a
regression guard proving it **carries** (lands under `repoRoot`), not a case proving it is
skipped, with a comment citing this ruling so a future reader doesn't "fix" the assertion back to
the issue's original, empirically incorrect expectation. `../`-relative escapes remain the real,
verified vector (`path.join('/repo/root', '../../etc/passwd')` → `/etc/passwd`) and are covered
unchanged by Design Rulings 1-3.

## Recommendation to router/orchestrator — `route.security_review_required`

Issue #752 currently carries `"route": null` (no router pass has run). This plan's own judgment,
per the task's instruction to rule on it explicitly: **set `route.security_review_required:
true`** for this issue's review phase. Rationale — this is a Tampering threat (STRIDE, see
Threat Model below) where the attacker-controlled input (a forge issue body reaching a planner's
context) is several hops removed from the vulnerable sink (a filesystem write inside
`carryManifest`), which is exactly the shape `review-core.md` § Security-mode review exists to
catch with a dedicated attack-signature scan rather than a routine quality pass. Because no
`route` object exists yet, this Standard Track plan's own `## Threat Model` section below fires
via the **content-fallback** trigger (`planner.md` § Standard Track: no `route` object → scan
Touch-Paths for an injection-surface touchpoint — this is squarely one), independent of whatever
the router later decides.

## Touch-Paths
- `scripts/lib/carry-staged-artifacts.ts`
- `scripts/lib/carry-staged-artifacts.test.ts`
- `scripts/carry-staged-artifacts.test.ts`

No `src/**` build source is touched and no generated dist tree needs regenerating — `scripts/`
and `scripts/lib/` are Bun-run tooling, not `src/agents/*.md`/`src/references/*.md` build input,
so `scripts/lib/build/targets.ts`'s per-platform mirroring does not apply here (verified: neither
file path appears in `targets.ts`). `scripts/carry-staged-artifacts.ts` (the CLI entrypoint) is
listed only as context, not a Touch-Path — Design Ruling 2 places the fix entirely inside
`carryManifest`, so the CLI file itself needs no code change.

## Documentation Impact
None. This is a containment-check bugfix confined to an existing library function and its two
test files; no `ARCHITECTURE.md`/`DESIGN.md` entry or consumer-facing doc describes
`carryManifest`'s internals at a level this change makes stale, and `blackhole-state.md` § Staging
already documents the manifest schema this fix does not alter (Scope: manifest schema is
explicitly out — see below).

## Critical Files
N/A — every file this plan's containment gate depends on (`carryManifest`, `validateEntries`,
both roots) is already listed under Touch-Paths as a file this plan modifies; there is no
separate pre-existing sensitive touchpoint this plan reads but does not itself change.

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|---|---|---|---|
| Skip vs. throw classification for a bad manifest entry | Field-shape violations and (after this plan) containment violations are entry-scoped, non-fatal `skipped[]` pushes; only a caller-misconfiguration (declared `staged_path` absent under the given `stagingRoot`) stays a fatal `throw` | `scripts/lib/carry-staged-artifacts.ts:66-94` (`validateEntries`), `:220-228` (existing fatal throw) | V-INT-01, V-PAT-03, Design Ruling 3 above |
| Symlink-aware containment comparison | Compare paths walked up to their nearest existing ancestor and `realpath`'d, never a raw `path.resolve()`/`.startsWith()` string comparison | `templates/hooks/pretooluse/utils/hook-event-log.js:95-118` (`resolveExistingAncestor`/`isUnderRoot`, commit `100b8124`/#734/#714) | Design Ruling 4 above — same algorithm, independently re-implemented (disjoint module systems, not V-INT-02) |
| `append_row` dedup discriminator delegation | Reuse `check-common.ts`'s `appendIndexRowIfAbsent` / the shared citation-suffix helper rather than a second mechanism | `scripts/lib/carry-staged-artifacts.ts:145-191` | V-INT-02 — cited for continuity; this plan does not touch these functions |
| bun:test temp-dir fixtures | `withTempDir` (lib-level, synchronous tests) vs. `makeTempDir` + manual `fs.rmSync` in `afterEach` (CLI-level, async `Bun.spawn` tests) — two fixtures for two genuinely different async shapes, not inconsistency | `scripts/lib/test-fixtures.ts` (`withTempDir`), `scripts/lib/fs.ts` (`makeTempDir`) | V-INT-01 |

## Threat Model

Triggered via Standard Track's content-fallback (no `route` object exists yet for issue #752;
Touch-Paths scan finds an injection-surface touchpoint — untrusted forge issue body → LLM-authored
manifest entry → filesystem write).

| Threat | Severity | Mitigation Status |
|---|---|---|
| **Spoofing** — no identity/auth boundary exists inside `carryManifest`; producer identity (`planner`/`investigator`) is established upstream by the orchestrator's own agent dispatch, not by this function | Low | Accepted Risk — out of this component's boundary; unaffected by this plan |
| **Tampering** — a manifest entry's `staged_path`/`target_path` steered (via prompt injection from an untrusted forge issue body reaching a producing agent's context) to resolve outside its root and write/read there | High | Mitigated — this plan's containment gate (Design Rulings 1-4) rejects any entry whose resolved path escapes its root, at both join sites, symlink-aware |
| **Repudiation** — an escaping entry could otherwise leave no trace distinguishing it from an ordinary carried/skipped entry | Medium | Mitigated — the containment skip carries a distinguishing `reason` string naming the offending field and root (Design Ruling 3); the CLI already surfaces every `skippedEntries[]` reason on stderr unchanged, so this plan adds no new plumbing, only a new reason string |
| **Information Disclosure** — a `target_path` that stays *inside* `repoRoot` (so it passes this plan's gate) but targets a sensitive in-repo path outside `documentation/` (e.g. `.git/hooks/pre-commit`, `src/agents/planner.md`) is not rejected by a repo-root-only containment rule | Medium | **Accepted Risk, explicitly out of this plan's scope** — the issue's own Scope section excludes the manifest schema and producer-prompt hardening; a repo-root boundary is what issue #752 asks for and what AC bullet 5 requires (`ARCHITECTURE.md` — a legitimate root-level target — must keep carrying). Narrowing the write surface to specific allowed subtrees is a materially different, broader change and is noted here as a candidate follow-up kaizen finding, not silently absorbed into this fix |
| **Denial of Service** — a manifest with many escaping entries | Low | Mitigated — each rejected entry costs two bounded `resolveExistingAncestor` ancestor-walks (at most as many steps as the path has segments); no unbounded work, no change to the existing "all-entries-skipped → CLI exit 1" surfacing |
| **Elevation of Privilege** — `carryManifest` already runs at the implementer's own filesystem privilege level; this plan narrows *what* it will write to, not *what privilege* it writes with | Low | Accepted Risk — unchanged privilege boundary, orchestrator/implementer trust model, not this issue's concern |

## Scope

**In**: `scripts/lib/carry-staged-artifacts.ts` (`carryManifest`, plus two new module-private
helpers), its test file, and `scripts/carry-staged-artifacts.ts`'s existing CLI test file
(new regression cases only — the CLI script itself needs no code change per Design Ruling 2).

**Out** (unchanged from the issue's own stated scope, re-affirmed after re-reading current
`main`):
- The manifest schema itself (`scripts/checks/staging-schema.check.ts`,
  `blackhole-state.md` § Staging) — this plan does not make `target_path` absolute (Option B was
  already weighed and rejected in `.blackhole/plans/issue-760-design.md`, and re-litigating it
  here is out of scope) and does not add a new schema field.
- The producing agents' prompts (`planner`, `investigator`) — a producer-side fix does not remove
  the need for this consumer-side check, and this plan does not touch `src/agents/*.md`.
- Narrowing the in-repo write surface below "anywhere inside `repoRoot`" (see Threat Model,
  Information Disclosure row) — a materially different, broader change than issue #752 asks for.
- No `CONTENT_GATE_BUDGETS` value is raised to make this diff fit.

## Execution Strategy & Stop Conditions

- If any pre-existing test in `scripts/lib/carry-staged-artifacts.test.ts` or
  `scripts/carry-staged-artifacts.test.ts` fails after adding the containment gate, halt
  implementation and revert the gate before proceeding — this fix must not narrow any currently-
  passing carry, only reject a strictly new class of previously-accepted input.
  Existing precedents this must not break: the `ARCHITECTURE.md` worked-example test
  (`scripts/lib/carry-staged-artifacts.test.ts:225-269`) and both `#760` two-root tests
  (`:272-322`).
- If the new symlink-based regression test (Design Ruling 4) cannot be authored in a
  Linux-observable way on this workstation, block and escalate rather than silently dropping that
  coverage — do not substitute a weaker `path.resolve`-only assertion for it.
- If `bun run scripts/carry-staged-artifacts.ts --manifest <escaping-entry manifest> --repo-root
  <dir>` still exits 0 with the escaping entry's target path present on disk after the fix lands,
  abort the implementation task and re-check the containment gate's placement relative to the
  `fs.mkdirSync`/`fs.writeFileSync` calls — the check must run before either.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/lib/carry-staged-artifacts.test.ts scripts/carry-staged-artifacts.test.ts` to confirm the current (pre-fix) suite is fully green. — **AC**: baseline pass/fail counts quoted in the completion evidence; 0 failures.
- [ ] **Write Failing Tests — lib-level containment cases**: In `scripts/lib/carry-staged-artifacts.test.ts`, add cases for: (a) `target_path: "../escape.md"` skipped with a containment reason, nothing written outside the temp repo root; (b) `staged_path` escaping `stagingRoot` (symmetric to (a), using `opts.stagingRoot`) skipped with a containment reason; (c) a symlinked intermediate directory (e.g. a `documentation` symlink pointing at a sibling temp dir) causes a lexically-safe `target_path` to still be rejected; (d) an absolute-looking `target_path` (e.g. `/etc/passwd`) is **contained and carries** under `repoRoot` (Design Ruling 3 correction — assert the verified `path.join` outcome, not the issue's literal "skipped" wording), with a comment citing this plan's Design Rulings section. — **AC**: all four new cases exist and fail (or, for case (d), assert something the pre-fix code does not yet guarantee is intentional — see note below) against the pre-fix code.
- [ ] **Write Failing Test — CLI end-to-end containment case**: In `scripts/carry-staged-artifacts.test.ts`, add one case proving the CLI surfaces a containment-skip end to end: exit code, stderr containing the reason and entry index, and the escaping path absent from disk. — **AC**: test exists and fails against the pre-fix CLI.
- [ ] **Implement Minimal Logic**: Add module-private `resolveExistingAncestor`/`isWithinRoot` helpers to `scripts/lib/carry-staged-artifacts.ts` (Design Ruling 4 algorithm) and insert the two containment checks (Design Rulings 1-3) into `carryManifest`'s per-entry loop, immediately after `stagedAbs`/`targetAbs` are computed and before the existing fatal `fs.existsSync(stagedAbs)` check. No change to `validateEntries`'s signature or `scripts/carry-staged-artifacts.ts` (the CLI file). — **AC**: all tests from the previous two tasks now pass; no file outside Touch-Paths modified.
- [ ] **Verify Integrity**: Run `bun test scripts/lib/carry-staged-artifacts.test.ts scripts/carry-staged-artifacts.test.ts` (full pass/fail counts), then `bun run verify`. — **AC**: both commands exit 0, full suite green, counts quoted in the completion evidence.

## Sprint Contract

### Machine-verifiable
- `bun test scripts/lib/carry-staged-artifacts.test.ts scripts/carry-staged-artifacts.test.ts` exits 0 with the four new lib-level cases and one new CLI case passing, and every pre-existing case in both files still passing (byte-identical pass count plus the new cases).
- `bun run verify` exits 0.
- A manifest entry whose `target_path` resolves (lexically or through a symlinked ancestor) outside `repoRoot`, or whose `staged_path` resolves outside `stagingRoot`, appears in `CarryOutcome.skippedEntries` with a reason naming the offending field and root, and its path is absent from disk after `carryManifest` returns.
- The existing `ARCHITECTURE.md` root-level `append_row` target and every entry in the
  `blackhole-state.md` § Staging worked-example fixture still carry unchanged.

### Human-verifiable
- The new symlink-based test genuinely exercises a symlinked intermediate directory (not just a `..`-relative string), matching the class of defect `100b8124` fixed for the hooks file.

## Rollback
Revert the containment-gate insertion and the two new helper functions in
`scripts/lib/carry-staged-artifacts.ts`, and the new test cases in both test files. No schema,
manifest, or migration state is touched by this change — a `git revert` of the single commit is
sufficient and self-contained.
