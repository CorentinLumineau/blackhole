---
type: plan
summary: "Ship additional standalone skills from src/skills/<name>/ into every build target"
status: archived
outcome: implemented
review_trigger: "on issue-close #2301"
created: 2026-12-12
last_updated: 2026-12-12
related: []
---

# Plan - Issue #2301

## Objective
Add a build seam so any `src/skills/<name>/` directory ships as a standalone skill into every tree that already ships `shadcn` (root `skills/`, `.cursor/skills/`, `.claude/skills/`, `plugins/blackhole-claude/skills/`, `.agents/build/skills/`, `plugins/blackhole/skills/`, `codex-skills/`, `plugins/blackhole-agent-plugins/skills/`), generalizing `copyShadcnSkill` without touching shadcn output. Repo has no `src/skills/` today, so the committed mirrors must not change at all (the generated shadcn dirs diff is empty by construction). Out of scope: other repos, home-directory skill folders, Grok Bot skills, plugin release. Pareto: Gain 6, Effort 5, Priority 6 x (11-5) = 36 (>= 30).

Ruling check: `documentation/reference/product-principles.md` read (`rulings_revision: 9`); no active ruling (R-001..R-007) governs build output or skills. `ruling_conflicts: []`.

## Touch-Paths
- `scripts/lib/build/paths.ts` (add `STANDALONE_SKILLS_DIR`, `listStandaloneSkillNames`, extend `CLAUDE_NATIVE_GENERATED_DIRS`)
- `scripts/lib/build/trees.ts` (add `copyStandaloneSkills`, `copyBundledSkills`; swap two `copyShadcnSkill` call sites; thread optional `skillsSrc`)
- `scripts/lib/build/targets.ts` (swap the agent-plugins call site; thread optional `skillsSrc`)
- `scripts/build.ts` (swap the three root/.cursor/.claude call sites)
- `scripts/tree-shape.ts` (add `standaloneSkillErrors`, call it from the Claude/Gemini, agent-plugins, Codex and Cursor tree checks; the issue's hint `scripts/lib/tree-shape.ts` does not exist, the file is `scripts/tree-shape.ts`)
- `scripts/build.test.ts`
- `scripts/tree-shape.test.ts`
- `scripts/verify.tree-registry.test.ts`
- `documentation/architecture.md` (one sentence in the committed-target-trees section)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (unchanged by this plan: with no `src/skills/` the build output is byte-identical; `bun run build` must leave `git status` clean)

`scripts/lib/build/targets.ts` hint `scripts/verify.build.test.ts` is not touched: it tests drift detection over `isGeneratedBuildPath`, which this plan only extends by data; coverage lives in `verify.tree-registry.test.ts` (AC6).

## Documentation Impact
`documentation/architecture.md` § Committed target trees: add one sentence that `src/skills/<name>/` ships verbatim as `skills/<name>/` in every tree that carries `skills/shadcn/`. No new `documentation/` file (search-before-write: existing doc already owns this table). `README.md` Installation Paths needs no change (no new tree, no new install path); V-TREE-01 compares tree paths only.

## Critical Files
- `scripts/lib/build/trees.ts`
- `scripts/lib/build/paths.ts`
- `scripts/tree-shape.ts`
- `scripts/build.ts`

## Codebase Conventions
- Raw-copy seam model: `copyShadcnSkill(destRoot, skillsDir='skills')` (`scripts/lib/build/trees.ts:75`) copies a skill directory verbatim via `fs.cpSync`, never through `processFile` (markdown pass would rewrite paths). The new copier follows the same raw-copy rule and the same `(destRoot, skillsDir)` signature, so the Codex `codex-skills` layout is a parameter, not a branch.
- Call sites of the seam (all six must change together, V-INT-02 one seam): `scripts/build.ts:23,24,26` (root, `.cursor`, `.claude`), `scripts/lib/build/trees.ts:146` (`compileGeminiTree`, used for the Claude marketplace, `.agents/build` and `plugins/blackhole` trees) and `:177` (`compileCodexTree`), `scripts/lib/build/targets.ts:258` (`compileAgentPluginsSkillTree`).
- Cleaning: root `skills/` and `.cursor/` are wiped wholesale (`clean.ts`); `.claude/skills` is narrowed per generated dir through `CLAUDE_NATIVE_GENERATED_DIRS` (`paths.ts:85`), so a new standalone skill needs `skills/<name>` added there or a stale `.claude/skills/<name>` survives a rebuild (and a removed `src/skills/<name>` would never be cleaned). Derive the entries from `listStandaloneSkillNames()`; no second list.
- Shape checks: `tree-shape.ts:51,141,259,297` each assert `skills/shadcn/SKILL.md` per tree. Add one shared helper rather than four hand copies.
- Test style: `scripts/build.test.ts:593-633` builds trees into `makeTempDir()` and asserts presence with `fs.existsSync`; copy that style, with a temp `src/skills` fixture passed through the optional `skillsSrc` parameter. No fixture skill is committed under `src/skills/`.
- Data-structure citation (Step 6): `CLAUDE_NATIVE_GENERATED_DIRS` is consumed as an array of repo-relative dir paths by `cleanBuildDirectories` (`clean.ts:92`, `for (const dir of CLAUDE_NATIVE_GENERATED_DIRS) cleanDir(path.join(root, dir))`), and `GENERATED_BUILD_PATHS` re-prefixes each with a trailing `/` (`paths.ts:97-103`); entries are therefore `.claude/skills/<name>` without a trailing slash.

## Database/API Schema Changes
None (no DB, no public API, no JSON schema). New exported build-internal signatures, specified for V-API-01:
- `paths.ts`: `export const STANDALONE_SKILLS_DIR = path.join(srcDir, 'skills')`; `export const RESERVED_SKILL_NAMES = ['blackhole', 'shadcn'] as const`; `export const listStandaloneSkillNames = (skillsSrc = STANDALONE_SKILLS_DIR): string[]` returns the sorted directory names, `[]` when the dir is absent, throws on a name failing `^[a-z0-9][a-z0-9-]*$`, on a reserved name, or when `<name>/SKILL.md` is missing or its frontmatter `name:` differs from the directory name.
- `trees.ts`: `export const copyStandaloneSkills = (destRoot: string, skillsDir = 'skills', skillsSrc = STANDALONE_SKILLS_DIR): void`; `export const copyBundledSkills = (destRoot: string, skillsDir = 'skills', skillsSrc = STANDALONE_SKILLS_DIR): void` = `copyShadcnSkill(destRoot, skillsDir)` then `copyStandaloneSkills(...)`. `copyShadcnSkill` is unchanged.
- `compileGeminiTree` options gain optional `skillsSrc?: string`; `compileCodexTree` and `compileAgentPluginsSkillTree` gain a trailing optional `skillsSrc?: string`. Defaults preserve every existing call.
- `tree-shape.ts`: `export const standaloneSkillErrors = (skillsRoot: string, names: string[], label: string): string[]`; the four tree checks pass `listStandaloneSkillNames()` by default.

## Threat Model
Build-time input is repo-controlled (`src/skills/`), but the output ships to consumer installs and pre-approves tools there, and the build writes with `fs.cpSync`/`rmSync` on names derived from directory entries.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | A standalone skill named `blackhole` or `shadcn` (or SKILL.md `name:` differing from its dir) shadows a bundled skill in a registry | High | `RESERVED_SKILL_NAMES` rejected, frontmatter `name` must equal dir name; both fail the build with a named error (AC3) | Mitigated |
| Tampering | A symlink or `..` name inside `src/skills/<name>/` makes `cpSync`/`cleanDir` read or delete outside the tree | Critical | Name regex `^[a-z0-9][a-z0-9-]*$`; `cpSync` filter rejects symlinks (build throws); `CLAUDE_NATIVE_GENERATED_DIRS` entries built only from validated names (AC3) | Mitigated |
| Repudiation | Shipped skill bytes drift from `src/` by hand edit | Low | Generated mirrors stay under `GENERATED_BUILD_PATHS`; V-BUILD-01 drift check covers them (AC1, AC6) | Mitigated |
| Information Disclosure | Authoring leftovers (`.env`, `*.test.ts`, `evals/`) copied into consumer trees | Medium | Skill contents ship verbatim by design (like shadcn); the copier excludes `evals/`, `*.test.*` and `.env*` files (AC3 asserts the exclusion) | Mitigated |
| Denial of Service | Malformed skill dir aborts the whole build | Low | Fail-fast with a named error is the intended behavior (same as `copyShadcnSkill`'s missing-SKILL.md throw) | Accepted Risk |
| Elevation of Privilege | A skill's `allowed-tools` frontmatter pre-approves `Bash(*)` in every consumer install | High | Raw-copied as authored (shadcn narrows its own upstream line); the planned per-skill review of `allowed-tools` is the PR reviewer's gate for each future skill, and the build decodes the SKILL.md frontmatter with `Bun.YAML.parse` (the decoder consumers use, so quoting, escapes, aliases and indentation are resolved before the check), fails closed (throws) when the file contains a lone carriage return (a line break to the YAML decoder only), when the frontmatter fence is malformed or unterminated, when the frontmatter is not valid YAML or not a mapping, when a top-level key is not a plain key (quoted, escaped, anchored, tagged, explicit, merge or flow-mapping keys, which `Bun.YAML.parse` could collapse into a silent last-wins duplicate), when `allowed-tools` (matched case-insensitively) appears more than once, or when its value is neither a string nor a list of strings, and rejects a bare `Bash` or any `Bash(...)` whose argument is only wildcards (AC3) | Mitigated |

## Execution Strategy & Stop Conditions
- If `bun run build` on the unmodified `src/` (no `src/skills/`) changes any tracked file, stop and revert: the seam must be a no-op without input.
- If the diff of `skills/shadcn`, `.cursor/skills/shadcn`, `.claude/skills/shadcn`, `plugins/*/skills/shadcn`, `codex-skills/shadcn` after the build is non-empty, abort and fix the seam before continuing.
- If a generated mirror needs a hand edit to make `bun run verify` pass, halt: only `bun run build` may write them.
- If any of the six `copyShadcnSkill` call sites remains un-swapped after the change (`git grep -n "copyShadcnSkill(" scripts/build.ts scripts/lib/build/targets.ts` returns a hit; the only non-test hits left must be inside `copyBundledSkills`), stop and finish the swap.
- If `listStandaloneSkillNames` can be reached by a name containing `/`, `..` or a leading dot, abort: the regex gate must precede every filesystem use.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/build.test.ts scripts/tree-shape.test.ts scripts/verify.tree-registry.test.ts` first. - **AC**: baseline pass/fail counts quoted in the completion evidence.
- [ ] **T1 Write failing tests** in `scripts/build.test.ts`, `scripts/tree-shape.test.ts`, `scripts/verify.tree-registry.test.ts` (fixtures below). - **AC**: each new test fails before T2-T4 for the expected reason (missing export or missing dir), recorded in the evidence.
- [ ] **T2 `paths.ts`**: add `STANDALONE_SKILLS_DIR`, `RESERVED_SKILL_NAMES`, `listStandaloneSkillNames`; extend `CLAUDE_NATIVE_GENERATED_DIRS` with `...listStandaloneSkillNames().map(n => 'skills/' + n)`. - **AC**: `listStandaloneSkillNames()` returns `[]` in this checkout and `CLAUDE_NATIVE_GENERATED_DIRS` equals its current six entries (AC2); invalid-name unit tests pass (AC3).
- [ ] **T3 `trees.ts` / `targets.ts` / `build.ts`**: add `copyStandaloneSkills` (raw `cpSync`, filter rejecting symlinks, `evals/`, `*.test.*`, `.env*`), add `copyBundledSkills`, swap the six call sites, thread `skillsSrc` through `compileGeminiTree` options, `compileCodexTree`, `compileAgentPluginsSkillTree`. - **AC**: `git grep -n "copyShadcnSkill(" scripts/build.ts scripts/lib/build/targets.ts` returns nothing, and the AC1 fixture build passes in all eight tree layouts.
- [ ] **T4 `tree-shape.ts`**: add `standaloneSkillErrors` and call it from the four tree checks. - **AC**: a tree missing `skills/<name>/SKILL.md` for a listed name yields the error `missing <prefix>skills/<name>/SKILL.md` (AC4); with no names every check returns the same errors as today.
- [ ] **T5 Docs**: add the `documentation/architecture.md` sentence. - **AC**: `grep -n "src/skills/" documentation/architecture.md` returns one hit and `bun run verify` doc checks stay green.
- [ ] **T6 Build and verify**: `bun run build` then `bun run verify`. - **AC**: build leaves `git status --porcelain` empty apart from the Touch-Paths (AC2) and `bun run verify` exits 0, both quoted.
- [ ] **Verify Integrity**: full lint/typecheck and the three test files green. - **AC**: output quoted in the completion evidence.

## Acceptance Criteria (machine-verifiable)
- **AC1** (compiles into every tree): in `scripts/build.test.ts`, a temp `skillsSrc` holding `fixture-skill/SKILL.md` (frontmatter `name: fixture-skill`) plus `fixture-skill/references/a.md` produces `skills/fixture-skill/SKILL.md` and `.../references/a.md` for: `copyBundledSkills(tmp)` (root, `.cursor`, `.claude` layouts by passing the three dest roots), `compileGeminiTree(tmp, ..., { target: 'claude', skillsSrc })` (covers `plugins/blackhole-claude`), `compileGeminiTree(tmp, ...)` default target (covers `.agents/build` and `plugins/blackhole`), `compileCodexTree(tmp, ..., skillsSrc)` under `codex-skills/fixture-skill/`, and `compileAgentPluginsSkillTree(tmp, ..., skillsSrc)`. Test: `scripts/build.test.ts::standalone skills`. Scope: those eight layouts; exemptions: none.
- **AC2** (shadcn and committed output unchanged): `bun run build` followed by `git status --porcelain` lists no path outside the Touch-Paths, and `git diff --stat -- skills/shadcn .cursor/skills/shadcn .claude/skills/shadcn plugins/blackhole/skills/shadcn plugins/blackhole-claude/skills/shadcn plugins/blackhole-agent-plugins/skills/shadcn codex-skills/shadcn .agents/build/skills/shadcn` is empty. The existing `copyShadcnSkill` tests (`build.test.ts:593-633`) pass unmodified.
- **AC3** (input gate): `listStandaloneSkillNames` throws for `Bad_Name`, `..`, `.hidden`, `shadcn`, `blackhole`, a dir with no `SKILL.md`, and a `name:` mismatch; `copyStandaloneSkills` throws on a symlink inside a skill dir, omits `evals/`, `*.test.*` and `.env*` files, and rejects unrestricted `Bash` in `allowed-tools` (`Bash(*)`, bare `Bash`, any case, inline or YAML list). Test: `scripts/build.test.ts::standalone skill input gate`. Scope: `src/skills/` fixtures; exemptions: none.
- **AC4** (tree-shape asserts the new dir): `standaloneSkillErrors(tmpRoot, ['fixture-skill'], 'x/')` returns `['missing x/skills/fixture-skill/SKILL.md']` when absent and `[]` when present; each of the four tree checks surfaces it. Test: `scripts/tree-shape.test.ts`.
- **AC5** (per-target build tests assert the dir): `scripts/build.test.ts` extends the `shipped shadcn allowed-tools` style loop so that for every name in `listStandaloneSkillNames()` each existing shipped tree carries `skills/<name>/SKILL.md` (vacuous and green today, live once a skill lands).
- **AC6** (registry): in `scripts/verify.tree-registry.test.ts`, the exported generated-dir builder given `['fixture-skill']` includes `.claude/skills/fixture-skill`, and `isGeneratedBuildPath('.claude/skills/fixture-skill/SKILL.md')` is true for that input; with `[]` the list equals today's six entries.
- **AC7**: `bun run build` then `bun run verify` pass; no generated mirror hand-edited (`git diff --name-only` is a subset of the Touch-Paths).

## Sprint Contract
Per-task AC are the ones attached to each Task Breakdown line; AC1-AC7 above are the cross-cutting criteria. Definition of done for any task without a narrower AC: affected tests green, lint/typecheck clean.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files (16 measured, counts the 8 generated-tree mirrors and doc/test files; 7 hand-edited source files plus 3 tests and 1 doc) |
