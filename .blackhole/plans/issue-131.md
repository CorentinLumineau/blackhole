---
issue: #131
plan_base_commit: 8e41f7e
track: quick
---

# Plan - Issue #131

## Objective
`src/references/queue-dag.md`'s **Consumer status** paragraph (lines 81-88) still describes
`needs_research`, `needs_investigation`, and `security_review_required` as
"documented-but-unactioned flags ... not yet implemented" (citing #96/#98). Both have since
landed:
- #96 → PR #125 (`investigator` agent, evidence-gathering, ADR-004 step 6) — merged
- #98 → PR #124 (security-mode review trigger + skip-PR compensating control, ADR-004 step 8) — merged

Verified wiring exists in the current source tree confirming these are now actioned, not
"documented-but-unactioned":
- `src/references/phase-handle.md:66-69` — spawn condition reads `route.needs_research` /
  `route.needs_investigation` to dispatch the `investigator` agent's `research`/`investigate`
  sub-modes.
- `src/references/review-core.md:72` and `src/references/phase-review.md:10` — review phase reads
  `route.security_review_required` to enrich the reviewer prompt with security-mode audit.

Update the paragraph to state these three flags are now consumed (mirroring the existing
`plan_mode`/`needs_split`/`needs_design` clause's "now read by ... (#93)" phrasing), replacing the
stale "not yet implemented" claim. Do not touch the adjacent `router` agent clause (lines 85-88,
`#95`/PR #118) — that text is already accurate/up to date and out of scope for this issue.

This is a documentation-only correction; no code, schema, or behavior changes.

## Touch-Paths
- `src/references/queue-dag.md`

## Task Breakdown
- [ ] **TDD Baseline Verification**: N/A for a doc-only change — instead, run `bun run verify`
      once before editing to confirm it is currently green (baseline).
- [ ] **Implement Minimal Logic**: Edit the **Consumer status** paragraph in
      `src/references/queue-dag.md` (currently lines 81-88) so that `needs_research`,
      `needs_investigation`, and `security_review_required` are described as now consumed
      (citing #96/PR #125 and #98/PR #124 as merged), instead of "documented-but-unactioned ...
      not yet implemented". Keep the sentence about the `router` agent / `#95` / PR #118
      unchanged — it already reflects current reality. Restricted strictly to this one file/
      paragraph; no other touch-paths.
- [ ] **Regenerate build outputs**: Run `bun run build` so the derived copies
      (`.claude/skills/blackhole/references/queue-dag.md`, `skills/blackhole/references/queue-dag.md`,
      `.agents/build/skills/blackhole/references/queue-dag.md`, `codex-skills/...`, `.cursor/...`,
      `plugins/...`) pick up the corrected paragraph. Do not hand-edit the generated copies.
- [ ] **Verify Integrity**: Run `bun run verify` and confirm it is green (matches the issue's
      acceptance criteria: "bun run build && bun run verify green").

## Sprint Contract
Done when:
- `src/references/queue-dag.md`'s Consumer status paragraph no longer claims #96/#98 are
  "not yet implemented"; it accurately states both landed (PR #125, PR #124) and that
  `needs_research`/`needs_investigation`/`security_review_required` are now consumed by
  `phase-handle.md` (investigator dispatch) and `review-core.md`/`phase-review.md`
  (security-mode review trigger) respectively.
- `bun run build && bun run verify` both pass.
- Only `src/references/queue-dag.md` and its generated build-output mirrors changed — no other
  files touched (V-SCOPE-02).
- PR description includes `Closes #131` (V-GIT-01).
