---
issue: #120
plan_base_commit: 8e41f7e
track: quick
---

# Plan - Issue #120

## Objective

`documentation/audits/platform-build-verification.md:101` asserts "no `model:` scalar" as
the PASS condition for `codex-agents/*.yaml` frontmatter. That was correct under the v0.4.2
policy (agents inherit the harness-default model, no hardcoded `model:` key). PR #117
(fixing #109) reversed that policy: agent frontmatter — both `src/agents/*.md` and the
generated `codex-agents/*.yaml` mirrors — now MUST carry `model: sonnet`, enforced by
`scripts/verify.ts` checks `V-AGENT-01` (`src/agents/*.md`) and `V-CODEX-04`
(`codex-agents/*.yaml`; confirmed at `scripts/verify.ts:520-522` — `modelVal !== 'sonnet'`
fails the build). Line 101 was never updated after that reversal and now documents a
disproven PASS condition — a known follow-up explicitly deferred out of PR #117's own scope,
and already recorded as ledger finding `F-00009` (`V-DOC-04`, WARN, `issue_ref: 109`,
`pr_ref: 117`, `status: archived`) pointing at this exact file:line.

Verified on base commit `8e41f7e`:
- Line 101 (current line number, unchanged from the issue's citation) still reads: `no
  `model:` scalar | PASS — ... 0 `model:` lines`.
- All 7 current `codex-agents/*.yaml` files (`coordinator`, `implementer`, `investigator`,
  `orchestrator`, `planner`, `reviewer`, `router`) carry exactly 1 `model: sonnet` line each
  — confirming the doc's assertion is factually reversed from today's real state.
- `documentation/audits/platform-build-verification.md` is not build-generated and has no
  mirrored copies elsewhere in the tree (`find . -name platform-build-verification.md`
  returns exactly one hit) — this is a single hand-edited file.

Pareto (from issue): Gain 3 × (11 − Effort 1) = 30 ≥ 30 — gate passes (low but real; a
stale audit doc asserting an incorrect PASS condition is a doc-governance gap even at low
impact).

**Scope note (not in this plan's Touch-Paths, flagged per Scout Protocol, not fixed here):**
the same table row still says "5 files" and names only 5 agents (`coordinator`,
`implementer`, `orchestrator`, `planner`, `reviewer`); the codebase has since grown to 7
`codex-agents/*.yaml` files (`investigator`, `router` added post-audit). The issue's
Acceptance Criteria only ask to correct the `model:` policy assertion, not to re-audit the
current file count — re-auditing would be scope creep beyond a single-line doc-governance
fix and is left for a separate issue if desired.

## Touch-Paths

- `documentation/audits/platform-build-verification.md` (issue-declared, sole touch-path)

## Task Breakdown

- [ ] **TDD Baseline Verification**: N/A for this doc-only change (no test suite covers
      prose audit-doc content) — instead, run `bun run verify` on the base commit and
      confirm it is green, establishing that this change cannot introduce a build/verify
      regression (it touches no source, script, or schema file).
- [ ] **Implement Minimal Logic**: Edit line 101 only. Replace the stale assertion/result
      pair:
      - Before: `` `codex-agents/*.yaml` — 5 files, each has `instructions: \|` block,
        `permissionMode:`, no `model:` scalar | PASS — verified all 5 files (`coordinator`,
        `implementer`, `orchestrator`, `planner`, `reviewer`) have exactly 1 `instructions:
        \|` line, 1 `permissionMode:` line, 0 `model:` lines ``
      - After: `` `codex-agents/*.yaml` — 5 files, each has `instructions: \|` block,
        `permissionMode:`, `model: sonnet` scalar (required per #109/#117, enforced by
        `V-AGENT-01`/`V-CODEX-04`) | PASS — verified all 5 files (`coordinator`,
        `implementer`, `orchestrator`, `planner`, `reviewer`) have exactly 1 `instructions:
        \|` line, 1 `permissionMode:` line, 1 `model: sonnet` line ``
      - Keep the "5 files" / 5-agent-name scope exactly as originally audited (point-in-time
        audit snapshot semantics) — do not expand to the current 7-file roster; that is
        out of scope (see Scope note above).
- [ ] **Bump frontmatter**: set `last_updated:` in the file's YAML frontmatter (currently
      `2026-07-06`) to the date this edit lands, per doc-governance convention
      (`mercure-doc-governance.md` lifecycle schema — `last_updated` mirrors meaningful
      content edits).
- [ ] **Verify Integrity**: Run `bun run verify` (confirm still green — this doc is not
      part of any verify check, so no change expected) and `git diff` (confirm only the
      2 lines — table row + `last_updated:` — changed in the single declared touch-path
      file).

## Sprint Contract

Done when:
1. `documentation/audits/platform-build-verification.md`'s `codex-agents/*.yaml` table row
   (line 101 at plan time) asserts `model: sonnet` presence — not absence — as the PASS
   condition, referencing #109/#117 and `V-AGENT-01`/`V-CODEX-04`.
2. Frontmatter `last_updated:` is bumped to the landing date.
3. `bun run verify` still exits 0 (no regression — doc-only change).
4. `git diff` touches only `documentation/audits/platform-build-verification.md`, no other
   file.
5. Branch is `blackhole/issue-120`, off up-to-date `origin/main` (base commit `8e41f7e`),
   PR body contains `Closes #120` (`V-GIT-01`).
