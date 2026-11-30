---
issue: #453
plan_base_commit: 4446419493e5e7a11edf5f111d1d19d18220383e
track: quick
task_type: null
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #453

## Objective

Close the mercure PM-091 gap: give `implementer.md` an implement-time **Companion-file Sync** path (mercure Phase 5.5 analog) so `V-ADA-01` (`ARCHITECTURE.md` absent) and root `V-ADA-05` (`AGENTS.md` absent or not a valid `CLAUDE.md` symlink) are **repaired in the same PR** that triggers them — not left as recurring ledger WARNs from the read-only reviewer.

In scope for this issue (issue AC): root `ARCHITECTURE.md` creation from template, root `AGENTS.md` → `CLAUDE.md` symlink repair, diff-scoped triggers (`V-SCOPE-02`), ledger `fixed-in-pr` recording, templates read from `templates/companion-files/` (never inlined in the agent prompt).

Out of scope (defer — not in AC): `DESIGN.md` / `V-ADA-03`, package-level `V-ADA-06/07`, `V-ADA-02` INDEX append (already covered by Carry Staged Artifacts), monorepo per-package `ARCHITECTURE.md` / `AGENTS.md` auto-walk.

## Touch-Paths

- `src/agents/implementer.md`
- `src/references/companion-file-sync.md` (new)
- `src/references/phase-implement.md`
- `src/references/findings-ledger.md`
- `src/references/worker-schemas.md`
- `scripts/lib/companion-file-sync.ts` (new)
- `scripts/companion-file-sync.test.ts` (new)
- `fixtures/companion-file-sync/**` (new — minimal temp-repo fixtures for tests)
- `ARCHITECTURE.md`, `AGENTS.md`, `CLAUDE.md` (repo root — repair targets in consumer worktrees; skip-if-exists / symlink-only, never overwrite live content)
- `templates/companion-files/**` (read-only SSOT for template paths cited in the reference doc; no template body edits unless a test fixture requires a one-line README cross-ref)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `templates/companion-files/README.md` — add one row/note that implement-time sync (`src/references/companion-file-sync.md`) performs the same template substitution as Phase 0 scaffold but only on diff-scoped triggers; Phase 0 remains bootstrap-only.
- `src/SKILL.md` Phase 0 step 2 — one cross-reference sentence: initial creation at bootstrap; implement-time repair is `implementer.md` § Companion-file Sync (no duplicate scaffold logic in SKILL).
- None for `documentation/decisions/` — no ADR in this PR.

## Task Steps

1. **TDD baseline** — Run `bun test` (full suite) and quote pass/fail counts before edits.

2. **Author `scripts/lib/companion-file-sync.ts`** — Pure, side-effect-free helpers plus a small CLI entry (`bun run scripts/lib/companion-file-sync.ts --repo-root <path> --diff-file <paths.txt>`) that the implementer invokes. Reuse `SKILL.md` / `templates/companion-files/README.md` substitution rules (`{project-name}` from `.blackhole/config.json` `repo` field, `basename(pwd)` fallback). Implement:
   - `needsArchitectureRepair(repoRoot, diffPaths)` — true when root `ARCHITECTURE.md` is absent and at least one staged path matches the code-surface prefix list in `companion-file-sync.md` § Triggers (not exclusively `documentation/**` + markdown).
   - `needsAgentsSymlinkRepair(repoRoot)` — true when root `AGENTS.md` is absent, is a regular file, or is a symlink whose resolved target is not `CLAUDE.md`.
   - `createArchitectureFromTemplate(repoRoot, projectName)` — copy `templates/companion-files/ARCHITECTURE.md.template` → `ARCHITECTURE.md` with substitution; **never overwrite** an existing file.
   - `repairAgentsSymlink(repoRoot, projectName)` — ensure `CLAUDE.md` exists (from `AGENTS.md.template` if absent, same skip-if-exists), then replace `AGENTS.md` with symlink `AGENTS.md` → `CLAUDE.md` (remove broken symlink or regular file first). On platforms where symlinks are unsupported in tests, document `copy` fallback is **not** allowed — tests use temp dirs on Linux only.

3. **Author `src/references/companion-file-sync.md`** — Mercure-parity reference (procedure + trigger tables + ledger contract). Cite `templates/companion-files/{name}.template` paths; do **not** paste template bodies. Include explicit trigger paths for `V-ADA-01` and root `V-ADA-05` matching step 2 helpers.

4. **Extend `src/agents/implementer.md`** — New subsection **Companion-file Sync (Phase 5.5, V-ADA auto-repair)** after Carry Staged Artifacts, gated by `docs_governance.enabled === true` and `docs_governance.companion_files !== false` (same gate shape as §10 reviewer). Unconditional within that gate for every execution mode except when the diff trigger predicates are false. Procedure:
   - After incremental implementation, before `git add`: run the companion-file-sync CLI against the worktree root with the list of paths about to be staged.
   - Apply only repairs the CLI reports as needed; commit repair files in the **same PR** as the triggering change.
   - Never create `ARCHITECTURE.md` or repair `AGENTS.md` when triggers are false (no drive-by).
   - PR body: one `Companion-file repair:` line per repair (`vcode`, `file`, `action`).
   - Return JSON `companion_repairs[]` (see worker schema) — one row per repair performed.

5. **Ledger resolution contract** — Update `src/references/findings-ledger.md` § Status transitions with a `companion_repairs[]` consumer note: orchestrator, on `status: complete`, matches each row's `(vcode, file)` against open/deferred ledger rows using the existing **V-ADA-01/V-ADA-05 dedup** rule (ignore `issue_ref`), sets `status: fixed-in-pr`, `pr_ref`, `summary` append `companion-repair: <action>`. Update `src/references/phase-implement.md` checklist with one orchestrator bullet after worker return. Extend `src/references/worker-schemas.md` implementer contract with optional `companion_repairs[]`: `{ vcode, file, action }[]`.

6. **Fix `phase-implement.md` stop-condition prose** — Replace the sentence claiming Phase 0 scaffold covers initial creation and implement only updates existing companions. New text: Phase 0 scaffold creates missing root companions at bootstrap; **implement-time sync** (`companion-file-sync.md`) creates/repairs when bootstrap did not run (consumer repos) or when files are still absent/broken, subject to diff-scoped triggers.

7. **Tests** — `scripts/companion-file-sync.test.ts` using `fixtures/companion-file-sync/`:
   - Absent `ARCHITECTURE.md` + diff touches `src/foo.ts` → creates file from template with `{project-name}` substituted.
   - Absent `ARCHITECTURE.md` + diff only `documentation/foo.md` → no create.
   - Existing `ARCHITECTURE.md` → no overwrite.
   - Broken/missing `AGENTS.md` symlink + agent-surface diff → `CLAUDE.md` + symlink.
   - `companion_repairs` shape validated by extending `scripts/validate-worker-json.test.ts` fixture if a shared schema exists.

8. **Build + verify** — `bun run build` then `bun run verify`; quote results in completion evidence. Sweep: `grep -r "companion-file-sync" src/ scripts/` returns only declared touch-path files (no exemptions).
