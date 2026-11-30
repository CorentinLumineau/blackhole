---
plan_base_commit: 100b812455d171c7b27bd9a8b09cb9525306b13a
track: standard
task_type: feature
threat_screen_passed: false
---

# Plan — issue #715: `scripts/carry-staged-artifacts.ts`

## Objective

Script the mechanical two-thirds of `implementer.md` § Carry Staged Artifacts (manifest read,
shape guard, `target_kind` dispatch, frontmatter rewrite, `append_row` dedup for both
discriminator shapes) into `scripts/carry-staged-artifacts.ts` (CLI) +
`scripts/lib/carry-staged-artifacts.ts` (logic), following the `promote-review-artifact.ts` /
`companion-file-sync.ts` precedent (ADR-003). `implementer.md`'s prose shrinks to the
search-before-write judgment (irreducibly a live-repo/agent decision) plus one invocation line.
No new V-code, no new check file — this mechanizes an existing, already-enforced prose
procedure; `reviewer.md` §25 (`V-AUTO-02`) semantics are unchanged because the manifest schema
and carry contract do not change, only who executes the copy/rewrite/dedup steps.

## Touch-Paths

- `scripts/carry-staged-artifacts.ts` (new — CLI entrypoint, `--manifest <path> --repo-root <path>`)
- `scripts/lib/carry-staged-artifacts.ts` (new — pure logic: shape guard, dispatch, rewrite, dedup)
- `scripts/carry-staged-artifacts.test.ts` (new — CLI arg-parsing/exit-code tests)
- `scripts/lib/carry-staged-artifacts.test.ts` (new — unit tests on the pure functions)
- `src/agents/implementer.md` (§ Carry Staged Artifacts — shrink to judgment + invocation)
- `src/references/blackhole-state.md` (§ Consumers — record the script as the carry-step's
  implementation, same one-line addition pattern already used for the #557 gap note)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (implementer.md's source
  edit propagates through the normal build)

No other file changes. `scripts/checks/staging-schema.check.ts` and its manifest-schema
contract are read-only inputs (fixtures reused, not modified) — see § Codebase Conventions.

## Documentation Impact

`docs_governance.enabled: true`. No `documentation/` file is created or restructured by this
change — `implementer.md` and `blackhole-state.md` are `src/` agent/reference prose (build
sources), not `documentation/` tree content. Governance obligation discharged by keeping
`blackhole-state.md` § Consumers accurate (an existing obligation this PR fulfills, not a new
one) — `None — src/ prose only, no documentation/ artifact created`.

## Critical Files

- `src/references/blackhole-state.md` — normative SSOT for the manifest schema; a wrong edit
  here desyncs `staging-schema.check.ts`'s two normative-surface comparison (`V-STAGE-01`).
- `src/agents/implementer.md` — governs every future implementer spawn's carry behavior; an
  incomplete prose shrink leaves a stale/duplicated procedure alongside the new invocation line.

## Codebase Conventions

| Concern | Convention | Citation |
|---|---|---|
| CLI shape | Thin `scripts/<name>.ts` entrypoint (`parseArgs` → `usage()` on missing required flag, exit 2) delegating to `scripts/lib/<name>.ts` for all logic; `--out-dir` writes files, absence prints JSON to stdout | `scripts/promote-review-artifact.ts` |
| Manifest/JSON reads | `readJsonFile` from `scripts/lib/fs.ts` — never hand-rolled `JSON.parse(fs.readFileSync(...))` | `scripts/promote-review-artifact.ts`, `scripts/lib/companion-file-sync.ts` |
| Diff-trigger / repair-list pure functions | Exported, individually unit-tested pure functions in `scripts/lib/<name>.ts`, no side effects until the CLI applies them | `scripts/lib/companion-file-sync.ts` |
| Manifest schema fixtures | Reuse `staging-schema.check.ts`'s `FIELD_TABLE`-shaped fixture and the `blackhole-state.md` § Staging worked example (6-entry manifest: `design` new_file+append_row×2, `analyze` new_file+append_row, `plan` new_file+append_row, `review` new_file) rather than inventing new fixture manifests | `scripts/verify.staging-schema.test.ts` |
| `append_row` dedup discriminator | Two shapes only, both already named in `blackhole-state.md` § Consumers: pipe-table `path` column (`documentation/decisions/INDEX.md`, `documentation/INDEX.md`) vs. bullet-list `(ADR-{NNN})` / `(analyze: issue #N)` trailing-suffix match (`ARCHITECTURE.md` `## Active Constraints`) — do not invent a third shape | `implementer.md` § Carry Staged Artifacts (current prose, pre-shrink) |
| Frontmatter rewrite | The exact 9-row `investigator new_file` mapping table (`sub_mode`→`type`, computed `status`/`last_updated`/`review_trigger`, `declared_at` date-part→`created`, passthrough `issue`/`confidence`/`computed_at_revision`, omitted `related`/`supersedes` unless search-before-write finds a supersession target) — port verbatim, do not re-derive | `implementer.md` § Carry Staged Artifacts (current prose, pre-shrink) |
| Zero-byte/unparseable manifest handling | Distinct from "no manifest" (no-op): log a bug finding and skip, per the `jq empty` pitfall already documented | `implementer.md` § Carry Staged Artifacts (Defensive shape guard), `blackhole-state.md` § Write protocol |

