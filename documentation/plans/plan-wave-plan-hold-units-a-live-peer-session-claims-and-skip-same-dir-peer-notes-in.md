---
type: plan
summary: "wave-plan holds a unit a live same-dir peer claims (peer-claim), claims an accepted receipt's units, ignores own-session another-session notes; forge-sync skips same-dir peer notes (slice B of #2666)"
status: archived
outcome: null
review_trigger: "on issue-close #2674"
created: 2026-12-21
last_updated: 2026-12-21
issue: #2674
related:
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
  - documentation/reference/product-principles.md
---

# Plan - Issue #2674

## Objective

Slice B of #2666 (Option B, PD-63; design `plans/issue-2666-design.md`, parent plan `plans/issue-2666.md`
Tasks 5 and 6 plus the `wave-plan.ts check` capture of Task 4): `wave-plan` reads the live peers' per-session
claims and holds a unit one of them claims as `peer-claim`, still offering this session's own units;
`wave-plan.ts check` claims each unit of an accepted receipt; `SESSION_HOLD` ignores an `another session:`
note naming this session or one it supersedes; forge-sync writes no `another session:` note for a peer on
the same campaign dir. Every new input is optional, so omitting them reproduces today's plan exactly.
Pareto: Gain 5 x (11 - Effort 4) = 35, above the 30 floor (the issue's own `Pareto:` line).

**Dependency**: blocked by #2673 (slice A). This plan consumes three things slice A adds, read from `main`
at implement time and never re-implemented here: (1) `campaign_dir` on `PeerRecord` and `DetectedPeer`
(`scripts/lib/peer-campaigns.ts`), (2) per-session `claims[]` in each heartbeat, (3) the claim form of
`ensureHeartbeatForCampaign` in `scripts/peer-campaigns.ts`. `plan_base_commit` predates all three.

### Decisions (autonomy `full`, no owner gate)

- **D-1: legacy records are invisible to `wave-plan`.** A peer record with no `campaign_dir` (an older
  plugin) publishes the queue-wide claim set, which includes this session's own units. Reading it would
  make `wave-plan` skip this session's own drain units, a regression against today (no peer read at all).
  Alternative: treat a record without `campaign_dir` as same-dir. Rejected for that reason. `wave-plan`
  therefore reads only peers whose `campaign_dir` equals the campaign dir; forge-sync keeps today's note
  for every peer that is not provably same-dir (other dir, or no `campaign_dir`).
- **D-2: the `peer-claim` hold lives in `planWave`, per campaign entry.** Alternative: only a declared
  skip from the orchestrator (today). Rejected: AC1 needs the script itself to skip. A per-campaign
  `peerClaims` map avoids the number collision of two campaign dirs in one `plan` call.
- **D-3: forge-sync filters in `scripts/forge-sync.ts` (`runForgeSync`), not in `scripts/lib/forge-sync.ts`.**
  The lib already treats an absent `peerClaims[key]` and an absent `livePeerSessions` entry as "no peer",
  so dropping same-dir peers from both inputs is enough, and the lib stays untouched.
- **D-4: `unknown` detect verdict changes nothing in `wave-plan`.** Readable live peers are used, an
  unreadable entry adds none: never worse than today (step 8 of `orchestrator-runtime.md` already stops
  new spawns on `unknown`).

## Touch-Paths

- `scripts/wave-plan.ts`
- `scripts/wave-plan.test.ts`
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/forge-sync.ts`
- `scripts/forge-sync.test.ts`
- `scripts/peer-campaigns.ts`
- `scripts/peer-campaigns.test.ts`
- `src/references/orchestrator-runtime.md` (step 8 and § Spawn)
- `src/references/forge-sync.md` (the peer-hold bullet in § Queue builder script)
- `src/references/queue-dag.md` (the `another session:` row of the ready-set conditions)

Every script and source path above plus all generated dist trees per
`scripts/lib/build/targets.ts`.

## Out of Scope

Not touched: lib forge-sync (D-3), lib wave-plan (`SKIP_REASONS` already declares `peer-claim`), lib
peer-campaigns, record-route, claim-labels and record-review (slice A), merged-branch-cleanup and
worktree-removal (worktree protection stays queue-wide).

## Documentation Impact

- `src/references/orchestrator-runtime.md` step 8 and § Spawn: `wave-plan` itself holds a peer-claimed unit
  as `peer-claim` and claims an accepted receipt's units; the orchestrator no longer relies on declaring the
  skip by hand.
- `src/references/forge-sync.md` (the "holds every issue a live peer campaign claims" bullet) and
  `src/references/queue-dag.md` (the `another session:` hold row): state that the note is written only for a
  peer that is not on this campaign dir.
- `src/references/multitask-mode.md` § Peer campaign registry and the ADR-057 amendment: slice A (#2673)
  owns them; this slice adds nothing there.
- `ARCHITECTURE.md`: None - the `(ADR-057)` Active Constraints bullet already covers the registry.
- Search-before-write: no new `documentation/` file is created beyond the staged plan body.

## Critical Files

- `scripts/lib/pareto-order.ts`
- `scripts/peer-campaigns.ts`
- `scripts/forge-sync.ts`
- `scripts/wave-plan.ts`

## Codebase Conventions

- Pure scheduling rule in `scripts/lib/pareto-order.ts` (`planWave`), I/O in the CLI (`loadInput` in
  `scripts/wave-plan.ts`, `runForgeSync` in `scripts/forge-sync.ts`). New `WaveInput` fields are optional
  and the plan is byte-identical when they are absent.
- Registry reads go through `detectForCampaign(dir)` (`scripts/peer-campaigns.ts`), which returns null
  outside a git repo and never writes. Registry writes are best-effort: `ensureHeartbeatForCampaign`
  returns `false` on failure and never throws (`bestEffort`), so a state script's stdout and exit code do
  not change.
- Data-structure orientation (issue #917): `peerClaims(peers)` (`scripts/lib/peer-campaigns.ts`) maps an
  issue number as a string key to the holding session id; its production consumer
  `scripts/lib/forge-sync.ts:481` is `input.peerClaims?.[key]`. An AC on the new
  `campaigns[].peerClaims` therefore reads `peerClaims[String(n)]`, never `.has(session)`.
- Held rows are `{id, issue, reason, detail?}` (`WaveHold`); `checkProposal` R1 reports a proposed unit held
  for any reason as "cannot run now", so a `peer-claim` hold needs no new rule.
- Tests are colocated `*.test.ts` through bun test; CLI tests spawn the script on a temp campaign dir
  (`scripts/wave-plan.test.ts`); registry tests inject `RegistryDeps`. No mocking of module internals.
- Facts counters (`scripts/lib/build/facts.ts`): none are bumped by this plan.

## Database/API Schema Changes

State contract baseline (`V-API-01`). No `queue.json` field, no registry field and no receipt field is
added; the registry record stays `version: 1` (its `campaign_dir` key is slice A's).

| Surface | Before | After |
|---|---|---|
| `WaveInput.campaigns[]` (in-process) | `{repo, issues, userQueueOrder?, hotFiles?, ownerGateLabel?, initiatives?}` | adds optional `peerClaims?: Record<string, string>` (issue number as string key to the live same-dir peer session id) |
| `planWave` `held[]` | reasons `running`, `owner`, `foreign`, `unmet-dependency`, ... | adds reason `peer-claim` with `detail: [<peer session id>]`; only when `peerClaims` names the issue and the unit is not already skipped |
| `pareto-order.ts` exports | `drainStep`, `readyHold`, `planWave`, ... | adds `releaseOwnSessionHolds(issues, own)`: a copy of `issues` with `notes` cleared where the note is `another session: <id>` and `<id>` is in `own` |
| `scripts/peer-campaigns.ts` exports | `detectForCampaign`, `sessionIdentity`, ... | adds `ownSessionsForCampaign(dir, deps?)` (this session id plus the sessions it supersedes, `[]` outside git or with no id) and `sameCampaignDir(peer, dir)` (`path.resolve` equality of `peer.campaign_dir`, false when absent) |
| `wave-receipt.json` | unchanged shape | unchanged shape; `inputs_digest` changes only for a run that carries `peerClaims` |
| `wave-plan.ts` CLI | stdout JSON, exit codes 0/1/2/3 | unchanged; `check` additionally claims accepted units in the registry (best effort) |
| forge-sync `peerClaims` / `livePeerSessions` input | every live peer | live peers that are not on this campaign dir |

## Dependency Blast-Radius

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/lib/wave-plan.ts:36` (`checkProposal`) | TRANSPARENT | calls `planWave`; a `peer-claim` hold surfaces as R1 for a proposed unit | reasoned: R1 already handles any `held` reason; Task 3 test covers it |
| `scripts/wave-plan.ts` (`check-batch`, `plan`, `check`) | TRANSPARENT | `check-batch` is left unchanged; `plan` and `check` share `loadInput` | reasoned: Task 4 tests on both subcommands |
| `scripts/lib/pareto-order.ts:33` (`SESSION_HOLD`) | TRANSPARENT | matcher kept; the exemption is a separate pre-pass | reasoned: Task 2 default-path test |
| `scripts/lib/forge-sync.ts:481` (`peerClaims` consumer) | TRANSPARENT | file untouched; receives fewer peers | reasoned: Task 5 test |
| `scripts/lib/backlog-hygiene.ts:805` (`peerClaims` reader) | TRANSPARENT | separate caller with its own peer input | reasoned: not edited |
| `scripts/merged-branch-cleanup.ts:73` | TRANSPARENT | uses `peerClaims(detect.peers)`, not forge-sync's filtered input | reasoned: not edited |
| `scripts/lib/e2e/queue-model.test.ts`, `scripts/lib/wave-receipt.test.ts` | TRANSPARENT | digest unchanged without `peerClaims` | executed at implement time: both files in Task 1 baseline and Task 7 |

## Threat Model

Trigger: `route.security_review_required: true`. Trust boundary: the registry dir under the git common dir is
writable by any process of the same OS user; a record is untrusted input to the scheduler.

| STRIDE | Threat | Severity | Status |
|---|---|---|---|
| Spoofing | A forged record claims a session id, or a same-dir `campaign_dir`, to make `wave-plan` or forge-sync treat it as a live peer | Low | Accepted Risk: same-user local files, the premise of ADR-057; `parseRecord` already bounds `session` to `^[A-Za-z0-9_-]{1,64}$` |
| Tampering | A record with a large or hostile `claims[]` holds every unit as `peer-claim` and stalls the campaign | Medium | Mitigated: the hold lasts one 40-minute lease (`livePeers`), records with a heartbeat dated past now plus one lease are dropped (`tooFuture`), and the held rows are printed to stderr by `wave-plan plan`, so the cause is visible |
| Repudiation | A unit is silently skipped | Low | Mitigated: each hold prints `held <id>: peer-claim (<session>)` on stderr and sits in `wave-plan.json` `held` |
| Information Disclosure | `campaign_dir` or the session id leaks through stderr or a queue note | Low | Mitigated: only the already-validated session id is printed; `campaign_dir` is compared, never printed or written to the queue |
| Denial of Service | A same-dir peer's note keeps an entry `blocked` in the shared queue every turn | Medium | Mitigated: this slice removes the note for same-dir peers (Task 5) and the exemption of Task 2 ignores a stale one |
| Elevation of Privilege | `campaign_dir` is a path string from a record; reading or opening it would be path traversal | Medium | Mitigated: `sameCampaignDir` only calls `path.resolve` and compares strings; no `fs` call receives it (Task 3 test with a `../` value and a non-matching dir) |

## Execution Strategy & Stop Conditions

- If `DetectedPeer` or `PeerRecord` on `origin/main` has no `campaign_dir`, then stop at Task 1: slice
  #2673 has not merged, report it as the blocker and write no code.
- If a registry read in `wave-plan.ts` throws (not null) outside a git repo or on an unreadable dir, then
  revert to wrapping it in a try that returns no peers: `wave-plan` must never exit non-zero because of the
  registry.
- If `wave-plan.ts check` stdout or exit code changes for any existing test in `scripts/wave-plan.test.ts`,
  then revert the claim call: the best-effort contract is binding.
- If a rejected `check` (exit 1, 2 or 3) writes any claim, then halt and move the claim call after the
  receipt write.
- If the diff touches `scripts/lib/peer-campaigns.ts`, `scripts/claim-labels.ts`, `scripts/record-review.ts`,
  `scripts/record-route.ts`, `queue.json`'s schema or `scripts/merged-branch-cleanup.ts`, then abort and
  revert that file: they belong to slice A or the worktree-protection invariant.
- If `bun run scripts/plan-quality-gate.ts --budget` reports more than 12 files for this plan at implement
  time, then stop and split at the seam (scheduling Tasks 2-4, forge-sync Task 5) rather than widen one PR.
- If a test needs a fixed sleep or real time to order two sessions, then stop and inject `nowMs` through
  `RegistryDeps`; no timing-dependent test.

## Task Breakdown

- [ ] **Task 1: TDD baseline and dependency check** - confirm `origin/main` carries slice A (`campaign_dir` on `DetectedPeer`, the claim form of `ensureHeartbeatForCampaign`); run `scripts/lib/pareto-order.test.ts`, `scripts/wave-plan.test.ts`, `scripts/forge-sync.test.ts`, `scripts/peer-campaigns.test.ts`, `scripts/lib/wave-receipt.test.ts` through `with-test-lock`. — **AC**: `grep -n "campaign_dir" scripts/lib/peer-campaigns.ts` returns a `DetectedPeer` field, and the pass/fail counts of the five files are quoted before any edit.
- [ ] **Task 2: own-session exemption** in `scripts/lib/pareto-order.ts`: export `releaseOwnSessionHolds(issues, own)` (clears `notes` of an entry whose note is `another session: <id>` with `<id>` in `own`, copying the map, the input untouched); keep `SESSION_HOLD` as the matcher. — **AC**: `scripts/lib/pareto-order.test.ts` cases pass: an own-session note on an entry with a `pr` no longer yields `drainStep` `held('foreign')` after the pre-pass; a note naming a different session still does; an empty or absent `own` returns issues deep-equal to the input.
- [ ] **Task 3: peer-claim hold** in `scripts/lib/pareto-order.ts` (`planWave`): campaign entry gains optional `peerClaims`; in the candidate loop, after the declared-skip check, `peerClaims[String(n)]` holds the unit as `peer-claim` with `detail: [<session>]` and removes it from actions and units. — **AC**: `scripts/lib/pareto-order.test.ts` cases pass: a ready unit named in `peerClaims['5']` is in `held` with reason `peer-claim` and not in `units`; a ready unit named in no peer claim is still in `units`; a unit also in the proposal's `skips` produces one hold row only; with `peerClaims` omitted or `{}` the whole `planWave` result is deep-equal to today's for the same fixture; `checkProposal` reports R1 for a proposed `peer-claim`-held unit and `ok` for the same proposal without the claim.
- [ ] **Task 4: CLI wiring and capture** in `scripts/peer-campaigns.ts` and `scripts/wave-plan.ts`: add `ownSessionsForCampaign` and `sameCampaignDir`; `loadInput` calls `detectForCampaign` per dir, passes `peerClaims(peers.filter(sameCampaignDir))` (only when non-empty) and applies `releaseOwnSessionHolds` with the own sessions to that dir's issues; `check` claims each unit of an accepted receipt (its `members` when a group, else the lead) in the unit's own dir through slice A's claim form, after the receipt is written. — **AC**: `scripts/peer-campaigns.test.ts` cases pass: `sameCampaignDir` is true for an equal and a `path.resolve`-equal `campaign_dir`, false for another dir, an absent value and a `..` traversal string, and calls no `fs` function; `ownSessionsForCampaign` lists this session and its superseded ones, `[]` outside git. `scripts/wave-plan.test.ts` cases pass (temp git repo, record files written under its common dir, explicit `CLAUDE_CODE_SESSION_ID` env): a ready unit a same-dir live peer claims is held and a unit this session claims is offered; a peer record without `campaign_dir` changes nothing; an accepted `check` leaves each unit (and each group member) in this session's record, a rejected `check` leaves the record without them; stdout and exit codes of all existing cases are unchanged.
- [ ] **Task 5: forge-sync same-dir skip** in `scripts/forge-sync.ts` (`runForgeSync`): build `peerClaims` and `livePeerSessions` from the detected peers that are not `sameCampaignDir`; `peersUnreadable` and `selfSession` are unchanged. — **AC**: `scripts/forge-sync.test.ts` cases pass: a same-dir peer claiming issue 1 writes no note and leaves the entry `ready`; a peer on another dir claiming issue 1 still writes `another session: <id>` and `blocked`; a peer without `campaign_dir` keeps today's note; an existing `another session: <same-dir peer>` note on an entry is released to `ready` on the next sync.
- [ ] **Task 6: docs** - update `src/references/orchestrator-runtime.md` (step 8 and § Spawn), `src/references/forge-sync.md` and `src/references/queue-dag.md` as listed in Documentation Impact; run `bun run build`. — **AC**: `bun run build` exits 0 with no dist drift, and `grep -n "peer-claim" src/references/orchestrator-runtime.md` shows the § Spawn sentence stating `wave-plan` holds the unit itself (scope: that file; no exemptions).
- [ ] **Task 7: verify integrity** - run only the five touched test files plus `bun run typecheck` locally through `with-test-lock`, push and read CI. — **AC**: CI green on the pushed head with job names and status quoted; the five files pass locally; the Scout Check Improvement Record is written inside the diff.

## Sprint Contract

1. `wave-plan plan` skips a ready unit a live same-dir peer claims (reason `peer-claim`) and still offers the units this session claims (Tasks 3, 4).
2. `wave-plan.ts check` claims each unit of an accepted receipt and nothing on a rejection (Task 4).
3. `SESSION_HOLD` ignores an `another session:` note naming this session or a session it supersedes (Task 2).
4. forge-sync writes no `another session:` note for a same-dir peer; other-dir and legacy peers keep today's note (Task 5).
5. Omitting the new inputs reproduces today's plan, and `wave-plan` never reads a peer without `campaign_dir` (Tasks 3, 4).
6. `campaign_dir` is only compared, never opened (Threat Model, Task 4).

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `plan_over_budget` | PASS (12 files, 2 domains, 7 tasks; max_files 12) |
| `ac_facts_literal_bump` | PASS |
