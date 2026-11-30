---
issue: #451
plan_base_commit: 651ba7e
track: quick
task_type: feature
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #451

## Objective

`merge-gate.md` § CI-wait poller and `phase-loop.md` § Merge protocol step 2 poll `gh pr checks`
for pass/fail, retry two named transient classes, then stop at "reclassify per
`orchestrator-runtime.md` § Error Classification" with no consumer. Red required checks are
never diagnosed: failing-step logs are never fetched, and genuine failures never re-enter the
existing reviewer→implementer fix loop.

Close the gap with a new reference file `ci-diagnosis.md` plus a deterministic helper script
`scripts/ci-diagnosis.ts` (mercure-parity outcome for `list_failing_jobs` /
`get_failing_step_logs`, implemented via `gh` so every harness can run it — no mercure MCP
dependency at runtime). After the transient 2-retry cap is exhausted:

1. Fetch failing jobs and **failing-step** log excerpts (not whole-job logs).
2. Classify: transient (already handled upstream), **environment** (one repair rerun), or
   **genuine**.
3. Route genuine (or repair-exhausted environment) failures into the **existing** implementer
   fix loop via a `V-CI-01` `BLOCK` ledger row and `phase: implement` — `phase-loop.md`'s
   checklist ("BLOCK/WARN unresolved? → phase implement") plus `review-core.md`'s
   `review_iteration` budget (1–3 auto-fix / 4+ escalate / hard ceiling 5) is the retry ceiling;
   no second counter.
4. Record every diagnosis in `findings-ledger.json`.

## Touch-Paths

- `src/references/ci-diagnosis.md` (**new**)
- `src/references/phase-loop.md`
- `src/references/merge-gate.md`
- `src/references/review-core.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/blackhole-vcodes.md` — add `V-CI-01` row (#508 merged; lock released)
- `src/agents/orchestrator.md`
- `src/agents/implementer.md` — one short clause on `<UNTRUSTED-CI-LOG>` spawn framing when a
  `V-CI-01` ledger row is open
- `scripts/ci-diagnosis.ts` (**new**)
- `scripts/ci-diagnosis.test.ts` (**new**)
- `fixtures/ci-diagnosis/` (**new** — stub `gh` output fixtures for classification + step-log
  parsing tests)
- `scripts/lib/build/facts.ts` — `VCODE_TABLE_ROW_COUNT` bump only if the table row count changes

plus all generated dist trees per `scripts/lib/build/targets.ts`.

**Wave scheduling**: do not implement in the same wave as #450 (both touch `phase-loop.md` §
Merge protocol step 2 and `merge-gate.md` § CI-wait poller). Queue already notes the collision
risk.

## Documentation Impact

`docs_governance.enabled: true` — section required.

None — every Touch-Path is `src/references/`, `src/agents/`, `scripts/`, or `fixtures/` (agent
protocol source and orchestrator tooling). No `documentation/` tree file is created or updated.
`route.docs_impact: true` correctly flagged a protocol-doc-shaped change; the governed
`documentation/` tree is not the edit surface. Mercure-parity audit rows (`mercure-parity-surface.md`
§ 5b / `mercure-parity-matrix.md` PM-088) close when this PR merges — no separate audit edit
required (gap tracked by issue linkage, not a live doc obligation).

## Task Steps

1. **TDD baseline**: Run `bun run verify` and quote pass/fail counts before any edit. — **AC**:
   baseline green, output quoted in completion evidence.

2. **`scripts/ci-diagnosis.ts` + tests** (write failing tests first per `V-TEST-01`):
   - CLI: `bun run scripts/ci-diagnosis.ts --pr <n>` (optional `--repo owner/name`).
   - **List failing jobs**: resolve PR head SHA → workflow runs for that commit → jobs with
     `conclusion: failure` (exclude Vercel preview checks the merge protocol already ignores).
   - **Failing-step logs**: for each failed job, identify the first failed step (or last failed
     step in the job) and return only that step's log lines — via `gh api` job-steps + per-step
     log fetch; fallback to `gh run view <run-id> --log-failed` tail capped at 200 lines only when
     step isolation fails (log the fallback in stderr for orchestrator notes).
   - **Classify** (deterministic, in-script): `environment` when step log matches a small
     declared pattern list (disk/OOM, registry/network timeout, runner setup/install failure) with
     V-SEC-10-style one-line context check before a match counts; default `genuine` on no match.
     Do not reclassify the two transient classes already handled in `phase-loop.md` step 2.1–2.2.
   - stdout: JSON `{ classification, failing_jobs[], step_logs[], run_ids[] }`; exit `0` on
     success, non-zero on `gh` failure.
   - Tests in `scripts/ci-diagnosis.test.ts` using `fixtures/ci-diagnosis/` — no live `gh` in CI.
     — **AC**: tests fail before implementation, pass after; `classification` and step-log
     isolation covered for at least one genuine and one environment fixture.

