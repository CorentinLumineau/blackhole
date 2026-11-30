---
issue: #265
plan_base_commit: c5adeab
track: skip
route:
  plan_mode: skip
  task_type: refactor
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 95
---

# Plan - Issue #265

## Objective

Rename the misleadingly Gemini-scoped `runGeminiBuild()` helper in
`scripts/checks/build.check.ts` to a platform-neutral name — it now backs BOTH the Gemini
distribution check and the new `V-CLAUDE-DIST-01` Claude distribution check (added in PR #264).
Pure naming clarity — ZERO behavior change. Discovery finding from PR #264 review
(ledger `F-00021`, `V-PARETO-02`, Priority 36).

## Touch-Paths

- `scripts/checks/build.check.ts`   (the ONLY file — `runGeminiBuild` is a non-exported local `const`; grep confirms no references outside this file)

## Exact change

- Rename the `const runGeminiBuild` definition (L41) to `runFullBuildOnce`.
- Update all 5 call sites (L52, L101, L128, L142, L352) and the comment at L115 that names it.
- No signature/behavior change — the function body (runs `bun run build` once, returns `{ok, output}`) is untouched.

## Verification

- `bun run verify` passes (27/27 — unchanged count; this is a rename, not a new check).
- `bun test` passes (no test references `runGeminiBuild` by name — grep-confirmed only in build.check.ts; but run the suite to be sure).
- `grep -rn "runGeminiBuild" scripts/` returns ZERO matches after the rename.

## Rollback

Revert the single-file rename on the `blackhole/issue-265` branch.
