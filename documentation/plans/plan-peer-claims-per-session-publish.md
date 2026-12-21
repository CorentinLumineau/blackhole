---
type: plan
summary: "Per-session peer claims[] publish (ADR-057 Option B, slice A of #2666): campaign_dir, succession inheritance, claim capture"
status: archived
outcome: null
review_trigger: "on issue-close #2673"
created: 2026-12-21
last_updated: 2026-12-21
issue: #2673
related:
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
  - documentation/reference/product-principles.md
---

# Plan - Issue #2673

## Objective

Slice A of #2666 (Option B, PD-63): make each campaign session publish only its own units. A
host-scoped session's heartbeat `claims[]` holds the units it captured (`claim-labels.ts` at
dispatch, `record-review.ts` when it holds a PR) or inherited from a superseded predecessor; token
mode keeps publishing `claimsOf(queue)`. The record gains one optional `campaign_dir` key. Reading
peers (`wave-plan`, `pareto-order`, `forge-sync`) is slice B and stays untouched.
Pareto: Gain 5 x (11 - Effort 4) = 35, above the 30 floor. Plan design source: `plans/issue-2666.md`
(DR-1, DR-2), whose slice A is exactly this issue.

### Decision Records (inherited from #2666, autonomy `full`)

- **DR-1: orphans are not published.** A unit no live record claims is published by no session; a
  unit two live records claim goes to the older one (`started_at`, then session id) and the younger
  drops it at its next heartbeat. Alternative (oldest session publishes every unclaimed unit)
  rejected: it puts units the session never touched in its `claims[]`, contradicting AC1.
- **DR-2: routing alone claims nothing.** `scripts/record-route.ts` is unchanged (it keeps
  registering the session with no claim); capture points in this slice are `claim-labels.ts` and
  `record-review.ts` only. Alternative (claim at route time) rejected: a session routing a backlog
  would claim all of it and starve its peer.

## Touch-Paths

- `scripts/lib/peer-campaigns.ts`
- `scripts/lib/peer-campaigns.test.ts`
- `scripts/peer-campaigns.ts`
- `scripts/peer-campaigns.test.ts`
- `scripts/claim-labels.ts`
- `scripts/claim-labels.test.ts`
- `scripts/record-review.ts`
- `scripts/record-review.test.ts`
- `src/references/multitask-mode.md` (§ Peer campaign registry)
- `documentation/decisions/ADR-057-peer-campaign-detection-registry.md` (post-acceptance amendment, staged)

Every source path above plus all generated dist trees per
`scripts/lib/build/targets.ts`.

## Out of Scope

Not touched: `scripts/record-route.ts` (DR-2), `scripts/wave-plan.ts`, `scripts/lib/pareto-order.ts`,
`scripts/forge-sync.ts`, `scripts/lib/forge-sync.ts` (slice B), `scripts/merged-branch-cleanup.ts`
and `scripts/lib/worktree-removal.ts` (worktree protection stays on queue-wide `claimsOf`).

## Documentation Impact

- `documentation/decisions/ADR-057-peer-campaign-detection-registry.md`: amended in place; the
  amended file is already staged at `.blackhole/staged/2666/ADR-057-peer-campaign-detection-registry.md`
  and is restaged for this issue (`.blackhole/staged/2673/`), aligned with DR-1 and DR-2. Its
  frontmatter `summary` is unchanged, so no INDEX row.
- `src/references/multitask-mode.md` § Peer campaign registry: `claims[]` is defined as "every
  non-done queue entry ..." (line ~168); rewrite to the per-session definition, name `campaign_dir`,
  the two capture points and succession inheritance.
- `ARCHITECTURE.md`: None - the `(ADR-057)` Active Constraints bullet already covers the registry.
- Search-before-write: no new `documentation/` file is created beyond the staged plan body.

## Critical Files

- `scripts/lib/peer-campaigns.ts`
- `scripts/peer-campaigns.ts`

## Codebase Conventions

- Pure rule in `scripts/lib/`, I/O in the CLI: `claimsOf`, `peerClaims`, `isPeerHold`, `livePeers`,
  `parseRecord` are pure (`scripts/lib/peer-campaigns.ts`); `heartbeat`, `ensureHeartbeatForCampaign`
  own the filesystem (`scripts/peer-campaigns.ts:311`, `:291`).
