---
issue: #460
plan_base_commit: 4446419
track: standard
task_type: refactor
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #460

## Objective

Close the nine remaining `xs`-effort mercure-parity gaps from `documentation/audits/mercure-parity-surface.md` § 5b in **one reviewable PR** (`Closes #460`). Each gap either lands with a named enforcement site or is explicitly declined in the PR description with a one-line reason (issue AC — no silent partial closure).

Dependencies #438 (enforcement-site column discipline) and #441 (V-code renumbering) are merged; new codes use post-#441 IDs verified absent from `src/references/blackhole-vcodes.md` before assignment: `V-CONFIG-02`, `V-ADA-08`, `V-KISS-02`, `V-YAGNI-02`.

## Touch-Paths

- `src/agents/implementer.md`
- `src/agents/investigator.md`
- `src/agents/planner.md`
- `src/agents/reviewer.md`
- `src/references/phase-implement.md`
- `src/references/blackhole-vcodes.md`
- `src/references/config-template.md`
- `src/references/doc-governance.md`
- `src/references/adr-template.md` (**new**)
- `scripts/checks/adr-status.check.ts`
- `scripts/checks/config-registration.check.ts` (**new**)
- `scripts/verify.adr-status.test.ts`
- `scripts/verify.config-registration.test.ts` (**new**)
- `fixtures/adr-status/` (**new** — numbering-collision fixtures)
- `fixtures/config-registration/` (**new**)
- `scripts/lib/build/facts.ts` — `VCODE_TABLE_ROW_COUNT` / `EXPECTED_CHECK_COUNT` bumps only

plus all generated dist trees per `scripts/lib/build/targets.ts`.

**Wave scheduling**: `blackhole-vcodes.md` and `facts.ts` are hot-file-locked — this issue must run alone in its wave (no concurrent worker touching either file).

## Documentation Impact

- `documentation/audits/mercure-parity-surface.md` § 5b row for #460 — close implicitly when PR merges (issue linkage; no audit edit required unless implementer discovers the row text is factually wrong).
- `documentation/audits/mercure-parity-matrix.md` — update PM-007, PM-008, PM-015 rows to `ported` when gaps 4 and 9 land; PM rows for gaps 1–3, 6–8 only if matrix already names them (search-before-write; skip if no matching row).
- `src/references/adr-template.md` is a new reference template consumed by Design Track staging — no `documentation/decisions/` edit in this PR.

## Critical Files

- `src/references/blackhole-vcodes.md` — SSOT for all V-code severities and enforcement-site citations; every new row must cite a real audit site per #438.
- `scripts/lib/build/facts.ts` — `VCODE_TABLE_ROW_COUNT` and `EXPECTED_CHECK_COUNT` ground truth; drift breaks `bun run verify`.
- `scripts/checks/adr-status.check.ts` — extends ADR enum/INDEX/body checks; regression affects all `documentation/decisions/ADR-*.md` files.

## Codebase Conventions

- **Build source → dist**: edit `src/**` only; run `bun run build` before commit; never hand-edit `.cursor/`, `.claude/`, `skills/`, etc.
- **V-code rows**: append to `src/references/blackhole-vcodes.md` pipe table; bump `VCODE_TABLE_ROW_COUNT` in `facts.ts`; enforcement site must resolve for `vcode-citation.check.ts` (file + section containing the code string).
- **Mechanical checks**: new `scripts/checks/*.check.ts` modules export `runChecks(): CheckResult[]`; companion `scripts/verify.<domain>.test.ts`; pure helpers exported for fixture tests; register via glob discovery (no manual `verify.ts` list edit unless the check file naming convention is violated).
- **Agent prose**: imperative checklist bullets; cross-reference by path, do not restate long procedures (`V-DRY-01`).
- **Config keys**: `config-template.md` field table is the registration SSOT; nested keys use dot-path notation matching existing rows.
- **ADR files**: `documentation/decisions/ADR-NNN-slug.md`; INDEX row required on new Accepted ADRs (`V-ADA-02`); status enum `accepted | superseded | deprecated` per `doc-governance.md`.

## Database/API Schema Changes

None — protocol prose, agent instructions, and repo-local verify checks only. No `queue.json` schema, worker JSON schema, or forge API changes.

## Threat Model

