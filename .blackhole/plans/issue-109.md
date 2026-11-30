---
issue: #109
plan_base_commit: da45156bc0b22b9c1171223d5e327c325e3cb095
track: quick
---

# Plan - Issue #109

## Objective

Pin `model: sonnet` in the frontmatter of all 5 blackhole roster agents
(`src/agents/coordinator.md`, `orchestrator.md`, `planner.md`, `implementer.md`,
`reviewer.md`) so a spawned subagent always runs on Sonnet regardless of the invoking
session's active model. This reverses a **deliberate prior decision**: v0.4.2
("Agent model & Cursor spawn") explicitly *removed* hardcoded `model:` from roster agents
in favor of harness-default inheritance, and added two verify gates —
`checkAgentFrontmatter` (`V-AGENT-01`, `scripts/verify.ts:105`) and `checkCodexAgentFiles`
(`V-CODEX-04`, `scripts/verify.ts:516-518`) — that today **fail the build if a `model:`
key is present** ("model must be absent (inherit harness default)"). Issue #109 is a
deliberate reversal of that decision, prompted by a real incident: the orchestrator
silently ran on the session's swapped-in model (Fable 5) instead of Sonnet. The issue's
own acceptance criteria confirm the reversal is intentional ("`bun run verify` green with
the new field present").

Pareto (from issue): Gain 7 × (11 − Effort 1) = 70 ≥ 30 — gate passes. Effort is revised
to 2 below (extra gate-flip + regenerated mirrors are still single-session, low-risk,
mechanical work — Priority 7 × (11 − 2) = 63, still ≥ 30, quick track holds).

**Planning finding (the reason this plan exists instead of being skipped straight to
implementation):** the issue's declared Touch-Paths list only the 5 source `.md` files.
Verified by reading `scripts/verify.ts` and `scripts/build.ts` directly — simply adding
`model: sonnet` to those 5 files, with no other change, would make `bun run verify` FAIL,
not pass, because both `V-AGENT-01` and `V-CODEX-04` currently assert the field's
*absence*. The issue's AC ("`bun run build && bun run verify` green") is therefore
unreachable without also flipping those two checks. This is not a product ambiguity
(no `[NEEDS CLARIFICATION]` marker needed — the correct code change is unambiguous, see
Database/API Schema Changes below) — it is a mechanical touch-path completeness gap,
exactly what `V-SCOPE-02`/`V-API-01` planning gates exist to catch. Plan is still waived
to Quick track: every added touch-point is a 1-2 line, mechanically-determined change with
no design decision.

## Touch-Paths

Issue-declared (5 files — the actual pin):

- `src/agents/coordinator.md`
- `src/agents/orchestrator.md`
- `src/agents/planner.md`
- `src/agents/implementer.md`
- `src/agents/reviewer.md`

Added by this plan (required for the issue's own AC to be satisfiable — see finding above):

- `scripts/verify.ts` — flip `checkAgentFrontmatter` (`V-AGENT-01`, line 105) and
  `checkCodexAgentFiles` (`V-CODEX-04`, lines 516-518) from "model must be absent" to
  "model must be present and equal `sonnet`"
- `scripts/build.test.ts` — flip the single real-fixture assertion (line ~319, "coordinator
  source yields full metadata and long instructions" test) that currently reads the actual
  `src/agents/coordinator.md` and asserts `not.toMatch(/^model:/m)`; this will start failing
  the moment `model: sonnet` lands in that file's frontmatter

Build-output mirrors (`agents/`, `.claude/agents/`, `.cursor/agents/`, `codex-agents/*.yaml`)
will change as a **mechanical side-effect** of running `bun run build` after the `src/`
edits — CI's "Verify build is in sync" step (`git status --porcelain` after `bun run
build`, see `.github/workflows/verify.yml:33-38`) requires these mirrors to be committed
in the same PR. Do not hand-edit any file under those mirror trees. `.agents/build/agents/`
(Gemini workspace) and `plugins/blackhole/` (Antigravity distribution) are **not** touched
by plain `bun run build` (only by `--gemini`/`--all`) and are outside this issue's scope —
CI does not require them in sync for this PR (existing convention, not new to this issue).

## Codebase Conventions

- **Edit surface**: `src/` is the sole hand-edit surface for agent definitions;
  `bun run build` (no flags — default `buildCodex = true`) regenerates `agents/`,
  `.claude/agents/`, `.cursor/agents/`, and `codex-agents/*.yaml` from `src/agents/*.md`.
  Both the `src/` diff and the regenerated mirrors must land in the same commit.
- **`serializeCodexAgentYaml` already supports carrying `model:` through** (`scripts/build.ts:70`:
  `if (fm.model) yaml += 'model: ${fm.model}\n';`) — this is pre-existing, tested
  (`build.test.ts` "emits model when present in frontmatter"), and needs **no code change**.
  Only the two verify.ts gates (which currently forbid the field) and the one stale
  build.test.ts fixture assertion (which currently expects the field absent on the real
  `coordinator.md`) need to change.
- **verify.ts check pattern** (`checkAgentFrontmatter`, `V-AGENT-01`): iterates
  `src/agents/*.md`, regex-matches the frontmatter block, and does existence-style checks
  (`missing.push(...)` accumulator, single `fail()`/`pass()` call at the end). Mirror this
  exact accumulator pattern for the new check — do not introduce a second error-reporting
  style in the same function.
- **verify.ts check pattern** (`checkCodexAgentFiles`, `V-CODEX-04`): uses a `yamlScalar()`
  helper (`content.match(new RegExp('^${field}:\\s*(.+)$', 'm'))`) already available in
  scope — reuse it (`yamlScalar(content, 'model')`) rather than a new regex, consistent
  with how the file already reads `name`/`description`/`permissionMode`.
- **No `V-CODEX-04` regression for tools/build/`--gemini`**: this issue does not touch
  Gemini/Antigravity build paths; do not add `--gemini`/`--all` handling anywhere.

## Database/API Schema Changes

Not a data schema change. This is a **build/verify gate contract flip** — documenting it
here per `V-API-01` since it is exactly the kind of "public interface" (verify.ts's pass/fail
contract for agent frontmatter shape) that must be spelled out precisely, not left to
implementer discretion:

| Check | File:Line (current) | Before | After |
|-------|---------------------|--------|-------|
| `V-AGENT-01` | `scripts/verify.ts:105` | `if (/\bmodel:/.test(fm[1])) missing.push('${file}: model must be absent (inherit harness default)')` | Replace with: require `model:` present AND its value is exactly `sonnet`. Push `'${file}: missing model: sonnet'` if absent; push `'${file}: model must be sonnet, got ${value}'` if present but not `sonnet`. |
| `V-CODEX-04` | `scripts/verify.ts:516-518` | `if (yamlScalar(content, 'model') !== null) { agentErrors.push('${file}: model must be absent (inherit harness default)'); }` | Replace with: `const modelVal = yamlScalar(content, 'model'); if (modelVal !== 'sonnet') { agentErrors.push('${file}: model must be sonnet, got ${modelVal ?? "absent"}'); }` |
| `build.test.ts` real-fixture assertion | `scripts/build.test.ts` (coordinator-source test, ~line 319) | `expect(yaml).not.toMatch(/^model:/m);` | `expect(yaml).toContain('model: sonnet');` |

No other schema, config key, or public API changes. `TRACKS`, `queue.json` shape,
`findings-ledger.json` shape, and every other verify.ts check are untouched.

## Execution Strategy & Stop Conditions

- Add `model: sonnet` as a new frontmatter line in each of the 5 `src/agents/*.md` files,
  directly after the existing `name:`/`description:` lines (before `permissionMode:`),
  matching the field ordering already used by `serializeCodexAgentYaml`
  (`name` → `description` → `model` → `permissionMode` → `disallowedTools`).
- Flip `V-AGENT-01` and `V-CODEX-04` in `scripts/verify.ts` per the Database/API Schema
  Changes table above, in the same commit — do not land the frontmatter pin without the
  gate flip, or `bun run verify` will fail red on this branch.
- Update the single stale `build.test.ts` assertion per the table above. Do **not** touch
  the two synthetic-fixture tests ("omits model when absent from frontmatter", "emits model
  when present in frontmatter") — those exercise `serializeCodexAgentYaml` generically with
  literal object inputs unrelated to the real `src/agents/*.md` state and are already correct.
- Run `bun run build` (no flags) to regenerate `agents/`, `.claude/agents/`,
  `.cursor/agents/`, `codex-agents/*.yaml`. Commit the regenerated mirrors alongside the
  `src/` + `scripts/` edits.
- **Stop condition**: if `bun run build` produces changes to any file *outside* the mirror
  set named above (i.e. `.agents/build/` or `plugins/blackhole/` change even without
  `--gemini`/`--all` flags), stop — that would indicate an unrelated build-script bug, not
  something this issue's scope covers; escalate rather than silently absorbing it into this
  diff.
- **Stop condition**: if `bun run verify` still fails after both gate flips, re-read the
  actual error output before further edits — do not guess a second fix on top of the first;
  the two-check table above is exhaustive for the `model` field based on the codebase read
  during planning (no third check references `model:` elsewhere in `scripts/*.ts`).

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `da45156`, run `bun test` and
      `bun run verify` and confirm both are green before touching any file (establishes
      that the two `V-AGENT-01`/`V-CODEX-04` failures introduced later are caused by this
      change, not pre-existing).
- [ ] **Write Failing Test First (V-TEST-01/02)**: Update the coordinator-source test in
      `scripts/build.test.ts` (~line 319) to `expect(yaml).toContain('model: sonnet');`,
      run `bun test`, and confirm it fails red (current `src/agents/coordinator.md` has no
      `model:` field yet).
- [ ] **Implement Minimal Logic**:
      1. Add `model: sonnet` to the frontmatter of all 5 `src/agents/*.md` files.
      2. Flip `V-AGENT-01` in `scripts/verify.ts:105` to require `model: sonnet` (see table).
      3. Flip `V-CODEX-04` in `scripts/verify.ts:516-518` to require `model: sonnet` (see table).
      4. Run `bun run build` (no flags) to regenerate mirrors.
- [ ] **Verify Integrity**: Run `bun test` (confirm the updated coordinator-source
      assertion now passes green, and no other test regresses), then `bun run build && bun
      run verify` (confirm exit 0), then `git status --porcelain` (confirm only the declared
      Touch-Paths + regenerated mirror files changed — no `.agents/build/` or
      `plugins/blackhole/` diff).
- [ ] Confirm all 5 agent source files and their `codex-agents/*.yaml` mirrors show
      `model: sonnet` (spot-check with `grep -n 'model:' src/agents/*.md codex-agents/*.yaml`).

## Sprint Contract

Done when:
1. `src/agents/coordinator.md`, `orchestrator.md`, `planner.md`, `implementer.md`,
   `reviewer.md` each have `model: sonnet` in frontmatter.
2. `scripts/verify.ts`'s `V-AGENT-01` and `V-CODEX-04` checks require (not forbid)
   `model: sonnet`, and both pass on the updated agent files.
3. `scripts/build.test.ts`'s coordinator-source test asserts `model: sonnet` is present
   in the generated codex YAML (updated from the prior "absent" assertion).
4. `bun test`, `bun run build`, and `bun run verify` all exit 0.
5. `git status --porcelain` after `bun run build` shows only the declared Touch-Paths and
   their regenerated mirrors (`agents/`, `.claude/agents/`, `.cursor/agents/`,
   `codex-agents/*.yaml`) — no unrelated diff, no `.agents/build/` or `plugins/blackhole/`
   change.
6. No behavior change beyond the pin — no agent body/prompt text, permissionMode, or
   disallowedTools entries are modified.
