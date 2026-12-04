---
type: plan
summary: "Pin the batch integration base SHA at the merge gate and re-verify the remainder singly when a member drops out"
status: archived
outcome: implemented
review_trigger: "on issue-close #1957"
created: 2026-12-04
last_updated: 2026-12-04
related: [documentation/plans/plan-feat-merge-gate-one-verification-run-per-merge-batch-where-the-consumer-gate-all.md]
---

# Plan - Issue #1957

## Objective
Extend the batched merge verification (merge-gate.md § 9) so a green batch can never merge a combination that was not the one verified. Two rules, both pure logic in `settleBatch`:
1. **Pinned base.** The batch receipt records the integration base SHA (the `target_branch` tip the throwaway integration was built on). `settle` voids the green batch when the current `target_branch` tip differs from that SHA, or when either SHA is missing or not 40-hex (fail closed, same shape as the head guard). Void members go to `verify_singly`.
2. **Drop-out re-verifies.** When a member of a green batch is refused at the per-PR gates (steps 0-0.8, LGTM, step 4 automerge hold), the orchestrator re-calls `settle` with `dropped`; the dropped PR leaves the batch and the remainder is voided to `verify_singly`, never merged as an unverified subset.
Merge-gate § 9 documents both rules. Pareto: Gain 5, Effort 2, Priority 45 (>= 30). Size s.

Design choice: reuse the existing void path (`moved` heads -> `verify_singly`) with a list of void causes, rather than a new subcommand or a re-batch loop (V-KISS-01, V-INT-02). Strongest alternative: re-plan the remainder as a smaller batch after a drop-out (saves CI runs); rejected because it needs a new integration build plus a fresh base read mid-merge, and the per-PR fallback is already the documented, tested path. Note: members this batch already merged advance `target_branch`, so a mid-merge drop-out also trips the base check; the remainder then verifies singly, which is the intended conservative outcome.

## Touch-Paths
- `scripts/lib/merge-gate/batch-verify.ts`
- `scripts/lib/merge-gate/batch-verify.test.ts`
- `scripts/merge-batch.ts`
- `scripts/merge-batch.test.ts`
- `scripts/pr-sizing-docs-contract.test.ts`
- `src/references/merge-gate.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/merge-gate.md` § 9 (steps 2-3, Stale-verdict guard bullets) and the Edge cases table: document the pinned base SHA, the `--batch-base`/`--base-now`/`--dropped` settle flags and the drop-out rule.
- `documentation/INDEX.md`: the row for the staged durable plan is regenerated at carry time from the plan's `summary`; no hand edit.
- `ARCHITECTURE.md`, `DESIGN.md`: None — no structural or visual change.

## Task Steps
1. **Core: pinned base** in `batch-verify.ts`. Add to the `settleBatch` input `batch_base: string` (the base SHA the integration ran on) and `base_now: string` (the current `target_branch` tip, read right before the call). Compute `baseOk = isHeadSha(batch_base) && batch_base === base_now` (reuse `isHeadSha`). Add `base_sha: string | null` to `BatchSettlement` (the receipt: `batch_base` when 40-hex, else `null`), set on every return that follows member filtering. A green batch merges only when `moved.length === 0 && baseOk`; otherwise it takes the existing void branch, and the `cause` text names `base moved` (short SHAs) alongside any `head moved on #N`.
   - **AC**: `bun test scripts/lib/merge-gate/batch-verify.test.ts` (run by CI) has tests proving: (a) matching heads and `batch_base === base_now` merges all and `base_sha` equals the pinned SHA; (b) `base_now !== batch_base` with all heads matching gives `merge: []`, `verify_singly` = every member, and `reason` contains `base moved`; (c) an empty, abbreviated or uppercase `batch_base` or `base_now` voids the same way; (d) a red or pending batch is unchanged by the base values. Test (b) must fail against the current main implementation (red-before-green).
2. **Core: drop-out** in `batch-verify.ts`. Add optional `dropped?: number[]` to the `settleBatch` input. A dropped PR that is a member is removed before the `< 2` check and listed in `excluded` with reason `dropped at per-PR gate`; when at least one member was dropped, the batch verdict no longer covers the remainder, so it takes the void branch with cause `member dropped` plus the tagged PRs, even when heads and base match. A `dropped` PR that is not a member is ignored.
   - **AC**: tests prove: (a) three members, green batch, matching heads and base, `dropped: [2]` gives `merge: []`, `excluded` contains `{pr: 2, reason: 'dropped at per-PR gate'}`, `verify_singly` is `[1, 3]`, and `reason` contains `#2`; (b) with `singles` green and `single_heads` matching for 1 and 3, the same call returns `merge: [1, 3]` (the per-PR path still merges verified members); (c) `dropped: [9]` (non-member) leaves a green batch merging all; (d) dropping one of two members yields `merge: []`. Test (a) must fail against the current main implementation.
