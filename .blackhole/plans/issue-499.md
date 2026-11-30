---
issue: 499
plan_base_commit: ac80755
track: standard
task_type: feature
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Issue #499 — Doc-health signal: close the always-on-channel gap (R-001)

## Objective

Settle which of the issue's two readings holds, then close the gap it implies. **Determination:
Reading 2 (a real gap) — verified, not assumed.** `grep -rln "doc-health\|doc_debt\|DOC_HEALTH"
src/references/*.md src/agents/*.md` on `ac80755` returns only `doc-governance.md` itself (the
detector's own spec) — no agent prompt reads the signal anywhere, at turn start or otherwise.
`bun run verify` is 52/52 on `ac80755` (the issue's cited "44/44" is stale — same drift pattern
as #498/#558/#564/#565, noted but not itself in scope here). `V-DOCHEALTH-03` stays advisory
either way; this plan does not change that.

**The fix is not a literal port of mercure's `SessionStart` hook.** mercure's workflow skills
each run inside their own interactive Claude Code CLI session, restarted often — `SessionStart`
fires at exactly the boundary mercure needs ("every workflow phase"). blackhole's orchestrator is
the opposite shape: one continuous agent session looped across many turns
(`checkpoint-protocol.md` § Turn ID rules; `orchestrator-runtime.md` § Turn-end gate) — a literal
`SessionStart` hook would fire once per orchestrator *session*, not once per *turn*, and would
under-deliver the exact guarantee the issue is chasing. blackhole already has the right-shaped
primitive: `blackhole-state.md` § Sync documents forge reconciliation running "automatic and
silent... at Phase 0 bootstrap, start of every orchestrator turn, Phase 5 loop, before parallel
batch scheduling" — a markdown-instructed protocol step, not a Claude Code hook, and it already
achieves the exact cadence mercure's `SessionStart` hook achieves for its own architecture. This
plan adds a second step at that same cadence for doc-health, rather than inventing
PreToolUse/SessionStart-style native hook machinery for a purely advisory notification
(`V-YAGNI-01`/`V-KISS-01` are BLOCK-severity here per the spawn brief, and correctly so — nothing
about this signal needs a Claude-Code-native event to observe it; the orchestrator's own turn
loop already provides an equivalent-or-better observation point it does not yet use).

**Scope-1 only.** `doc-health.check.ts` audits blackhole's own `documentation/` tree
(`ADR-021 D6`) — a check that only exists, and only makes sense, inside blackhole's own dev repo
(self-hosting/dogfood campaigns, exactly this session's context). It is not shipped to consumer
repos (`scripts/` is absent from every compiled distribution target —
`scripts/lib/build/targets.ts` compiles `SKILL.md`/`references/`/`agents/` only). Scope-2
(checking a *consumer* repo's `documentation/` tree) is a separate, deferred concern (issue
#464). The turn-start wiring below is therefore existence-gated on
`scripts/checks/doc-health.check.ts` being present at repo root — inert, not erroring, on every
non-self-hosting deployment. This distinction was not spelled out anywhere before this plan and
is exactly the kind of residual the issue's AC asks to be stated rather than left implicit.

Pareto (unchanged from the issue): Gain 5, Effort 4 → Priority 35, clears `min_priority`.

## Touch-Paths

- `scripts/doc-health-signal.ts` (new) — plus its co-located test
- `scripts/doc-health-signal.test.ts` (new)
- `src/references/blackhole-state.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/references/doc-governance.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)

No change to `scripts/checks/doc-health.check.ts`: `evaluateDocTreeHealth` is already exported
and reusable as-is (`V-INT-02` — the new script imports it, it does not re-derive the
aggregation logic). No change to `scripts/lib/build/facts.ts` (declared off-limits this wave —
#558's slot) and none is needed: this plan adds no `scripts/checks/*.check.ts` module, so
`EXPECTED_CHECK_COUNT` is untouched and `bun run verify`'s check count does not change.

## Documentation Impact

None — this plan does not create or modify any file under `documentation/`. It updates two
checked-in reference docs under `src/references/` (already covered by their own source/dist
Touch-Path convention above, not `documentation/`'s governance) and adds a script + co-located
test under `scripts/` (this repo's own established test-placement convention — see Codebase
Conventions).

## Critical Files

| File | Why sensitive |
|---|---|
| `src/references/blackhole-state.md` § Sync | Shared, unconditional per-turn protocol read by every deployed orchestrator; a wording error in the new adjacent section could be misread as applying beyond Scope-1, or as a hard gate rather than an advisory signal |
| `src/references/doc-governance.md` § Doc-Tree Health Signal | The R-001 audit trail for this exact axis; an imprecise edit here would re-raise the same ambiguity issue #499 exists to close |

## Codebase Conventions

| Concern | Convention | Source |
|---|---|---|
| Reuse the existing aggregation function, don't re-derive | Import `evaluateDocTreeHealth` from `./checks/doc-health.check.ts` rather than re-walking the tree | `scripts/checks/doc-health.check.ts` (already exported) |
| Atomic state-file write | `.tmp` write + `fs.renameSync` — same lightweight idiom as `campaign-resume-signal.ts:writeResumeRequestAtomic`, deliberately **not** the heavier `state-write-guard.ts` (snapshot-to-archive, shrink-guard) used for `queue.json`/`findings-ledger.json`: this file is fully recomputed from source on every write, never read as authoritative campaign state, and trivially regenerable — the heavier guard exists to protect state with no independent source of truth, which does not describe this file (`V-YAGNI-01`) | `scripts/campaign-resume-signal.ts:217-222`; `blackhole-state.md` § Write protocol (scope: queue/ledger only) |
| Existence-gated step (no error on absence) | `fs.existsSync(...)` branch returning an `ok: true`/no-op result when the target file is absent, rather than throwing | `scripts/checks/doc-health.check.ts`'s `evaluateIndexDangling`/`evaluateOrphanFiles` (`if (!fs.existsSync(indexAbs)) return { ok: true }`) |
| Script test co-location | Standalone CLI scripts under `scripts/` (not a `*.check.ts` verify module) pair with a sibling `<name>.test.ts` in the same directory, not a top-level `tests/` folder | `scripts/campaign-resume-signal.ts` + `.test.ts`, `scripts/recovery-drift.ts` + `.test.ts` — repo-specific convention, takes precedence over the generic `mercure-file-organization.md` "tests go in tests/" rule per `V-INT-01` |
| CLI entrypoint shape | `export` the pure functions for testing; guard `main()` with `if (import.meta.main)` | `scripts/verify.ts`, `scripts/campaign-status.ts` |
| `.blackhole/` root-level state file documentation | Every file under `.blackhole/` gets a row in `blackhole-state.md` § Paths | `blackhole-state.md:33-40` |

## Task Breakdown

1. **`scripts/doc-health-signal.ts`** — new file. Export:
   - `computeDocHealthSignal(docsDir: string, now?: Date): { version: 1; refreshed_at: string; doc_debt: 'yes' | 'no'; detail: string | null }` — calls `evaluateDocTreeHealth(docsDir)` and maps its `detail` field (present ⇒ `doc_debt: 'yes'`, absent ⇒ `'no'`).
   - `writeDocHealthSignalAtomic(campaignDir: string, signal: ReturnType<typeof computeDocHealthSignal>): void` — `mkdirSync(campaignDir, { recursive: true })`, write `doc-health.json.tmp`, `renameSync` to `doc-health.json`.
   - A `main()` guarded by `if (import.meta.main)` that resolves `docsDir = path.join(root, 'documentation')` and `campaignDir = path.join(root, '.blackhole')` (both from `./checks/check-utils.ts`'s `root`), computes the signal, writes it, and logs `doc_debt=<yes|no>` (plus `detail` when present) to stdout.
   — **AC**: `bun run scripts/doc-health-signal.ts` exits 0 and creates
   `.blackhole/doc-health.json` containing valid JSON with `version`, `refreshed_at`, `doc_debt`,
   `detail` keys; running it twice in a row leaves no `.tmp` file behind
   (`ls .blackhole/*.tmp` empty after both runs).

2. **`scripts/doc-health-signal.test.ts`** — new file, following the fixture pattern in
   `scripts/verify.doc-health.test.ts` (`makeTempDir`, `write`, `FM` helpers) and the plain
   `describe`/`test` shape of `scripts/campaign-resume-signal.test.ts`. Cover:
   - `computeDocHealthSignal` on a clean fixture tree (no oversized docs, no INDEX, few files,
     no deprecated docs) → `doc_debt: 'no'`, `detail: null`.
   - `computeDocHealthSignal` on a fixture with one doc past the line ceiling (reuse
     `DOC_HEALTH_THRESHOLDS.singleDocLineCeiling` from `./lib/build/facts.ts`, read-only import —
     no edit to that file) → `doc_debt: 'yes'`, `detail` containing the oversized file's relative
     path.
   - `writeDocHealthSignalAtomic` writes a file whose parsed JSON round-trips the input signal
     exactly, and a second call with a different `doc_debt` value overwrites the first (no stale
     merge).
   — **AC**: `with-test-lock bun test scripts/doc-health-signal.test.ts` exits 0, all
   assertions pass (fresh evidence — quote the runner's pass/fail summary before claiming this
   task done).

3. **`src/references/blackhole-state.md`** — insert a new `## Doc-Health Signal` section
   immediately after `## Sync` (currently lines 223-229) and before `## Worktree & Branch
   obligations` (currently line 230). Content:
   - States the Scope-1-only boundary and the existence gate: "when `scripts/checks/doc-health.check.ts` exists at repo root (blackhole self-hosting its own campaign), refresh `.blackhole/doc-health.json` via `bun run scripts/doc-health-signal.ts`; absent, this step is inert — no error, no attempted invocation (Scope-2 for consumer repos is issue #464, deferred)."
   - States the cadence: same as § Sync above — start of every orchestrator turn.
   - States the non-effect: `doc_debt: "yes"` is visibility only; no ledger append, no phase
     gate, `V-DOCHEALTH-03` stays advisory.
   - Cross-references `doc-governance.md` § Doc-Tree Health Signal for the full rationale
     (why not a literal `SessionStart` hook) rather than restating it (`V-DOC-05`).
   Also add one row to the existing § Paths table (line 33-40): `| doc-health.json | Doc-tree
   health signal, Scope-1 only (gitignored, see § Doc-Health Signal) | `.
   — **AC**: `grep -c "## Doc-Health Signal" src/references/blackhole-state.md` is `1`;
   `grep -c "doc-health-signal.ts" src/references/blackhole-state.md` is at least `1`; the §
   Paths table has a `doc-health.json` row; the new section appears after `## Sync` and before
   `## Worktree & Branch obligations` (`grep -n` line-order check).

4. **`src/references/doc-governance.md`** — append a new `### Always-On Channel (issue #499)`
   subsection to the existing `## Doc-Tree Health Signal` section (currently ends line 102,
   before `## INDEX.md Maintenance` at line 104). Content: state the determination (Reading 2,
   verified — nothing read the signal before this landed), the turn-start mechanism
   (`blackhole-state.md` § Doc-Health Signal), and the reasoning for not using a literal
   `SessionStart` hook (blackhole's continuous per-turn loop vs. mercure's per-session workflow
   skills), plus the Scope-1/Scope-2 boundary restated in one sentence with a forward pointer to
   issue #464. Do not restate the four thresholds or the advisory framing already present above
   this new subsection (`V-DOC-05`).
   — **AC**: `grep -c "### Always-On Channel" src/references/doc-governance.md` is `1`; the new
   subsection cites both `#499` and `blackhole-state.md`; it does not duplicate the existing
   "single-doc line ceiling / root-INDEX row ceiling / tree-size advisory / deprecation window"
   prose (no repeated occurrence of those four phrases inside the new subsection).

5. **Rebuild generated dist trees.** Run `bun run build`. This is a mechanical compile step —
   no hand-editing of any generated tree (`.claude/`, `.cursor/`, `skills/`, `codex-*`,
   `.agents/build/`, `plugins/`).
   — **AC**: `git status --porcelain` after the build shows changes only under the generated
   tree paths plus the two `src/references/*.md` files and the two new `scripts/*.ts` files —
   no unexpected file touched; `bun run scripts/verify.ts` (or `bun run verify`) still reports
   `52/52` (no new check module was added, so the count is unchanged from the `ac80755`
   baseline).

## Execution Strategy & Stop Conditions

- Resource-frugal gate before any test/build run: check `free -m` `MemAvailable` (≥2500MB) and
  `load1 / nproc` per `resource-frugal-testing.md`; run every test/build invocation through
  `with-test-lock`. If `MemAvailable` < 2500MB at any point, stop and wait — do not start the
  build or test run.
- If `evaluateDocTreeHealth` is not exported from `scripts/checks/doc-health.check.ts`, or its
  signature differs from `(docsDir: string) => CheckResult`, stop — do not re-implement the
  aggregation inline; re-verify the live file before proceeding (the function is confirmed
  present and exported as of `ac80755`, but plans can outlive the code they cite).
- If `bun run verify` reports any count other than `52/52` after Task 5's rebuild, stop and
  diagnose before proceeding — a changed count means either an unrelated check regressed or a
  check module was unintentionally added/removed by this diff, neither of which this plan
  authorizes.
- Do not add a `docs_governance`-style config flag for this feature. The existing
  `doc-health.check.ts` Scope-1 signal is already unconditional (not gated by
  `docs_governance.write_governance`); this plan's turn-start wiring inherits that same
  unconditional-but-existence-gated shape. Adding a new toggle here would be an unrequested
  knob for a feature nothing in the issue asks to be switchable (`V-YAGNI-01`).
- Do not modify `scripts/lib/build/facts.ts` — declared off-limits this wave (issue #558's
  slot). This plan does not need to: no new `EXPECTED_CHECK_COUNT` entry is required (Task 1
  adds no `scripts/checks/*.check.ts` module).
- Do not expand doc-health checking to Scope-2 (consumer-repo `documentation/` trees). That is
  issue #464's explicitly deferred concern; pulling it into this plan would violate the
  ADR-021 D6 scope split this plan otherwise relies on for its own reasoning.

## Sprint Contract

Definition of done for every task above is its own `— **AC**:` line. Task 5's AC additionally
serves as the whole-plan regression gate (`52/52` unchanged, no stray file touched).

## References

- **Issue**: #499 (this plan)
- **Ruling**: `documentation/reference/product-principles.md` R-001 (documentation-integration
  floor, revision 4 as of this plan) — this plan closes one of R-001's named axes
  ("doc-tree health governance") on its surfacing half; no conflict, no exception needed
- **ADR**: `documentation/decisions/ADR-021-durable-artifact-staging.md` § D6 (Scope-1/Scope-2
  split this plan stays inside)
- **Prior work**: PR #494 / issue #462 (delivered detection — `doc-health.check.ts`,
  `V-DOCHEALTH-01/02/03`); this plan delivers the distribution half PR #494's own prose
  acknowledged but did not close
- **Deferred, explicitly out of scope**: issue #464 (Scope-2 — consumer-repo `documentation/`
  tree health checking) — not implemented here
- **Related stale-number cluster** (not fixed here, only the local instance corrected in this
  plan's Objective): #498, #558, #564, #565
