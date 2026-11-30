---
type: plan
summary: "Decide rung 1 transcript glob form for orchestrator recovery: keep named agent-a<name> glob, clarify id form"
status: current
review_trigger: "on issue-close #1466"
created: 2026-11-29
last_updated: 2026-11-29
issue: 1466
---

# Plan - Issue #1466

## Objective
Settle which transcript glob form `src/references/orchestrator-runtime.md` Recovery ladder rung 1 documents (named `agent-a<name>-*.jsonl` vs id `agent-<agent id>.jsonl`), then make the three docs that carry the glob agree. The issue is an explicit owner decision with no owner comment yet, so this plan carries the recommended default and one `[NEEDS CLARIFICATION]` marker; Tasks 1-2 apply only if the owner confirms the default (or picks the alternative, in which case Task 1's text changes, the touch-paths do not).

Pareto: Gain 2, Effort 1, Priority = 2 x 10 = 20, below 30. The issue's own label is the same 20 ("kept rescore"). Recommend the orchestrator treat this as low ROI: either fold the one-paragraph decision into the next edit of `orchestrator-runtime.md`, or archive. Planning continues because the router already routed `plan_mode: quick` and the plan is small.

Evidence (read on origin/main 9ddde441):
- `orchestrator-runtime.md:113-114` rung 1 globs `subagents/agent-a<name>-*.jsonl`; the same paragraph (lines 119-124) already documents the id form `subagents/agent-<task id>.jsonl` for Claude desktop, reached through the `tasks/<task id>.output` symlink.
- Same named form appears in `recovery-protocol.md:292,294` (§10.2 path 3 and its undocumented-internal caveat) and `orchestrator-delegation.md:90,107`.
- The only code that reads these filenames, `scripts/lib/worker-context-report.ts:34-35,139`, matches the named form (`NAMED = /^agent-a(.+)-[0-9a-f]{16}\.jsonl$/`, unnamed `agent-a<17 hex>`), so the id form is already understood as "unnamed spawn".
- The orchestrator knows a worker's spawn `name` before it runs (`orchestrator-delegation.md` § Worker spawn model, deterministic name); it learns an agent id only if the spawn call returned one, which is exactly the dropped-return case rung 1 exists for.

Recommended decision: keep the named glob as rung 1's primary form for every harness, keep the desktop `tasks/<task id>.output` path as the documented desktop variant, and state in one sentence that the id form `agent-<agent id>.jsonl` is the same file only when the spawn was unnamed or via the desktop symlink, so it is not a second glob to try. Why: the id is not derivable from anything the orchestrator holds when a return is lost, the name is; replacing the form would break the warm-resume check and worker-context-report which both key on the name.

Strongest case for the alternative (id form for every harness): one form to document, and it matches the desktop symlink target. Rejected because it needs a value the orchestrator may not have and loses the deterministic mapping from role+issue to file. If a harness ever emits only id-named files, the right fix is the file-a-fast-follow path `recovery-protocol.md:294` already prescribes.

[NEEDS CLARIFICATION: owner picks rung 1's documented glob form. Proposed: keep `agent-a<name>-*.jsonl`, add the one-sentence id-form clarification. Alternative: switch to `agent-<agent id>.jsonl` for every harness (also edits recovery-protocol.md:292 and orchestrator-delegation.md:90,107, and needs worker-context-report's NAMED pattern reviewed).]

Second item in the issue (trailing non-empty example object still wins over the real return, left open by #1464): out of scope for this docs decision. It is a code behaviour of `--recover-transcript`; this plan files no change and recommends the orchestrator open a separate `kind/bug` issue if the owner wants it (no gh writes here).

## Touch-Paths
- `src/references/orchestrator-runtime.md` (rung 1 paragraph, lines 113-124; build source)
- `src/references/recovery-protocol.md` (only if the owner picks the id form: lines 292, 294)
- `src/references/orchestrator-delegation.md` (only if the owner picks the id form: lines 90, 107)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/plans/plan-docs-decide-the-documented-rung-1-transcript-glob-form-follow-up-of-1459-item-4.md` (staged durable plan copy; carried, not hand-written)

No owner-gated paths: this repo has no `contributor-contract.json`; nothing under `.github/workflows/**`, `.blackhole/queue.json` or `.blackhole/findings-ledger.json` is touched. The owner decision itself is the gate.

## Documentation Impact
`src/references/*.md` are the docs. No ADR, `ARCHITECTURE.md` or `documentation/decisions/INDEX.md` change: the decision is a wording clarification, not a design change. The decision record is the issue comment plus the PR body.

## Codebase Conventions
- Build sources under `src/` compile to every target tree; edit `src/` only, then `bun run build` twice (second run leaves no diff), then `bun run verify`. Never hand-edit generated trees.
- Comment discipline: state the rationale once (in `recovery-protocol.md` §10.2 caveat, the existing canonical home) and reference it from `orchestrator-runtime.md`; no issue numbers in prose.
- Run the memory-floor check (free+inactive+speculative pages x 16384 >= 2.5 GB) before the build.

## Task Steps
1. Owner confirms the glob form (the marker above). Without an answer, the implementer applies the recommended default.
   **AC**: the PR body quotes the owner's decision, or states "default applied, no owner reply" verbatim.
2. Default path: in `src/references/orchestrator-runtime.md` rung 1, add one sentence after the desktop clause saying the id-named file `agent-<agent id>.jsonl` is the same transcript as the named one for an unnamed spawn and as the desktop symlink target, not an additional glob.
   **AC**: `grep -c 'agent-a<name>-\*\.jsonl' src/references/orchestrator-runtime.md` is still 1 and `grep -n 'agent-<agent id>' src/references/orchestrator-runtime.md` returns exactly one line inside the rung 1 paragraph.
3. Alternative path only: rewrite rung 1's glob to the id form in all three files and re-check `NAMED` in `scripts/lib/worker-context-report.ts`.
   **AC**: `grep -rn 'agent-a<name>' src/references` returns nothing (scope `src/references/`, no exemptions) and `bun test scripts/lib/worker-context-report` passes.
4. Rebuild and verify.
   **AC**: `bun run build` run twice leaves `git status --porcelain` identical after the second run; `bun run verify` exits 0.

## Quality Gate Results (Quick track, advisory)
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- ADVISORY: Pareto priority 20 is below 30; recommend `low_roi` archival or folding into the next edit of `orchestrator-runtime.md`.
