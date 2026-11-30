---
issue: #267
plan_base_commit: e734c34
track: skip
route:
  plan_mode: skip
  task_type: bugfix
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 93
---

# Plan - Issue #267

## Objective

Stop `bun run build` from deleting maintainer-only project skills under `.claude/skills/`.
`scripts/build.ts` recursively wipes the ENTIRE `.claude/skills/` tree, then regenerates only
`.claude/skills/blackhole/`. Narrow the wipe to just the blackhole-owned subdir so sibling
maintainer skills (e.g. `.claude/skills/create-release/`) survive a rebuild. Follow-on to #262
(ADR-009). Root cause: the cleanup target (`.claude/skills/`) is one level broader than what
build actually writes (`.claude/skills/blackhole/`).

## Touch-Paths

- `scripts/build.ts`        (the single `.claude/skills` cleanDir call, ~L498)
- `scripts/build.test.ts`   (new survival test — V-TEST-01/02)

## Root-Cause Decision Record (bugfix gate)

- **Root cause:** `cleanDir(path.join(root, '.claude', 'skills'))` does `fs.rmSync(recursive)` on the
  whole dir; build only writes `.claude/skills/blackhole/`. The parent-level wipe is the defect.
- **Alternatives considered:** (easy) gitignore-based protection — rejected, doesn't stop the rm and
  Claude Code discovers from disk regardless of git. (hard/correct) narrow the cleanDir target to the
  blackhole subdir — matches the file's own stated principle.
- **Choice:** narrow the target. Minimal, root-cause, matches existing comment intent.

## Exact change

1. `scripts/build.ts` (~L498): `cleanDir(path.join(root, '.claude', 'skills'))`
   → `cleanDir(path.join(root, '.claude', 'skills', 'blackhole'))`.
   Update the adjacent comment to note the same narrowing applies to `.claude/agents`/`.claude/rules`
   if maintainer agents/rules are ever needed (not done now — YAGNI; those still wipe wholesale).
2. `scripts/build.test.ts`: add a test that creates a sentinel dir/file under `.claude/skills/`
   (e.g. `.claude/skills/_sentinel_test/SKILL.md`) BEFORE invoking the build, runs the build, and
   asserts the sentinel STILL EXISTS afterward AND that `.claude/skills/blackhole/SKILL.md` was still
   (re)generated. Clean up the sentinel in the test teardown. Meaningful behavioral assertion
   (V-TEST-05), not an existence-only check.

## Scope note

SKILLS only. Do NOT narrow `.claude/agents/` or `.claude/rules/` cleanup — no maintainer agents/rules
are needed yet (YAGNI / V-YAGNI-01). The relocation of the actual maintainer skills
(create-release/mercure-sync) is a SEPARATE follow-up handled outside this issue — do NOT touch
`.github/skills/` here.

## Verification

- `bun run build` — regenerates `.claude/skills/blackhole/` as before; no drift on rebuild.
- The new survival test passes (and would FAIL against the old wholesale-wipe behavior — confirm by
  reasoning/temporarily reverting if practical).
- `bun run verify` — all checks pass (count unchanged unless a verify check is added; a test is the
  primary guard, a verify check is optional and would require an EXPECTED_CHECK_COUNT bump).
- `bun test` — full suite green.

## Rollback

Revert the single cleanDir-target change + the test on the `blackhole/issue-267` branch. `.claude/`
regeneration is idempotent.
