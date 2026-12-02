---
type: plan
summary: "Plan for issue 1797: drop inherited SSH_* vars from the agy /usage child env when a desktop keyring session is active, keep them for headless SSH"
status: archived
outcome: implemented
review_trigger: "on issue-close #1797"
created: 2026-12-02
last_updated: 2026-12-02
related: []
---

# Plan - Issue #1797

## Objective
Retro-plan for open PR #1722 (branch `fix/agy-usage-ssh-desktop-keyring`). A desktop session (Linux desktop, T3 Code ACP) that inherits `SSH_CONNECTION`/`SSH_CLIENT`/`SSH_TTY` while a desktop keyring session is active makes `agy -p /usage --output-format json` fail with `Authentication required`: agy's composite token storage sees an SSH session and picks file storage, skipping the keyring token. `runAgyUsage` must drop those three vars from the child env when a desktop keyring session is detected (`DBUS_SESSION_BUS_ADDRESS` plus `DISPLAY` or `WAYLAND_DISPLAY`) and keep them in a headless SSH session. Pareto (from issue): gain 5, effort 2, priority 45 (>= 30).

## Touch-Paths
- `scripts/lib/agy-usage.ts`
- `scripts/lib/agy-usage.test.ts`
- `plugins/blackhole/scripts/lib/agy-usage.ts` (generated)
- `plugins/blackhole-claude/scripts/lib/agy-usage.ts` (generated)

Owner-gated paths: none (no `contributor-contract.json` exists at the base commit; no touch-path is a protected policy/CI/release file). Source is `scripts/lib/agy-usage.ts` (not `src/**`); the two `plugins/` copies are the committed generated trees that mirror it, kept in sync by `bun run build` per `scripts/lib/build/targets.ts`.

## Documentation Impact
None - internal child-env handling of an existing helper; no public API, config key or protocol doc changes. `hasDesktopSession` is a new exported helper used only by `runAgyUsage` and its test.

## Codebase Conventions
- `runAgyUsage(env = process.env, spawn = spawnSync)` already builds `childEnv` from the injected `env` (`scripts/lib/agy-usage.ts`, `ANTIGRAVITY: '1'`, `delete childEnv.GEMINI_API_KEY`); the new deletions extend that same block, and detection reads the injected `env`, never `process.env`, so tests stay hermetic.
- Tests use `bun:test` with an injected fake `spawn` that captures `opts.env` (existing `runAgyUsage` describe in `scripts/lib/agy-usage.test.ts`); the new tests reuse that shape via one `captureSpawnEnv` helper (V-DRY-02).
- Generated trees are never hand-edited: run `bun run build` and commit the regenerated `plugins/*/scripts/lib/agy-usage.ts` (generation only, no tests run locally per owner rule).
- One canonical comment at the deletion site states the rationale (V-DOC-05); no issue numbers in source comments (V-DOC-06).

## Task Steps
1. Red first: add to `scripts/lib/agy-usage.test.ts` a `captureSpawnEnv(env)` helper and two tests - (a) strips `SSH_CONNECTION`, `SSH_CLIENT`, `SSH_TTY` when `DBUS_SESSION_BUS_ADDRESS` is set with `DISPLAY` or `WAYLAND_DISPLAY` (both variants); (b) preserves all three when the session is headless (no desktop vars, DBUS only, or DISPLAY only).
   **AC**: test (a) asserts the three vars are `undefined` in the spawned env for both `DISPLAY` and `WAYLAND_DISPLAY`; test (b) asserts the three vars equal their inputs for the three partial-env cases; CI on the pushed head runs both and is green.
2. In `scripts/lib/agy-usage.ts` export `hasDesktopSession(env): boolean` = `Boolean(env.DBUS_SESSION_BUS_ADDRESS && (env.DISPLAY || env.WAYLAND_DISPLAY))`, and in `runAgyUsage` delete `SSH_CONNECTION`, `SSH_CLIENT`, `SSH_TTY` from `childEnv` only when it returns true.
   **AC**: `hasDesktopSession` returns false for any env missing `DBUS_SESSION_BUS_ADDRESS` or missing both display vars; the caller's `env` object is not mutated (deletions apply to the `childEnv` copy); existing `runAgyUsage` tests still pass in CI.
3. Run `bun run build` so the generated copies match.
   **AC**: `plugins/blackhole/scripts/lib/agy-usage.ts` and `plugins/blackhole-claude/scripts/lib/agy-usage.ts` are byte-identical to `scripts/lib/agy-usage.ts` (`git diff --stat` shows exactly the 4 Touch-Paths); the CI build/drift check is green.