| STRIDE category | Threat | Severity | Mitigation status |
|---|---|---|---|
| Spoofing | Worker impersonates another issue's plan context | Low | Mitigated — plan read via absolute repo-root path; worktree isolation unchanged |
| Tampering | `phase-implement.md` setup hook runs attacker-controlled script if repo is compromised | Medium | Mitigated — existence-gated allowlist only (`scripts/setup.sh`, `package.json` `scripts.setup`, `scripts.postinstall`); no arbitrary path; stderr log + abort if exit non-zero |
| Repudiation | Plan-drift advisory omitted from PR body | Low | Accepted Risk — advisory WARN only; reviewer §1 can spot-check `Plan Drift Check:` line |
| Information Disclosure | Setup script output leaks secrets into campaign logs | Medium | Mitigated — document redaction rule in `phase-implement.md`; orchestrator passes only exit code + last 20 lines to notes |
| Denial of Service | Setup script hangs worktree creation | Medium | Mitigated — 120s timeout; if exceeded, abort worktree step and set `status: blocked`, `notes: setup-timeout` |
| Elevation of Privilege | New check scripts execute with orchestrator privileges beyond repo | Low | Mitigated — checks are read-only filesystem scans; no `eval` or shell-out beyond `git`/`gh` patterns already in verify suite |

## Dependency Blast-Radius

| Consumer | Classification | Note |
|---|---|---|
| `scripts/checks/ground-truth.check.ts` | TRANSPARENT | Reads `VCODE_TABLE_ROW_COUNT` — bump keeps it green |
| `scripts/checks/vcode-citation.check.ts` | BREAKING if enforcement site wrong | New rows must cite resolvable `reviewer.md` § or `scripts/checks/*.check.ts` |
| `scripts/checks/companion-docs.check.ts` | TRANSPARENT | `V-ADA-08` not in `COMPANION_FILE_REQUIRED_VCODES` unless extended deliberately |
| `src/agents/orchestrator.md` (via build) | TRANSPARENT | `phase-implement.md` checklist additive only |
| All platform dist trees via `bun run build` | TRANSPARENT | Regenerated from `src/**` |

## Execution Strategy & Stop Conditions

- Implement gaps **in table order** (1→9) on one branch; one commit per gap minimum for bisect-friendly history.
- If `bun run verify` fails after gap 4, stop and fix before gaps 5–9 — do not stack unchecked V-code rows.
- If `vcode-citation.check.ts` reports `V-CITE-02` for any new row, halt and fix the enforcement-site cell before adding the next V-code.
- If `adr-status.check.ts` numbering extension flags the live `documentation/decisions/` tree, fix ADR/INDEX drift in the same PR — do not weaken the check.
- If gap 8's setup hook times out in the blackhole self-host worktree (no setup script present), confirm the step is a no-op and proceed — absence is not a failure.
- If any gap is declined, stop that gap's tasks, document the decline in the PR § "Gap disposition" table, and continue — all nine rows must appear in the table as `landed` or `declined: <reason>`.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` before any edit. — **AC**: baseline green; pass/fail counts quoted in completion evidence.

- [ ] **Gap 1 — Plan-staleness advisory (`plan_base_commit` consumer)**: In `implementer.md`, add a **Plan Drift Check** subsection (before Scout Check): read `plan_base_commit` from plan frontmatter; `git -C <main-clone> diff --name-only <plan_base_commit>..HEAD --` each declared Touch-Path glob (use `git diff` pathspec rules — directory paths with trailing `/` for directories); if any Touch-Path file changed on `main` since the plan was stamped, emit a `Plan Drift Check:` PR-body line listing paths and recommend planner re-run — **advisory WARN only**, never `status: blocked`. Add one sentence to `worker-schemas.md` implementer notes cross-ref if a field is needed (prefer PR-body artifact only to avoid schema drift). — **AC**: `implementer.md` contains literal `Plan Drift Check` and `plan_base_commit`; fixture or manual evidence shows advisory emitted when a touched file differs; implementer does not block on drift alone.

- [ ] **Gap 2 — Anchoring-bias self-check**: In `investigator.md` `investigate` sub-mode, after the ranked-hypothesis bullet list, add: before testing hypothesis #1, answer whether it leads on **evidence strength** or **accessibility/convenience**; if accessibility, demote and re-rank. — **AC**: `investigator.md` contains `anchoring` or `accessibility` self-check language; `grep -r "anchoring\\|accessibility.*convenience" src/agents/investigator.md` returns ≥1 match.

- [ ] **Gap 3 — Hypothesis floor 3**: Change `investigator.md` minimum from `2–3` to **`3` ranked hypotheses** (hard floor); exhaustion/escalation bullets unchanged. — **AC**: `src/agents/investigator.md` contains `minimum of 3` (or equivalent hard floor); zero occurrences of `2–3 ranked` under `src/agents/investigator.md`.

- [ ] **Gap 4 — `V-CONFIG-02` registration**: Add `V-CONFIG-02` row to `blackhole-vcodes.md` (WARN): new `.blackhole/config.json` keys must appear in `config-template.md` field table. Add `scripts/checks/config-registration.check.ts` + tests: parse `config-template.md` table first-column keys and `config.json` keys (nested flattened with dots); flag keys present in committed `.blackhole/config.json` but absent from template. Add `reviewer.md` §5 bullet citing `V-CONFIG-02` (spot-check on diff). Bump `VCODE_TABLE_ROW_COUNT`. — **AC**: `V-CONFIG-02` in vcodes table with enforcement site resolving in vcode-citation check; `bun test scripts/verify.config-registration.test.ts` green; fixture proves unregistered key fails.

