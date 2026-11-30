---
issue: #102
plan_base_commit: 80df52ea7ff6b6741b3828442e121a7ecc5bcf21
track: quick
---

# Plan - Issue #102

## Objective
Fix two misattributed "Re-route checkpoints" citations in
`src/references/recovery-protocol.md` (§6(d) and §8). Both currently point to
`queue-dag.md`, but the "Re-route checkpoints" table only exists in
`documentation/decisions/ADR-004-adaptive-phase-routing.md` (section
"Re-route checkpoints (single-pass, revalidated)", confirmed at line 78 of that
file). `queue-dag.md` has no such table (verified via grep — zero matches).
Leaving the citation as-is will mislead future implementers of #95/#96 who
follow the pointer expecting to find the checkpoint table in `queue-dag.md`.

## Touch-Paths
- `src/references/recovery-protocol.md`

## Exact Before/After

**Line 132** (§6(d), "Research/investigation artifact missing"):

Before:
```
downstream flags it feeds (`needs_design`, `plan_mode`, `security_review_required`,
per `queue-dag.md` "Re-route checkpoints") can be trusted. If the worktree/stash state
```

After:
```
downstream flags it feeds (`needs_design`, `plan_mode`, `security_review_required`,
per `documentation/decisions/ADR-004-adaptive-phase-routing.md` "Re-route checkpoints") can be trusted. If the worktree/stash state
```

**Line 171** (§8, "Route staleness check (ADR-004)"):

Before:
```
matches reality. This is a hard rule, not best-effort, mirroring the ADR's own
three synchronous re-route checkpoints (`queue-dag.md` "Re-route checkpoints" table)
but applied defensively on the recovery/resume path specifically, because recovery is
```

After:
```
matches reality. This is a hard rule, not best-effort, mirroring the ADR's own
three synchronous re-route checkpoints (`documentation/decisions/ADR-004-adaptive-phase-routing.md` "Re-route checkpoints" table)
but applied defensively on the recovery/resume path specifically, because recovery is
```

Only the citation target (`queue-dag.md` → `documentation/decisions/ADR-004-adaptive-phase-routing.md`) changes in both cases — no other wording, punctuation, or structure is touched. This is consistent with the file's own header (line 5), which already correctly attributes §8 and the §6(d) interrupted-state rule to ADR-004.

## Task Breakdown
- [ ] Replace both misattributed `queue-dag.md` "Re-route checkpoints" citations in `src/references/recovery-protocol.md` (lines 132 and 171) with `documentation/decisions/ADR-004-adaptive-phase-routing.md`, exactly as shown above. Verify no other `queue-dag.md` citation in the file references "Re-route checkpoints" (only these two occurrences exist per grep).

## Sprint Contract
Done when both citations in `src/references/recovery-protocol.md` point to
`documentation/decisions/ADR-004-adaptive-phase-routing.md` instead of
`queue-dag.md`, no other text in the file changed, and `grep -n "queue-dag.md.*Re-route checkpoints" src/references/recovery-protocol.md` returns no matches.
