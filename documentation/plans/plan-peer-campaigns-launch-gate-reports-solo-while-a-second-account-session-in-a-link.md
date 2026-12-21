---
type: plan
summary: "Make a host-scoped session that runs record-route, record-review or campaign-record register in the peer registry (ensureHeartbeatForCampaign), so a second session's detect no longer reports solo (issue #2662)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2662"
created: 2026-12-21
last_updated: 2026-12-21
---

# Plan - Issue #2662

## Objective

A campaign session that writes campaign state but never ran `peer-campaigns.ts heartbeat` is
invisible to every other session's `detect`, so the launch gate prints `solo` and `wave-plan.ts`
offers a unit the unseen session is working (observed 2026-12-21: PR #2660). Make writing campaign
state register the session in the peer registry, so visibility no longer depends on the session
remembering a separate step.

Root cause (corrected in the issue's second comment, verified against `scripts/peer-campaigns.ts`):
linked worktrees already share the registry through the git common dir (`resolveClone` ->
`gitCommonDir`); the registry simply held no record for the second session, because only the
`heartbeat` subcommand creates one and `refreshHeartbeatForCampaign` (line 259) refreshes an
existing record only (sole caller: `scripts/merge-train.ts:257`).

Scope: core slice only. The launch-summary "two accounts, no `catchup.lane`" warning and the
`wave-plan` per-session claim attribution are follow-ups (see Follow-ups), both `Part of #2662`.

## Root-Cause Decision Record

- **Root cause**: record creation is an explicit, separate, forgettable step (`heartbeat`); the
  state writers a session always runs do not create one. Not a scoping bug (worktrees, forge leg
  and `lane` behave as designed).
- **Alternatives considered**
  1. *Process scan (`ps`, `/proc/<pid>/cwd`)*: rejected, does not exist on the Windows and macOS legs.
  2. *Treat a second `resets_at` in `usage-history.jsonl` as a peer verdict*: rejected as a verdict
     (one owner alternating accounts trips it, and an uncoordinated-peer verdict makes an unattended
     start refuse and park a question, `launch-gate.md` ~line 250). Kept only as a possible
     display-only warning (Follow-ups).
  3. *Make `detect` itself create the record*: rejected, `detect` is documented read-only and
     "Never writes" (`detectForCampaign`); a probing session would register itself as a peer.
  4. *Documentation only ("remember to heartbeat")*: rejected, that is the failure that happened.
  5. *Chosen: `ensureHeartbeatForCampaign` called from the writers.* Creates the record when absent
     (turn 0), refreshes it when present (turn kept). Harder than docs, smaller and more portable
     than a scan, needs no new state.
- **Why host-scoped only**: in token mode (`sessionIdentity().hostScoped === false`) the identity is
  the campaign-dir token, which two sessions on one campaign dir would share; auto-creating there
  could mint a token file as a side effect of a state write and would merge two sessions into one
  record. Token mode keeps today's explicit `heartbeat` behaviour.
- **Known cost**: a record created implicitly is never released and lapses after
  `PEER_LEASE_MINUTES` (40). A session that finished stays visible as a peer for up to one lease.
  Accepted: the same lapse already applies to a crashed session.

## Touch-Paths
- `scripts/peer-campaigns.ts`
- `scripts/peer-campaigns.test.ts`
- `scripts/record-route.ts`
- `scripts/record-route.test.ts`
- `scripts/record-review.ts`
- `scripts/record-review.test.ts`
- `scripts/campaign-record.ts`
- `scripts/campaign-record.test.ts`
- `src/references/launch-gate.md`
- `src/references/multitask-mode.md`

Build output: every shipped script above is mirrored; plus all generated dist trees per
`scripts/lib/build/targets.ts` (verified present: `.cursor/scripts/`, `codex-skills/scripts/`,
`plugins/{blackhole,blackhole-agent-plugins,blackhole-claude,blackhole-minimal,blackhole-pi}/scripts/`
for `peer-campaigns.ts`, `record-route.ts`, `record-review.ts`, `campaign-record.ts`). Regenerate
with `bun run build`, never hand-edit. The doc edits likewise regenerate the `references/launch-gate.md`
and `multitask-mode.md` copies under `skills/`, `references/`, `.claude/`, `.cursor/`,
`.agents/build/`, `codex-skills/` and `plugins/*/`. Test files are not shipped.

## Documentation Impact
- `src/references/multitask-mode.md` § Peer campaign registry (~line 165): state that `heartbeat`
  is the explicit path and that a host-scoped session running `record-route`, `record-review` or
  `campaign-record` is also registered (turn 0 when new, existing turn kept), and that such an
  implicit record is never released and lapses at the 40-minute lease.
- `src/references/launch-gate.md` bootstrap step 3 (~line 29): note that the heartbeat remains the
  required bootstrap step; the writers are a safety net, not a replacement.
- No new `documentation/` file; no ADR (extends ADR-057's registry write path, same lease, same
  record schema). Search-before-write: not applicable, no new doc.

## Critical Files
- `scripts/peer-campaigns.ts`
- `scripts/merge-train.ts`
- `scripts/lib/peer-campaigns.ts`

## Codebase Conventions
- Peer logic lives in `scripts/peer-campaigns.ts` (I/O, `RegistryDeps` injection for hostname,
  pid, clock, session id) over pure `scripts/lib/peer-campaigns.ts`; reuse `resolveClone`,
  `sessionIdentity`, `recordsOf`, `readRegistry`, `heartbeat`. Do not re-implement record writing
  (`V-INT-02`).
- The in-process helper mirrors `refreshHeartbeatForCampaign`: returns a boolean, swallows
  `HeartbeatRefused` and `E*` errno, rethrows anything else. A peer-registry failure must never
  fail or alter a state write (best-effort).
- Writers are CLI entrypoints with an `import.meta.main` / top-level section. Put the call in the
  entrypoint, after the state write succeeds, so `runRecord`-style pure functions and their
  existing tests stay unchanged.
- Tests: `peer-campaigns.test.ts` builds a throwaway git clone with two worktrees and spawns the
  CLI with `CLAUDE_CODE_SESSION_ID` / `CLAUDE_PID` controlled via env; reuse that harness.
- Data-structure orientation: `readRegistry(...).entries` are `{file, text, mtimeMs}`; records are
  parsed via `recordsOf` (`scripts/peer-campaigns.ts:182`) and matched by `r.session === session`
  (call site `refreshHeartbeatForCampaign`, line 266). Assertions about "a record exists for
  session X" must go through `recordsOf`/file name `<session>.json`.

## Database/API Schema Changes
None. The record schema (`version: 1`, `PeerRecord`) is unchanged; one new exported function
`ensureHeartbeatForCampaign(campaignDir, deps = realDeps): boolean` on `scripts/peer-campaigns.ts`.
No CLI flag or subcommand change (`schema_baseline`: PASS, nothing to baseline).

## Execution Strategy & Stop Conditions
- Single PR, one concern, about 10 hand-edited files plus generated copies. Sequence: tests first,
  helper, then the three writers, then docs, then `bun run build`.
- Risk: a subagent or worker that runs a writer with a different `CLAUDE_CODE_SESSION_ID` than its
  orchestrator would register as a second record and read as a peer of its own campaign. Mitigation
  is verification, not hope: if a test or a manual `detect` shows the orchestrator's own `detect`
  listing a record created by a writer run in the same worktree under the same host process, then
  stop and halt the writer wiring (keep the helper, report on the issue).
- Risk: registry write failures breaking state writes. If any existing `record-route`,
  `record-review` or `campaign-record` test turns red because of the new call, then revert the call
  site and make the helper swallow the failure path that tripped it before continuing.
- Risk: build copies drift. If `bun run build` leaves a generated tree differing from `scripts/`
  beyond the intended files, then abort and re-run the build rather than hand-editing a copy.
- Per `ci-first` policy do not run full suites locally; run only the three touched spec files.
  If the macOS leg is queued (#2639), then wait for it, never change workflows or required checks.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run only `scripts/peer-campaigns.test.ts` (scoped, through `with-test-lock`) and quote pass/fail counts. — **AC**: baseline counts quoted in the completion evidence.
- [ ] **Write failing tests** in `scripts/peer-campaigns.test.ts`: (a) `ensureHeartbeatForCampaign` with `hostSessionId` set and no record writes `<session>.json` with `turn: 0` and returns true; (b) with an existing record at turn 7 it refreshes `heartbeat_at` and keeps `turn: 7`; (c) with `hostSessionId` null (token mode) it writes nothing, mints no `.tmp/campaign-session.json`, returns false; (d) outside a git repo returns false; (e) an unwritable registry returns false and does not throw. — **AC**: all five tests exist and fail for "export not found" before the helper lands.
- [ ] **Write the acceptance test** (CLI level, in `scripts/record-route.test.ts` or `peer-campaigns.test.ts` using its two-worktree clone): session A (`CLAUDE_CODE_SESSION_ID=a`, `CLAUDE_PID` alive) runs `record-route.ts` in wt1 and never `heartbeat`; session B (id `b`, wt2) runs `peer-campaigns.ts detect`. — **AC**: B's `detect` JSON has `verdict` != `solo` and lists A's worktree; the same run without the writer call returns `solo` (control).
- [ ] **Add per-writer tests**: after a successful `record-review.ts` and a `campaign-record.ts` write subcommand (`scope`, `decision` or `park`) a host-scoped session has a registry record; after a refused/failed write (exit non-zero) no record is created. — **AC**: three writer tests exist, red before wiring, green after; negative case asserts zero registry files.
- [ ] **Implement `ensureHeartbeatForCampaign`** in `scripts/peer-campaigns.ts`: resolve clone, require `sessionIdentity(...).hostScoped`, find own record via `recordsOf`; call `heartbeat(campaignDir, clone, own?.turn ?? 0, null, deps)`; same error handling as `refreshHeartbeatForCampaign`. Share the try/catch with it (extract one private wrapper) instead of duplicating. — **AC**: tests (a)-(e) green; `refreshHeartbeatForCampaign` tests unchanged and green; no duplicated catch block (one shared helper).
- [ ] **Wire the writers**: call the helper once from `scripts/record-route.ts` (both `attempt` and record paths, after the state write succeeds), `scripts/record-review.ts` (after success) and `scripts/campaign-record.ts` (in the `import.meta.main` block after `runRecord` returns, so read-only subcommands such as `ask`/`keep-awake` also register: acceptable, any campaign work is visible; confirm and state in the PR). Call is best-effort and its boolean result is ignored. — **AC**: acceptance and per-writer tests green; exit codes and stdout of the three scripts unchanged for existing tests; `git diff --stat` shows only Touch-Paths.
- [ ] **Docs**: update `src/references/multitask-mode.md` § Peer campaign registry and `src/references/launch-gate.md` step 3 as listed in Documentation Impact. — **AC**: both files mention the implicit registration and the "never released, lapses at lease" caveat; `bun run build` regenerates every copy with the same text.
- [ ] **Regenerate and verify**: `bun run build`; confirm each of the four scripts differs from its `scripts/` source in no generated tree (`diff` over `.cursor/scripts`, `codex-skills/scripts`, `plugins/*/scripts`). — **AC**: `diff -r`-style check prints nothing for the four scripts across all trees.
- [ ] **Verify Integrity**: lint/typecheck the changed files; run the four touched spec files only; push and read CI. — **AC**: scoped specs green, typecheck clean, CI head green (job names and status quoted); macOS leg pending is reported, not waived.
- [ ] **Scout Check and follow-up filing**: write the Improvement Record; file (or confirm) follow-up issues for the two items under Follow-ups. — **AC**: Improvement Record present; follow-up issue numbers quoted, each linked `Part of #2662`.

## Follow-ups (not in Touch-Paths)
- `wave-plan.ts` per-session claim attribution: `claimsOf` reads the shared `queue.json`, so every
  session computes the same claims and a unit one session works is still offered to the other. Needs
  a per-session claim source; separate slice, `Part of #2662`.
- Display-only launch-summary Peers-row note: more than one unexpired weekly `resets_at` in fresh
  `usage-history.jsonl` readings while `catchup.lane` is unset. Never changes the verdict (the
  alternating-accounts owner would trip it). Deferred from this PR: it touches
  `scripts/lib/campaign-status/launch-peers.ts`, its tests and `launch-gate.md` row text, which
  roughly doubles the review surface for a weak signal; with the core slice a second account that
  does any state write is already a real peer. `Part of #2662`.

## Sprint Contract
- Delivered: any host-scoped session that runs `record-route`, `record-review` or `campaign-record`
  is a registered peer for one lease; `detect` reports it.
- Not delivered: token-mode sessions (explicit `heartbeat` still required), release on session end,
  per-session claim attribution, two-account warning.
- Done when: all task ACs hold and CI is green on the pushed head.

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
| `plan_over_budget` | ADVISORY: plan exceeds max_files (27) and max_domains (14) as counted by the CLI; hand-edited files are 10, the rest are generated `bun run build` mirrors, so the implement-step R6 spawn gate may need the generated-copy count waived |
| `ac_facts_literal_bump` | PASS |