## Execution Strategy & Stop Conditions

- **Task 1 (lib, TDD)**: write `scripts/lib/carry-staged-artifacts.test.ts` first against the
  not-yet-existing `scripts/lib/carry-staged-artifacts.ts` exports (shape-guard classification,
  frontmatter rewrite mapping, both dedup discriminators, `new_file` copy decision per
  `produced_by`/`route`). If any exported function's test asserts against behavior not in the
  9-row table or the two named dedup shapes above, that is scope creep — stop and re-derive from
  the current `implementer.md` prose rather than inventing new behavior.
- **Task 2 (CLI)**: `scripts/carry-staged-artifacts.ts --manifest <path> --repo-root <path>`
  prints carried paths as JSON (array, matching the `promote-review-artifact.ts` stdout/`--out-dir`
  duality only if genuinely needed — default to stdout-only unless a caller need is identified;
  do not add an unused `--out-dir` flag, `V-YAGNI-01`). If the manifest is absent, print `[]` and
  exit 0 (no-op, matches current prose). If the manifest is zero-byte/unparseable, exit 1 with a
  stderr message naming the manifest path (the caller — the implementer prose step — is
  responsible for turning that into a `new_findings[]` bug row; the script itself never writes
  to the ledger).
- **Task 3 (implementer.md shrink)**: after Tasks 1-2 pass, replace the § Carry Staged Artifacts
  body with the search-before-write judgment (kept in prose — it is a live-repo decision the
  script cannot make: "does an existing doc at the target directory already cover this
  concern") plus one invocation line
  (`bun run scripts/carry-staged-artifacts.ts --manifest <path> --repo-root <worktree-abs>`).
  **Stop condition**: measure `src/agents/implementer.md`'s post-edit whole-file LOC and the
  edited section's LOC against `CONTENT_GATE_BUDGETS['src/agents/implementer.md']`
  (`maxSectionLoc: 371`, `maxFileLoc: 755` — current baseline 645/755, 110 lines of headroom;
  the section itself currently measures ~82 LOC and only shrinks under this task) — if either
  ceiling is exceeded, halt and extract rather than raise the budget (`V-CONTENTGATE-01`, budget
  raises are forbidden campaign-wide).
- **Task 4 (blackhole-state.md § Consumers)**: append one bullet recording the script as the
  carry-step's implementation (mirrors the existing #557-gap-note bullet shape). `blackhole-state.md`
  is not in `CONTENT_GATE_BUDGETS` — no ceiling check needed, but keep the addition to one bullet
  (no restatement of the manifest schema already documented above it).
- **Stop condition (cross-cutting)**: if a test requires touching `scripts/checks/staging-schema.check.ts`
  itself (not just reading its fixture shape), stop — that file's `V-STAGE-01`/`V-STAGE-02`
  contract is out of this issue's scope; file a follow-up instead of editing it.
- **Out of scope, explicitly**: the orchestrator note about a missing `route: review` staged-manifest
  entry (tracked separately at #737/#738) is a producer-side gap (nothing stages that entry
  today) — this issue's script must still correctly *carry* a `route: review` entry per the
  existing `new_file` rule if one is present, but does not need to fabricate or backfill missing
  entries. Do not expand scope to fix #737/#738 here.

## Task Breakdown

1. **Write failing unit tests for `scripts/lib/carry-staged-artifacts.ts`** covering: manifest
   shape guard (absent → no-op list; zero-byte/unparseable → thrown/typed error; malformed entry
   → skipped with a reason, remaining entries processed); `new_file` copy decision for each
   `produced_by`/`route` combination (`planner`+`plan`→verbatim copy, `planner`+`design`→verbatim
   copy, `investigator`+`analyze`/`investigate`→frontmatter rewrite applied); the 9-row
   frontmatter rewrite mapping on a synthetic investigator entry; both `append_row` dedup
   discriminators (pipe-table `path`-column match, `ARCHITECTURE.md` suffix match) returning
   "already present, skip" vs. "absent, append".
   — **AC**: `bun test scripts/lib/carry-staged-artifacts.test.ts` fails with the expected
   `Cannot find module`/assertion-failure output before implementation exists (red step observed
   and quoted).
2. **Implement `scripts/lib/carry-staged-artifacts.ts`** to make Task 1's tests pass, porting
   the shape-guard, dispatch, rewrite-mapping, and dual-discriminator logic verbatim from the
   current `implementer.md` § Carry Staged Artifacts prose (no new behavior invented).
   — **AC**: `bun test scripts/lib/carry-staged-artifacts.test.ts` — all tests pass (green,
   quoted output).
3. **Implement `scripts/carry-staged-artifacts.ts`** (CLI: `--manifest`/`--repo-root` parsing,
   `usage()`/exit-2 on missing required flag, JSON-array stdout of carried paths, exit-1 on
   zero-byte/unparseable manifest) plus `scripts/carry-staged-artifacts.test.ts` covering the
   argv-parsing and exit-code paths (a temp-dir fixture manifest + repo-root, per
   `withTempDir` in `scripts/lib/test-fixtures.ts`).
   — **AC**: `bun test scripts/carry-staged-artifacts.test.ts` — all tests pass (green, quoted
   output).
4. **Shrink `src/agents/implementer.md` § Carry Staged Artifacts** to the search-before-write
   judgment + one invocation line; measure and record the section's and file's new LOC.
   — **AC**: `grep -c '^' src/agents/implementer.md` ≤ 755 (`maxFileLoc`) and the extracted
   `## Carry Staged Artifacts` section body ≤ 371 LOC (`maxSectionLoc`); both numbers quoted
   in the PR description.
5. **Update `src/references/blackhole-state.md` § Consumers** with one bullet naming the script
   as the carry-step's implementation.
   — **AC**: `grep -n "carry-staged-artifacts.ts" src/references/blackhole-state.md` returns at
   least one match under `### Consumers of this section's manifest schema`.
6. **Rebuild and verify content gates** (`V-BUILD-01`): `bun run build` regenerates the dist
   trees for the touched `src/` files; commit source + regenerated output together.
   — **AC**: `bun run scripts/checks/content-gates.check.ts` (or the equivalent
   `bun test scripts/verify.content-gates.test.ts` scoped run) reports no violation for
   `src/agents/implementer.md`; `git status --porcelain` after `bun run build` shows the
   regenerated dist files staged alongside the source edit, none left unstaged.
7. **Full local verification** (deferred to implementer — this campaign's memory-frugal-testing
   rule forbids the planner from running tests): `bun test scripts/lib/carry-staged-artifacts.test.ts
   scripts/carry-staged-artifacts.test.ts` plus the existing `bun test
   scripts/verify.staging-schema.test.ts` (unmodified — confirms reused fixtures still pass
   against the untouched check).
   — **AC**: all three suites green in the same run's quoted output; `bun run verify` clean.

## Sprint Contract

- Task 1 — **AC**: red step observed before implementation (see Task 1 above).
- Task 2 — **AC**: `bun test scripts/lib/carry-staged-artifacts.test.ts` all green.
- Task 3 — **AC**: `bun test scripts/carry-staged-artifacts.test.ts` all green.
- Task 4 — **AC**: implementer.md file/section LOC within `CONTENT_GATE_BUDGETS` (755/371).
- Task 5 — **AC**: `blackhole-state.md` § Consumers cites the new script.
- Task 6 — **AC**: content-gates check clean; `git status --porcelain` shows source + dist
  regenerated together, nothing unstaged.
- Task 7 — **AC**: full targeted suite green, `bun run verify` clean.
- No task lacks a narrower AC than "all tests and linters pass" above.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — § Touch-Paths lists all 6 issue-declared paths plus the generated-dist-tree phrase |
| `schema_baseline` | PASS — no schema/config/V-code change; § Objective states no new V-code explicitly |
| `ac_mapping` | PASS — every Task Breakdown item (1-7) carries a `— **AC**:` line with an exact verification command |
| `critical_files_exist` | PASS — Globbed both: `src/references/blackhole-state.md` and `src/agents/implementer.md` both resolve on disk |
| `mitigation_concrete` | PASS — Execution Strategy stop conditions pair each risk to a concrete abort action (LOC-ceiling check → halt+extract; scope-creep on staging-schema.check.ts → stop+file follow-up; out-of-scope #737/#738 → do not expand) |
| `ac_sweep_conflict` (advisory) | n/a — no sweep-to-zero AC in this plan |
| `ac_sweep_scope` (advisory) | n/a — no sweep-to-zero AC in this plan |
| `touch_paths_ssot_gap` (advisory) | none found — Task Breakdown text names exactly the 6 declared Touch-Paths, no companion path referenced outside the list |

## References

- Retrospective item: `documentation/plans/plan-retrospective-v0.21.0-remediation.md` § R-10
  (evidence, AC, touch paths — the section this plan was derived from).
- Precedent scripts: `scripts/promote-review-artifact.ts` + `scripts/lib/promote-review-artifact.ts`,
  `scripts/lib/companion-file-sync.ts` (CLI/lib split convention, ADR-003).
- Manifest schema SSOT: `src/references/blackhole-state.md` § Staging (ADR-021 D1).
- Carry-step prose being mechanized: `src/agents/implementer.md` § Carry Staged Artifacts (D2).
- Unaffected downstream audit: `src/agents/reviewer.md` §25 (Staged Artifact Carry Audit,
  `V-AUTO-02`) — manifest contract unchanged, semantics preserved.
- Deferred, out of scope: #737, #738 (missing `route: review` staging-producer gap).
