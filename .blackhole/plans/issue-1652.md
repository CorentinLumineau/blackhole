---
issue: #1652
plan_base_commit: 1560f68bb1009a6afc983c016e8ba4036616cbcd
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
package_root: null
---

# Plan - Issue #1652

## Objective
Remove the zero-byte `.blackhole/staged/<N>/manifest.json` hazard: every producer writes the manifest through one atomic, validating script (`.tmp` then `mv`), and a zero-byte or unparseable manifest blocks the implementer instead of being skipped.

## Root cause
- Every manifest producer (`planner` Step 4 and Step 7, `04-design-track.md` §4.8, `investigator`) is prose that tells an agent to append an entry by ad-hoc shell. No script owns the write. An agent that redirects (`>`) before the `.tmp` + `mv`, or whose `jq` program fails after the redirect truncated the target, leaves a 0-byte manifest. This is the same failure class as the `queue.json` incident in `blackhole-state.md` § Write protocol.
- The reader side already throws on a zero-byte manifest (`loadManifest`, exit 1). But `src/references/gates/10-carry-staged-artifacts.md` tells the implementer, on exit 1, to log a finding and "skip the carry for this issue this run". That skip is the observed symptom: V-AUTO-02 then fires at review.

## Touch-Paths
- `scripts/stage-manifest.ts` (new CLI: `append`)
- `scripts/lib/stage-manifest.ts` (new: pure `appendManifestEntry`, atomic write)
- `scripts/lib/stage-manifest.test.ts`, `scripts/stage-manifest.test.ts` (new)
- `scripts/lib/carry-staged-artifacts.ts` (loadManifest message only, if needed)
- `scripts/carry-staged-artifacts.test.ts` (extend)
- `src/agents/planner.md`, `src/agents/investigator.md`, `src/references/planner-tracks/04-design-track.md`, `src/references/gates/10-carry-staged-artifacts.md`, `src/references/blackhole-state.md` (prose: call the script; exit 1 blocks)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (one `bun run build`, through with-test-lock)

## Documentation Impact
`blackhole-state.md` § Write protocol extension and `gates/10-carry-staged-artifacts.md` (edited above). No other companion docs.

## Task Steps (tests first)
1. **Red tests** in `scripts/lib/stage-manifest.test.ts`:
   - **AC**: `appendManifestEntry` on an absent manifest creates `{issue, updated_at, entries:[entry]}`; on an existing one appends and bumps `updated_at`, leaving other entries untouched.
   - **AC**: never leaves a zero-byte or partial file: when serialization or validation of the new entry throws, the live manifest bytes are unchanged and no `manifest.json.tmp` remains.
   - **AC**: an existing zero-byte or unparseable manifest is refused with an error naming the path (never silently overwritten, since that would drop prior producers' entries).
   - **AC**: an entry missing a required field or with an out-of-enum `target_kind` is refused (reuse `validateEntries` from `scripts/lib/carry-staged-artifacts.ts`, V-INT-02).
2. **Red test** in `scripts/stage-manifest.test.ts`: the CLI `append --manifest <p> --entry-json <json>` exits 0 on success and 1 with stderr naming the path on each refusal above.
3. **Red test** in `scripts/carry-staged-artifacts.test.ts`: **AC**: a zero-byte manifest exits 1 and stderr states "staging write failed; do not skip the carry" (pins the loud, actionable message; existing tests already pin exit 1).
4. **Implement** `scripts/lib/stage-manifest.ts` using the `<file>.tmp` + `renameSync` pattern (as `scripts/lib/fs.ts`), validating the candidate with `loadManifest` shape rules before the rename. The CLI is a thin wrapper using `parseFlags`/`requireFlag` from `scripts/lib/argv-flags.ts`. Adjust the `loadManifest` message for step 3.
5. **Prose**: replace the four "append to manifest.json" instructions with `bun run --cwd <abs repo-root> scripts/stage-manifest.ts append ...` (ADR-003, V-PROSE-01). Keep the post-write on-disk confirmation. In `gates/10-carry-staged-artifacts.md`, change the exit-1 rule from "skip the carry this run" to "stop: return `status: blocked`, log the `kind: bug` row, do not open the PR as carried". In `blackhole-state.md` § Write protocol extension, name the script as the sole manifest writer.
6. **Verify (CI-first)**: locally run only the three changed test files through `with-test-lock` after the MemAvailable gate; one `bun run build` for the mirrors; push and read CI.

## Execution Strategy & Stop Conditions
- If the build shows a content-gate budget breach (`V-CONTENTGATE-01`) for `planner.md`, then revert the prose growth and shorten the replaced text instead.
- If `validateEntries` cannot be imported without a cycle, then stop and move the shared constant to the new lib rather than duplicate it.

## Scout Check
Check the lines touched in `gates/10-carry-staged-artifacts.md` for stale issue-number archaeology (V-DOC-06 applies to source, not this prose).

## Pareto
Gain 6, Effort 3, Priority 48 (>= 30).