- [ ] **Gap 5 — `V-ADA-08` superseded ADR INDEX lifecycle**: Add `V-ADA-08` (WARN) to `blackhole-vcodes.md`: when an ADR frontmatter `status: superseded`, INDEX `status` column must be `superseded` and frontmatter or body must name the superseding ADR (`supersedes:` or `Superseded by` prose). Extend `adr-status.check.ts` with exported pure helper + `V-ADR-04` check result id (internal check id; V-code row cites `adr-status.check.ts`). Add `reviewer.md` §10 bullet for `V-ADA-08`. Bump `VCODE_TABLE_ROW_COUNT`. — **AC**: live `documentation/decisions/` tree passes extended check; `V-ADA-08` row present; test fixture covers superseded-without-citation failure.

- [ ] **Gap 6 — ADR numbering collision / sequence-gap detection**: Extend `adr-status.check.ts`: extract `NNN` from `ADR-NNN-*.md` filenames; assert contiguous sequence from 1..max with no duplicates; warn on gaps >0 only when gap exceeds 0 (gaps allowed but reported as WARN detail). Add fixtures under `fixtures/adr-status/`. — **AC**: `findAdrNumberingCollisions` (or equivalent) exported and tested; duplicate `ADR-009` fixture fails; live tree passes.

- [ ] **Gap 7 — ADR authoring template**: Create `src/references/adr-template.md` with required sections: `## Status`, `## Context`, `## Decision`, `## Alternatives Considered`, `## Consequences`. In `planner.md` Design Track §4.8 `ready`/`resume_context` branches, require staged ADR bodies follow this skeleton (pointer + "missing section = plan blocked"). — **AC**: file exists with all five `##` headings; `planner.md` cites `adr-template.md`; `bun run build` regenerates dist copies.

- [ ] **Gap 8 — Target-repo setup at worktree creation**: In `phase-implement.md` checklist after dependency install, add existence-gated steps (in order, stop on first present): `./scripts/setup.sh`, else `bun run setup` if `package.json` scripts.setup exists, else `bun run postinstall` if scripts.postinstall exists. Each: max 120s, non-zero exit → `status: blocked`, `notes: setup-failed`. Document allowlist and log truncation in the same section. — **AC**: `phase-implement.md` contains `scripts/setup.sh` and `120`; blackhole repo (no setup script) path is documented no-op.

- [ ] **Gap 9 — `V-KISS-02` / `V-YAGNI-02`**: Add two WARN rows to `blackhole-vcodes.md`: `V-KISS-02` deep nesting (>4 levels in changed functions, mercure parity), `V-YAGNI-02` premature optimization (caching/memoization/indexing without measured hot-path evidence). Add matching bullets to `reviewer.md` §3 Anti-Slop Audit with concrete heuristics. Bump `VCODE_TABLE_ROW_COUNT`. — **AC**: both codes in table with `reviewer.md §3` enforcement; `grep -c 'V-KISS-02\\|V-YAGNI-02' src/references/blackhole-vcodes.md` returns 2.

- [ ] **Build, verify, gap disposition table**: Run `bun run build && bun run verify`; set `EXPECTED_CHECK_COUNT` from live verify output. PR body includes § **Gap disposition** with nine rows (`landed` / `declined: reason`). — **AC**: verify green; `VCODE_TABLE_ROW_COUNT` matches live row count; all nine gaps accounted for in PR body; `Closes #460` present.

## Sprint Contract

| Task | Acceptance criterion |
|---|---|
| TDD Baseline | `bun run verify` green before edits; counts in evidence |
| Gap 1 | Plan Drift Check advisory in `implementer.md`; uses `plan_base_commit` |
| Gap 2 | Anchoring/accessibility self-check in `investigator.md` |
| Gap 3 | Hard floor of 3 hypotheses; no `2–3` wording |
| Gap 4 | `V-CONFIG-02` + `config-registration.check.ts` + tests |
| Gap 5 | `V-ADA-08` + adr-status extension + reviewer §10 |
| Gap 6 | ADR numbering duplicate/gap detection + fixtures |
| Gap 7 | `adr-template.md` + planner Design Track pointer |
| Gap 8 | `phase-implement.md` setup allowlist + timeout |
| Gap 9 | `V-KISS-02` + `V-YAGNI-02` in vcodes + reviewer §3 |
| Build & disposition | verify green; EXPECTED_CHECK_COUNT live; nine-row disposition table |

All tasks: full suite and lint clean per project defaults (`bun run verify`).

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
