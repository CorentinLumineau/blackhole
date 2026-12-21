---
type: plan
summary: "Doctor warns (D-SCRIPTS-01) when the running plugin root lacks a script the project-local playbooks run (issue #2659)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2659"
created: 2026-12-21
last_updated: 2026-12-21
---
# Plan - Issue #2659: doctor warns when the running plugin root lacks a script the loaded playbooks run

## Objective
`bun run doctor` reports, as a WARN check `D-SCRIPTS-01`, every script that the project-local playbooks (`.claude/skills/blackhole/**` and `.claude/agents/*.md`, the copies a session in a blackhole checkout loads) tell an agent to run but that is missing from the plugin root `$BLACKHOLE_PLUGIN_ROOT` points at. Observed case: the version-keyed cache 1.14.0 lacks `scripts/record-review.ts` that the newer playbooks call. The version bump and reinstall that refresh the cache are owner-gated (release) and out of scope; this slice only makes the drift visible before a run hits `Module not found`. Pareto: gain=4 effort=3 priority=32.

## Touch-Paths
- `scripts/doctor.ts` (new exported `checkPluginRootScripts`, wired into `runDoctorChecks`)
- `scripts/doctor.test.ts` (tests for the new check; the checkout integration test now counts its skip)
- `scripts/lib/script-invocations.ts` + `scripts/lib/script-invocations.test.ts` (new: `INVOCATION_RE`, `SHELL_INVOCATION_RE` and `listInvokedScripts` moved out of the build lib, so the shipped doctor does not drag build machinery into every bundle)
- `scripts/lib/build/plugin-runtime.ts` (imports and re-exports them; `listRuntimeScriptEntrypoints` delegates)
- Build copies of `scripts/doctor.ts` and `scripts/lib/script-invocations.ts` under `.cursor/`, `codex-skills/` and `plugins/*/` (`bun run build`)
- `README.md` (doctor paragraph names `D-SCRIPTS-01`)
- `documentation/plans/plan-doctor-warns-when-the-plugin-root-lacks-a-playbook-script.md` (this plan, carried) and `documentation/INDEX.md` (its row)

## Documentation Impact
`README.md` doctor section: one sentence naming `D-SCRIPTS-01` and the refresh path (`blackhole-protocol.md` § Installed plugin cache refresh).

## Task Steps
1. Test first (red), in `scripts/doctor.test.ts` with temp dirs:
   - skip when `BLACKHOLE_PLUGIN_ROOT` is unset;
   - skip when the repo has no project-local playbooks;
   - pass when every invoked script exists under the plugin root;
   - fail (WARN) naming each missing script and the plugin root when one is absent.
2. Move the invocation regexes and collector from `scripts/lib/build/plugin-runtime.ts` into `scripts/lib/script-invocations.ts` (the build re-exports them), then implement `checkPluginRootScripts(repoRoot, env)` in `scripts/doctor.ts` on `listInvokedScripts`, the same collector the build uses to choose shipped scripts, so prose citations that are not invocations never count.
3. Wire it into `runDoctorChecks` with `process.env` only when `opts.homeDir` is undefined (the `D-ATTRIB-01` pattern), and document it in `README.md`.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `bun test scripts/doctor.test.ts scripts/lib/script-invocations.test.ts scripts/lib/build/plugin-runtime.test.ts` passes, including the four new D-SCRIPTS-01 cases (red before step 2).
- **AC2**: in this checkout with `BLACKHOLE_PLUGIN_ROOT` at the 1.14.0 cache, `bun run doctor` prints `D-SCRIPTS-01` as a WARN naming `scripts/record-review.ts`.

## Quality Gate Results (Quick)
- touch_paths_declared: PASS
- schema_baseline: PASS (new doctor check only; no config or state schema change; `plugin-runtime.ts` keeps its exports)