3. **CLI** in `merge-batch.ts`. `settle` gains required `--batch-base <sha>` and `--base-now <sha>` (validated with `isHeadSha`, usage error exit 2 otherwise, following the `heads` helper pattern) and optional `--dropped <json array of PR numbers>`; extend the `known` flags and the `USAGE` string. Pass them to `settleBatch`.
   - **AC**: `bun test scripts/merge-batch.test.ts` (run by CI) proves through `run()`: settle with equal base flags merges all and the JSON output carries `base_sha`; a differing `--base-now` gives `verify_singly` of all members; a non-40-hex `--batch-base` exits 2; omitting `--batch-base` exits 2; `--dropped '[2]'` gives `merge: []` and PR 2 in `excluded`.
4. **Update existing tests** to the new required inputs: in `batch-verify.test.ts` and `merge-batch.test.ts` thread one shared `base` constant (a `hex` value) through every existing `settleBatch`/`settle` call so prior behavior assertions stay unchanged.
   - **AC**: every pre-existing test case still asserts its original expectation (no assertion removed or loosened, V-TEST-10); the diff to those cases only adds base arguments.
5. **Docs** in `src/references/merge-gate.md` § 9: step 2 records the integration base SHA (the freshly fetched `origin/<target_branch>` tip the integration is built on) as the receipt; step 3 passes `--batch-base` (that receipt) and `--base-now` (the tip re-read right before the call) and adds a **Pinned base** bullet next to the Stale-verdict guard: a moved, missing or malformed base voids the green batch; add a **Drop-out** bullet: a member refused at steps 0-0.8, LGTM or the automerge hold is passed back as `--dropped`, the remainder goes to `verify_singly`, never merged as an unverified subset. Add two Edge cases rows (base moved; member dropped after green). Extend `pr-sizing-docs-contract.test.ts`'s § 9 block with `expect(body).toContain(...)` for `Pinned base`, `Drop-out` and `--dropped`.
   - **AC**: `grep -c` of each of `Pinned base`, `Drop-out`, `--batch-base`, `--base-now`, `--dropped` in `src/references/merge-gate.md` is >= 1; the docs-contract test passes in CI; § 9 names the rules without restating the settle logic (one SSOT: `batch-verify.ts`, V-DRY-01).
6. **Build outputs**: run `bun run build` to regenerate the dist trees; do not hand-edit them.
   - **AC**: `git status` after the build shows changes only under the Touch-Paths plus the generated trees; CI `verify` is green on the pushed head.

## Codebase Conventions
- Pure decision logic lives in `scripts/lib/merge-gate/batch-verify.ts`; `scripts/merge-batch.ts` is a thin CLI (JSON in, one JSON object out; exit 0 ok, 1 refused config, 2 usage). Extend `settleBatch`; add no sibling module (V-INT-02).
- SHA validation reuses the exported `isHeadSha` (40-hex lowercase); the CLI reuses its `jsonFlag`/`heads` helper shape and `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts`. Do not add a second SHA regex.
- Fail closed: missing, malformed or mismatched SHAs void the batch to `verify_singly`, never to `merge` (matches the existing stale-verdict guard).
- Tests: `bun:test`, one `describe` per lettered scenario, `hex()`/`cand()`/`heads()` helpers in `batch-verify.test.ts`; `call()` helper in `merge-batch.test.ts`. Comments carry invariants only, no issue numbers (V-DOC-06).
- Docs: § 9 is numbered steps plus bold-lead bullets; Edge cases is a two-column table. Authoring is in `src/references/`; dist trees are generated.
- Owner rule: no test runs locally; CI verifies the pushed head. Scout Check applies inside the diff.

## Quality Notes
- Touch-Paths declared (V-SCOPE-02). The CLI contract change (two new required settle flags) is specified above (V-API-01); the only caller is the orchestrator procedure in § 9, updated in the same PR.
- Priority = 5 * (11 - 2) = 45 >= 30.
