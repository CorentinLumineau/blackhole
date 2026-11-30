---
issue: #599
plan_base_commit: 651ba7e350f3eafe794bc5ae24bf23b5207e8e18
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #599

## Objective

Fix misleading `failClosed()` denial wording so mid-execution validator crashes (pattern
`uncaught-validator-error`) no longer claim a load failure, while load/parse failure paths keep
their existing "could not be loaded" text unchanged.

## Touch-Paths

- `templates/hooks/pretooluse/utils/hook-event-log.js`
- `scripts/hooks-validate-bash.test.ts`
- `scripts/hooks-validate-file.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (`.claude/hooks/`,
  `plugins/blackhole/hooks/`, `plugins/blackhole-claude/hooks/`, `.agents/build/hooks/` — produced
  by `copyHooksDir` in `compileClaudeNativeTarget` / `compileGeminiTree`)

## Documentation Impact

None — wording-only change to stderr and ledger `reason` strings inside PreToolUse hook helpers;
no public API, schema, or companion-doc surface is affected.

## Task Steps

1. **TDD baseline** — Run `bun test scripts/hooks-validate-bash.test.ts scripts/hooks-validate-file.test.ts`
   and confirm green before edits.

2. **Extend uncaught-crash tests (red)** — In the existing `#580` describe blocks
   (`hooks-validate-bash.test.ts` lines ~1069–1093, `hooks-validate-file.test.ts` lines
   ~535–559), add assertions on the deny `permissionReason` (stdout) and/or stderr for one
   representative non-string payload per hook:
   - `expect(permissionReason(result.stdout)).not.toMatch(/could not be loaded/i)`
   - `expect(permissionReason(result.stdout)).toMatch(/threw while running/i)` (or equivalent
     runtime verb chosen in step 3)
   - Keep existing `pattern_id: 'uncaught-validator-error'` assertions untouched.
   - Do **not** modify load-failure tests (`hook-input-parse-failure`, corrupt
     `*-patterns.json`) — they must keep passing unchanged.

3. **Branch `failClosed` on `patternId` (green)** — In `hook-event-log.js` `failClosed()` (~line
   291), derive the failure phrase from `patternId`:
   - `patternId === 'uncaught-validator-error'` → runtime wording, e.g.
     `"${label} threw while running"` in both `console.error` and `denyAndRecord` `reason`.
   - All other `patternId` values (default `pattern-load-failure`, `hook-input-parse-failure`)
     → keep current `"${label} could not be loaded"` wording verbatim.
   - Do **not** add a message-formatting helper, enum module, or new optional parameter passed
     from callers — `patternId` is already the stable discriminator per issue AC (`V-KISS-01` /
     `V-YAGNI-01`). No edits to `validate-bash-command.js` or `validate-file-changes.js`.

4. **Rebuild hook dist trees** — Run `bun run build` so `copyHooksDir` outputs under `.claude/hooks/`,
   `plugins/blackhole/hooks/`, `plugins/blackhole-claude/hooks/`, and `.agents/build/hooks/` match
   the template source.

5. **Verify** — Re-run the two hook test files plus `bun run scripts/verify.ts` (or project
   equivalent). Confirm load-failure tests still pass with unchanged wording expectations.
