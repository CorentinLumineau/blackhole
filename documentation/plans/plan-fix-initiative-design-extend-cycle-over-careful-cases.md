---
type: plan
summary: "Fix two over-careful cycle-detection cases in initiative-design --extend"
status: archived
outcome: implemented
review_trigger: "on issue-close #3951"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3951"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #3951 — Fix Two Over-Careful Cases When `--extend` Looks for a Dependency Cycle

## Objective

Fix `extensionRound` (and `isStarted` / `designExtension` active-member accounting) in `scripts/lib/initiative-design.ts` so `--extend` cycle detection does not falsely exclude free issues as `would-cycle` in two cases:

1. A finished (`merged` / `closed`) or drain milestone contributes no issue-level edges (`fixed[i].members` is `[]` whenever `!delivers(m)`), so edges passing only through such milestones cannot exclude a free issue.
2. An issue whose `milestone_id` or `initiative` names another milestone (`leftMilestone`) is excluded from an open milestone's `live` members, `activeReserved` budget/path accounting, and `isStarted` check, so it adds no edges to the milestone that still lists it.

## Touch-Paths

- `scripts/lib/initiative-design.ts`
- `scripts/lib/initiative-design.test.ts`
- `documentation/INDEX.md`
- `documentation/plans/plan-fix-initiative-design-extend-cycle-over-careful-cases.md`
- Generated dist copies rebuilt via `bun run build` (`.cursor/scripts/lib/initiative-design.ts`, `plugins/blackhole/scripts/lib/initiative-design.ts`, `plugins/blackhole-claude/scripts/lib/initiative-design.ts`)

## Documentation Impact

- `docs_governance.enabled` is `true`; stages this carried plan under `documentation/plans/` and regenerates `documentation/INDEX.md`.

## Verification

- `bun test scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts`
- `bun run typecheck`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