- Registry write contract: one writer per session file, atomic `writeJsonAtomic`, `bestEffort`
  returning `false` on filesystem failure so a per-issue script never fails on the registry
  (`scripts/peer-campaigns.ts:255`). Token mode writes nothing from `ensureHeartbeatForCampaign`.
- `PeerRecord` stays `version: 1`; the new `campaign_dir` is optional and validated like
  `host_pid` (`undefined` or valid) in `parseRecord` (`scripts/lib/peer-campaigns.ts:121`), with the
  same unsafe-string rule as `worktree` (`WORKTREE` regex, `:107`).
- Data-structure orientation (#917): `peerClaims(peers)` maps issue number as string key to the
  holding session id (`scripts/lib/peer-campaigns.ts:219`, consumed `scripts/lib/forge-sync.ts`
  as `input.peerClaims?.[key]`); an AC on it uses `peerClaims(..)[String(n)]`, never `.has(session)`.
- Heartbeat deletes superseded predecessors' files (`scripts/peer-campaigns.ts:338`), so their
  claims must be read from `records` before that loop runs.
- Tests are colocated `*.test.ts` via bun test; inject `RegistryDeps` (`nowMs`, `hostSessionId`,
  `pidAlive`), no mocking of `peer-campaigns` internals, no real sleeps.
- Facts counters (`scripts/lib/build/facts.ts`): none bumped.

## Database/API Schema Changes

State contract baseline (`V-API-01`): the registry record at
`<git common dir>/blackhole/campaigns/<session>.json`, `version: 1`.

| Field | Before | After |
|---|---|---|
| `claims` | `claimsOf(queue)`: every non-done `in-flight` or PR-held, not peer-held entry; identical on every session of one campaign dir | host-scoped: this session's units = (own recorded + predecessors' recorded + newly captured), kept only while the queue entry exists, is not done and is not peer-held, minus a unit a live older record (`started_at`, then session id) also claims; token mode: `claimsOf(queue)` unchanged |
| `campaign_dir` | absent | optional string: the resolved campaign dir the record was written for; absent on an older-plugin record and parsed as unknown; unsafe string (fails `WORKTREE` rule) makes the record unreadable like `worktree` |