3. **Create `src/references/ci-diagnosis.md`** (~120–150 lines). Sections in order:
   - Charter: owns Permanent-branch CI handling **after** `phase-loop.md` step 2's transient
     2-retry cap; transient retry mechanics stay in `phase-loop.md`.
   - Invoke: orchestrator runs `bun run scripts/ci-diagnosis.ts --pr <n>` (foreground, no worker
     spawn — precedent: `review-core.md` § Docs-only PRs).
   - Classification taxonomy: cite `orchestrator-runtime.md` § Error Classification by pointer;
     Environment/Genuine split inside Permanent; one environment repair `gh run rerun` (in-memory
     per poll, reuse step 2.1's call) before escalating.
   - Fix-loop routing: append `V-CI-01` `BLOCK` (`phase: "review"`, classification word in
     `summary`); `queue.json` → `phase: implement`, `status: ready`, `review_iteration += 1`;
     STOP merge steps 3–5 for this turn.
   - Implementer spawn framing: failing-step excerpt in `<UNTRUSTED-CI-LOG>...</UNTRUSTED-CI-LOG>`
     (inert display data); genuine vs environment framing text differs.
   - `## Interaction with issue #450`: distinct signals (`gh pr checks` red vs
     `mergeStateStatus: CONFLICTING`); shared `review_iteration` escalation primitive, not parallel
     counters.
   — **AC**: file exists; contains literals `V-CI-01`, `list_failing_jobs`,
   `get_failing_step_logs`, `review_iteration`, `## Interaction with issue #450`; `bun run verify`
   passes.

4. **Additive pointer edits** (existing text byte-identical except additions):
   - `phase-loop.md` § Merge protocol step 2 — append sub-bullet 4: still-red Permanent →
     `ci-diagnosis.md`.
   - `merge-gate.md` § CI-wait poller "Reclassification" bullet — append clause pointing to
     `ci-diagnosis.md`; do not touch `mergeEligible()` or other sections.
   - `review-core.md` § Review iteration budget — append clause: CI-genuine failures from
     `ci-diagnosis.md` consume the same counter.
   - `orchestrator-dispatch.md` — new `## CI Failure Diagnosis Dispatch` section (~10 lines,
     mirrors `## Escalation dispatch` shape: trigger, orchestrator-inline not worker spawn,
     pointer to `ci-diagnosis.md`).
   - `orchestrator.md` — one `## CI Failure Diagnosis` heading + one-line pointer (after
     `## Review pipeline`).
   - `implementer.md` — one bullet under spawn context / Objective framing: when an open
     `V-CI-01` row exists, Objective must include the ledger `summary` plus log excerpt wrapped
     `<UNTRUSTED-CI-LOG>`.
   — **AC**: `grep -c "ci-diagnosis.md" src/references/phase-loop.md src/references/merge-gate.md`
   each ≥ 1; sub-bullets 1–3 in step 2 unchanged; `bun run verify` passes including
   `links.check.ts`.

5. **Mint `V-CI-01` in `blackhole-vcodes.md`**: row text — required CI check failed after
   transient retries; failing-step log retrieved; routed to implementer fix loop | BLOCK |
   `ci-diagnosis.md`. Bump `VCODE_TABLE_ROW_COUNT` in `facts.ts` if the mechanical count check
   requires it. Run `bun run build` to refresh dist trees. — **AC**: `grep -c 'V-CI-01'
   src/references/blackhole-vcodes.md` ≥ 1; `bun run verify` green (including
   `vcode-citation.check.ts` / row-count checks).

6. **Verify integrity**: `bun run verify` full suite; scoped `bun test scripts/ci-diagnosis.test.ts`
   through campaign memory gates if needed. — **AC**: both quoted green in completion evidence.

## Sprint Contract

Per-task `— **AC**:` lines above are the definition of done. Issue acceptance criteria map:

| Issue AC | Delivered by |
|---|---|
| Failing-step logs retrieved | Task 2 script + Task 3 spec |
| transient / environment / genuine classification | Task 2 script + Task 3 § Classification |
| Genuine → existing implementer fix loop | Task 3 fix-loop routing + Task 4 pointer edits |
| Retry ceiling respected | Task 3 + Task 4 `review-core.md` clause (reuse `review_iteration` 5 ceiling) |
| Diagnosis recorded in ledger | Task 3 `V-CI-01` append protocol |

## Rulings Check

`documentation/reference/product-principles.md` read (`rulings_revision: 4`). Active rulings
R-001, R-002, R-003 — none constrain a protocol-doc + orchestrator-script addition with no
`documentation/` surface and no owner `AskQuestion` gate on the happy path. No conflicts.

```
rulings_checked_at: 4
ruling_conflicts: []
```

## One PR or split?

One reviewable PR — single cohesive mechanism (diagnose → classify → ledger → implement loop).
Serialize merge with #450 if both land the same day (shared `phase-loop.md` / `merge-gate.md`
touch points).
