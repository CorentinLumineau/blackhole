---
issue: 1662
plan_base_commit: 7532049e5fb9d68a04534d7c415c21a3767e6187
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
package_root: null
---

# Plan - Issue #1662

## Objective
`carryManifest` must refuse a carry target whose real (symlink-resolved) path leaves the allowlist. Today `isWithinRoot` (scripts/lib/carry-staged-artifacts.ts:297) resolves symlinks only to test containment inside the repo, and `isCarryTargetAllowed` (carry-target-allowlist.ts:44) judges the raw string. So `documentation` -> `.github` (or `<pkg>/documentation` -> `hooks`) is inside the repo, passes both gates, and `writeCarryTarget` writes through the link into a protected tree. Root cause (V-FIX-01): the two gates judge different notions of one path (string vs real path); the fix makes the allowlist run on the real relative path too. Pareto: Gain 7, Effort 3, Priority 56.

## Touch-Paths
- `scripts/lib/carry-staged-artifacts.ts`
- `scripts/lib/carry-staged-artifacts.test.ts`

(`carry-target-allowlist.ts` is untouched: its predicate is reused on the real relative path, V-INT-02. No build source under `src/**`, so no generated mirror. Do not raise the implementer 11,300 or reviewer 14,000 token ceilings.)

## Documentation Impact
None - internal hardening of an existing refusal path; no public contract or doc changes.

## Task Steps
1. **Tests first** in `carry-staged-artifacts.test.ts`, new `describe('carryManifest - symlinked carry targets')` using the existing `withRoots` fixture (real temp repo, real `fs.symlinkSync`, no mocks). Run the file and show each new test FAILING (the write lands in the protected dir) before step 2.
   - **AC1**: root `documentation` is a symlink to `<repo>/.github`; a `new_file` entry targeting `documentation/x.md` yields `skipped` with a reason naming the symlink/real path, `carried` empty, and `.github/x.md` does not exist.
   - **AC2**: same with `--package-root` `pkg`: `pkg/documentation` -> `<repo>/hooks`; entry `pkg/documentation/x.md` is skipped, `hooks/x.md` absent.
   - **AC3**: a symlink FILE `documentation/y.md` -> `../package.json` is skipped and `package.json` bytes are unchanged; likewise a dangling symlink `documentation/z.md` -> `../.github/z.md` is skipped (target not created).
   - **AC4** (unchanged behaviour): non-symlink targets under `documentation/**`, `ARCHITECTURE.md` and `pkg/documentation/**` still carry; an OS tmpdir that is itself a symlink (repoRoot reached via a symlinked parent) still carries; the existing suites (containment, allowlist, two-root) pass unmodified.
2. **Implement** in `carry-staged-artifacts.ts`: add a helper `realTargetRelative(targetAbs, repoRoot)` next to `resolveExistingAncestor`. It walks up from `targetAbs` with `fs.lstatSync`; if a component exists and is a symlink whose `fs.realpathSync` throws (dangling), return null (refuse). Otherwise take `resolveExistingAncestor` of the deepest existing ancestor, re-append the not-yet-existing tail, and return the path relative to `realpathSync(repoRoot)` as posix. In the loop, after the allowlist check, skip the entry when the helper returns null, or when `isCarryTargetAllowed(realRel, opts.packageRoot)` is false, or when `realRel` starts with a protected prefix (`.git`, `.github`, `package.json`, `hooks`; defence in depth, same constant list reused if one exists). The reason string names the manifest `target_path` and the resolved real path and says "resolves through a symlink outside the carry allowlist". Entry-scoped skip, same as the existing gates (never throws, rest of manifest carries).
   Decision: re-check the real path against the allowlist, rather than blanket-refusing any symlinked ancestor. It is the narrower change, keeps the benign case (symlink to another allowed location) working, and a symlinked doc dir pointing at another allowed dir is rare. Alternative (refuse any in-repo symlink ancestor) is simpler but would break a tmpdir-style legit layout; rejected unless the owner prefers it.
3. Run only the changed test file via `with-test-lock` after `free -m` MemAvailable >= 2500 MB. CI runs the rest.

## Acceptance Criteria (machine-verifiable)
- AC1-AC4 above are the tests; each new test is red on base commit and green after step 2 (evidence quoted from the focused run).
- Sweep AC: grep `scripts/lib/carry-staged-artifacts.ts` for `writeCarryTarget(` shows a single call site, reached only after the new real-path gate (scope: that file; no exemptions).

## Threat screen (STRIDE-lite)
Auth/authz: no. User data: no. New/modified endpoint: no. Passed; this change closes a Tampering/Elevation path (write into `.github`/hooks executed by CI or the campaign) and is covered by `security_review_required`.

## Data-structure citations
No new data-structure assertions.
