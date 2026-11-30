---
issue: "#760"
type: design
status: approved
approver: orchestrator (autonomy.mode full)
approved_at: 2026-09-02
---

# Design ruling — #760 carry-staged-artifacts two-root resolution

## Ruling

**Approved: Option A — an optional `--staging-root` flag defaulting to `--repo-root`.**
Decided under `autonomy.mode: full`. Owner is reported to, not asked.

## The defect, restated precisely

`carryManifest(manifest, repoRoot)` (`scripts/lib/carry-staged-artifacts.ts:208-209`) joins
**both** sides against one root:

```ts
const stagedAbs = path.join(repoRoot, entry.staged_path);
const targetAbs = path.join(repoRoot, entry.target_path);
```

The two paths do not live under the same root and cannot:

- `staged_path` is under `.blackhole/`, which is **gitignored** (`.gitignore:2`), so it exists
  only in the main clone and never in a worktree.
- `target_path` is under `documentation/` (or `ARCHITECTURE.md`), which must be written **in the
  worktree**, because that is where the PR branch is checked out.

## Severity is higher than the issue records — it fails silently

`implementer.md:385` specifies the invocation as:

```
--manifest .blackhole/staged/<issue>/manifest.json --repo-root <worktree abs path>
```

`--manifest` is **relative**, so it resolves against the process CWD. Run from the worktree — which
is where an implementer works — that path does not exist. `loadManifest` returns `null`, and the
CLI's `manifest === null` branch prints `[]` and exits **0**.

Absent-manifest-is-a-no-op is correct behaviour for an issue that staged nothing. Here it silently
swallows an issue that staged plenty. The failure mode is not an error an implementer would notice;
it is a clean exit that reports "nothing to carry". That is the exact `V-AUTO-02` (BLOCK) condition
— declared artifact never carried — arrived at through the mechanism built to prevent it.

Empirically: **3 of 3** artifact promotions this turn (#716, #708, #736) required manually copying
`.blackhole/staged/<issue>/` into the worktree first. This is not an occasional edge; it is a
standing tax on every promotion.

## Options weighed

| Option | Verdict |
|---|---|
| **A. Optional `--staging-root`, default `--repo-root`** | **Chosen.** Two roots is the honest model — the function genuinely reads from one tree and writes to another. Backward compatible by construction. |
| B. Make `staged_path` absolute in the manifest | Rejected. `blackhole-state.md` § Staging documents `staged_path` as repo-relative, and `staging-schema.check.ts` enforces it. Changing it is a schema break across two producers (`planner`, `investigator`) to avoid one parameter. |
| C. Keep the manual pre-copy (status quo) | Rejected. It is the workaround, undocumented in `implementer.md`, and its omission fails silently. Three consecutive promotions needed a human to remember it. |

The strongest case for B — one path shape, no second root to thread — is real, and worth stating
rather than dismissing: it removes the parameter entirely. It loses on blast radius, not on
elegance. The manifest is a contract between three agents and a verify check; the function
signature is a contract between one CLI and its tests.

## Design

1. `carryManifest(manifest, repoRoot, opts)` gains `opts.stagingRoot?: string`, defaulting to
   `repoRoot`. Only `stagedAbs` uses it; `targetAbs` keeps `repoRoot`.
2. CLI gains `--staging-root <path>`, optional, defaulting to the `--repo-root` value.
3. `implementer.md` § Carry Staged Artifacts' invocation line passes an **absolute** manifest path
   and an explicit `--staging-root <main clone absolute path>`, matching the absolute-path
   convention `blackhole-state.md` § Staging already mandates for spawn-time path passing.
4. When `stagedAbs` does not exist, fail with a message naming **both** roots and the entry index —
   never a bare ENOENT, and never a silent skip.

## Why the default matters

Both existing call sites (`scripts/carry-staged-artifacts.ts:41`, and the tests at
`carry-staged-artifacts.test.ts:252,263`) pass a single root where staging and target genuinely do
share a tree. Defaulting `stagingRoot` to `repoRoot` keeps every one of them correct with **zero
edits** — the change is additive, and the tests continue to exercise the same-root path as a real
supported case rather than as legacy.

## Coordination constraint

`#752` touches the same module (containment check). **Do not dispatch #760 and #752 in the same
wave** — carried forward from the issue's own filing note, still binding.

## Residual scope note

This ruling does not widen `V-AUTO-02` detection. The reviewer audit already compares the manifest
against the PR; what changes is that the carry-step stops silently producing an empty carry for a
non-empty manifest. Whether the CLI should exit non-zero on "manifest resolved but zero entries
carried" is a separate question and deliberately left to the plan.
