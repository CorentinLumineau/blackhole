---
type: plan
summary: "[Kaizen] Accept valid plan/design critic returns in resume-signal workerArtifactsSatisfyGate"
status: archived
outcome: implemented
review_trigger: "on issue-close #4006"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4006"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan: Accept valid plan/design critic returns in `resume-signal` `workerArtifactsSatisfyGate`

## Objective

Fix `workerArtifactsSatisfyGate` in `scripts/lib/resume-signal/barrier.ts` so valid plan critic and design critic returns emitted under `planner` / `blackhole:planner` satisfy the stale-barrier resume gate instead of being rejected by `validateWorker` alone.

Reuse the single `returnErrors` helper from `scripts/validate-worker-json.ts` rather than duplicating the planner critic dispatch logic.

## Touch-Paths

- `scripts/validate-worker-json.ts` — export `returnErrors`
- `scripts/lib/resume-signal/barrier.ts` — import and call `returnErrors(validateWorker, role, workerJson)` in `workerArtifactsSatisfyGate`
- `scripts/campaign-resume-signal.test.ts` — add regression tests covering valid plan/design critic returns, `detectStaleBarrier` with `blackhole:planner` critic stop payload, malformed critic payloads, and critic payloads under non-planner roles
- `.cursor/scripts/validate-worker-json.ts` — synced build artifact
- `.cursor/scripts/lib/resume-signal/barrier.ts` — synced build artifact
- `plugins/blackhole/scripts/validate-worker-json.ts` — synced build artifact
- `plugins/blackhole/scripts/lib/resume-signal/barrier.ts` — synced build artifact
- `plugins/blackhole-claude/scripts/validate-worker-json.ts` — synced build artifact
- `plugins/blackhole-claude/scripts/lib/resume-signal/barrier.ts` — synced build artifact
- `documentation/plans/plan-kaizen-resume-signal-workerartifactssatisfygate-critic-returns.md` — this carried plan
- `documentation/INDEX.md` — regenerated doc index

## Documentation Impact

No runtime or user-facing documentation changes required beyond adding this archived plan entry to `documentation/INDEX.md`.

## Verification

- `bun test scripts/campaign-resume-signal.test.ts`
- `bun test scripts/validate-worker-json.test.ts`
- `bun run typecheck`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