Unchanged: `queue.json` (no new field), `version`, the 40-minute lease, `claimsOf` meaning, the
`DetectedPeer` shape (it carries `claims` as before; `campaign_dir` is added to the Pick for slice B).
Mixed versions: an older-plugin peer keeps publishing the queue-wide set (today's behaviour, never worse).

## Dependency Blast-Radius

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/lib/merged-branch-cleanup.ts` (`peerClaims(peers)` use) | TRANSPARENT | shape kept, a peer's values narrow to its own units; own worktree protection uses queue-wide `claimsOf` | reasoned: `claimsOf` not edited, `peerClaims` return type unchanged |
| `scripts/lib/worktree-removal.ts` | TRANSPARENT | same `claimsOf`/`peerClaims` use | reasoned: neither function's signature changes |
| `scripts/forge-sync.ts` / `scripts/lib/forge-sync.ts` | TRANSPARENT | reads `peerClaims` map shape; fewer entries get an `another session:` note, which is the intended AC1 effect | reasoned: shape unchanged; slice B owns the same-dir skip |
| `scripts/lib/backlog-hygiene.ts`, `scripts/backlog-hygiene.ts` | TRANSPARENT | reads same map shape | reasoned: shape unchanged |
| `scripts/record-route.ts`, `scripts/campaign-record.ts` | TRANSPARENT | call `ensureHeartbeatForCampaign(dir)`; the third arg is optional | executed: `bun run typecheck` after Task 3 |
| `scripts/lib/campaign-status/blocked-classes.ts` | TRANSPARENT | `isPeerHold` unchanged | reasoned: not edited |

## Execution Strategy & Stop Conditions

- If `ensureHeartbeatForCampaign(dir, deps, {claim})` or the capture calls make `claim-labels.ts` or
  `record-review.ts` change stdout or an exit code, then revert that change: the best-effort
  `false`-on-failure contract is binding.
- If a successor-session test shows its predecessor's claims published to a peer as the peer's (not
  inherited into the successor's own record), then halt: ADR-057's CRITICAL invariant (a state-lost
  session must not read its own claims as a peer's) is violated.
- If `parseRecord` rejects an existing fixture record that lacks `campaign_dir`, then stop and make
  the key optional-ignored; the record must stay `version: 1`.
- If a test needs a sleep or real time to order two sessions, then stop and inject `nowMs` through
  `RegistryDeps`; no timing-dependent test.
- If the diff touches `scripts/record-route.ts`, `queue.json` schema, `scripts/wave-plan.ts` or
  `scripts/merged-branch-cleanup.ts`, then abort and revert that file: DR-2, slice B and the
  worktree-protection invariant forbid it.

## Task Breakdown

- [ ] **Task 1: TDD baseline** - run the four affected test files (`scripts/lib/peer-campaigns.test.ts`, `scripts/peer-campaigns.test.ts`, `scripts/claim-labels.test.ts`, `scripts/record-review.test.ts`) through `with-test-lock` before any edit. — **AC**: pass/fail counts of those four files quoted in the completion evidence before any edit.
- [ ] **Task 2: pure rule** in `scripts/lib/peer-campaigns.ts`: optional `campaign_dir` on `PeerRecord`, `parseRecord`, `DetectedPeer`/`detectPeers`; new pure `sessionClaims({queue, recorded, inherited, captured, liveRecords, self})` returning (recorded + inherited + captured) kept only while the queue entry exists, is not done and is not peer-held, dropping a unit a live older record also claims, publishing no unclaimed unit (DR-1). — **AC**: `scripts/lib/peer-campaigns.test.ts` cases pass: `sessionClaims` keeps captured and inherited units, drops done and peer-held units, drops a contested unit for the younger session only, returns no unclaimed in-flight unit; `parseRecord` round-trips a record with and without `campaign_dir` and rejects one whose `campaign_dir` contains `"`.
- [ ] **Task 3: heartbeat and capture** in `scripts/peer-campaigns.ts`: `heartbeat` reads the claims of the records `predecessors` names before deleting them, writes `sessionClaims` (host-scoped) or `claimsOf(queue)` (token mode) plus `campaign_dir`; `ensureHeartbeatForCampaign(dir, deps, {claim?: number})` adds the issue to the session's own record, best effort, token mode still writes nothing. — **AC**: `scripts/peer-campaigns.test.ts` cases pass: two host-scoped sessions on one dir with different captures write different `claims[]`; a successor's heartbeat inherits its superseded predecessor's claims and the predecessor file is removed; a token-mode heartbeat still publishes `claimsOf(queue)`; `ensureHeartbeatForCampaign(dir, deps, {claim: N})` returns `false` and throws nothing when the registry is unwritable.
- [ ] **Task 4: capture calls** in `scripts/claim-labels.ts` (after the labels are applied) and `scripts/record-review.ts` (replace `ensureHeartbeatForCampaign(dir)` with the claim form for `--issue`). — **AC**: `scripts/claim-labels.test.ts` and `scripts/record-review.test.ts` cases pass: after each script runs for issue N under a host-scoped session, that session's registry record lists N; stdout and exit codes of both scripts are byte-identical to before (existing assertions unchanged and green).
- [ ] **Task 5: docs** — rewrite `src/references/multitask-mode.md` § Peer campaign registry (per-session `claims[]`, `campaign_dir`, capture points, succession inheritance, mixed-version note); confirm the staged ADR-057 amendment matches DR-1/DR-2; run `bun run build`. — **AC**: `bun run build` exits 0 with no dist drift, and `grep -n "every non-done" src/references/multitask-mode.md` returns no line that defines `claims[]` as the queue-wide set (scope: § Peer campaign registry of that file; no exemptions).
- [ ] **Task 6: verify integrity** — push and read CI; locally run only the four touched test files plus `bun run typecheck` through `with-test-lock`. — **AC**: CI green on the pushed head with job names and status quoted; the four test files pass locally; Scout Check Improvement Record written inside the diff.

## Sprint Contract

1. AC1: with two host-scoped sessions on one campaign dir, each heartbeat's `claims[]` lists only that
   session's captured or inherited units (Tasks 2, 3).
2. A successor inherits its superseded predecessor's claims; token mode still publishes `claimsOf(queue)` (Task 3).
3. `claim-labels.ts` and `record-review.ts` add the issue to the session's own record, stdout and exit codes unchanged (Task 4).
4. Orphans are not published (DR-1) and routing alone claims nothing (DR-2) (Tasks 2, 4).

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
