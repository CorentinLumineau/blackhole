---
type: plan
summary: "peer-campaigns detect gains a forge leg (--issue) so an open PR, another lane's claim or a recent issue branch is a peer, not solo"
status: archived
outcome: implemented
review_trigger: "on issue-close #2112"
created: 2026-12-14
last_updated: 2026-12-14
---
# Plan - Issue #2112

## Objective
`peer-campaigns detect` reports `solo` with `reach: clone` while another lane works the same issue
(open PR, another lane's `in-progress:*` label, a recently pushed `<lane>/issue-N` branch). Give
`detect` an optional `--issue <N>` forge leg that reuses the existing claim-guard probe
(`scripts/lib/forge-adapter/claim.ts`, probe-only) so the verdict for that unit is `peers`, not
`solo`, and the dispatch row for a held unit stays "do not dispatch". Pareto: gain 6, effort 4,
priority 42 (>= 30).

Scope note: `scripts/claim.ts` already refuses to dispatch a held issue (`HELD` with `open-pr`,
`branch:<ref>`, `<lane>`; shipped after the 2026-12-03 incidents). The remaining defect is that
`detect`, which the launch gate and dashboard read, never consults the forge. The timer-written
heartbeat is not planned: `orchestrator-dispatch.md` states "the heartbeat is written by events,
never by a timer" (ADR-057), and the forge leg removes the dependence on heartbeat freshness for a
unit-level decision. [NEEDS CLARIFICATION: heartbeat-on-a-timer is out of scope here (no timer
exists in the one-shot CLI/orchestrator turn model); proposed choice is to file it as a separate
issue if the owner still wants it.]

## Touch-Paths
- `scripts/claim.ts`
- `scripts/peer-campaigns.ts`
- `scripts/lib/peer-campaigns.ts`
- `scripts/claim.test.ts`
- `scripts/peer-campaigns.test.ts`
- `scripts/lib/peer-campaigns.test.ts`
- `src/references/multitask-mode.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/launch-gate.md`
- `documentation/decisions/ADR-057-peer-campaign-detection-registry.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/multitask-mode.md` § Peer campaign registry: `detect` output shape (`reach`,
  `forge_peers`) and the new `--issue` flag.
- `src/references/orchestrator-dispatch.md` claim-verdict table area: `detect --issue` is advisory;
  `claim.ts` remains the dispatch gate.
- `src/references/launch-gate.md` peers row: name the `reach` the verdict carries.
- ADR-057 `## Post-acceptance amendments`: reach widened from `clone` to `clone+forge` per issue.
- `ARCHITECTURE.md`, `DESIGN.md`: None - no component boundary or design change.

## Task Steps
1. Baseline: run the focused specs `scripts/claim.test.ts`, `scripts/peer-campaigns.test.ts`,
   `scripts/lib/peer-campaigns.test.ts` (scoped, through `with-test-lock`).
2. Failing tests first (below), red for the expected reason.
3. `scripts/claim.ts`: extract the `lane === null` probe branch into an exported
   `probeIssue(adapter, issue, guard, {leaseHours, now})` returning the `HELD`/`CLEAR` claim result
   (no new forge logic; V-INT-02). `runClaim` calls it, behaviour unchanged.
4. `scripts/lib/peer-campaigns.ts`: widen `DetectResult.reach` to `'clone' | 'clone+forge'` and add
   optional `forge_peers: {issue, held_by}[]`; add pure `withForgePeers(result, forge)` that turns a
   `solo` verdict into `peers` when a forge hold exists and sets `reach: 'clone+forge'`
   (`unknown` stays `unknown`; `peers` stays `peers`).
5. `scripts/peer-campaigns.ts`: `detect` accepts `--issue <N>` (repeatable-free, one number),
   builds the adapter via `adapterForCampaign`, calls `probeIssue`, merges with `withForgePeers`.
   A forge read failure fails closed: verdict `unknown`, `forge_peers` empty, note on stderr
   (never `solo`). Without `--issue` the output is byte-identical to today (`reach: "clone"`).
6. Docs per Documentation Impact; run `bun run build`.
7. Scout Check: one improvement inside the diff, recorded.

## Acceptance criteria
- **AC1**: with no local heartbeat and a forge hold on issue N (open linking PR, another lane's
  `in-progress:*` label, or a recent `<lane>/issue-N` branch), `detect --issue N` returns
  `verdict: "peers"` (not `solo`), `reach: "clone+forge"` and `forge_peers[0].held_by` set. Test:
  `scripts/peer-campaigns.test.ts` one case per hold kind with a fake adapter.
- **AC2**: with the same hold, `claim.ts --claim N` returns `HELD` and the dispatch table row maps it
  to "do not dispatch". Test: `scripts/claim.test.ts` (existing `open-pr` case extended with
  `branch:` and lane-label cases; asserts `verdict: "HELD"`).
- **AC3**: with no forge hold, `detect --issue N` still returns `solo` with `reach: "clone+forge"`;
  without `--issue` the output is unchanged (`reach: "clone"`). Test: `scripts/peer-campaigns.test.ts`.
- **AC4**: a forge failure during `detect --issue N` never yields `solo` (verdict `unknown`). Test:
  `scripts/peer-campaigns.test.ts`.
- **AC5**: `withForgePeers` pure-function cases (solo to peers, unknown and peers unchanged). Test:
  `scripts/lib/peer-campaigns.test.ts`.
- **AC6**: `bun run build` leaves no drift and the docs name `--issue` and `reach: "clone+forge"`
  (grep in `src/references/multitask-mode.md` returns a match; scope that file, no exemptions).

## Rollback
Revert the PR; `detect` without `--issue` is unchanged, so no consumer migrates.
