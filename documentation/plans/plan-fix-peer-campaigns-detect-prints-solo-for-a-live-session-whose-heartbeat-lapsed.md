---
type: plan
summary: "Keep lapsed same-host peer sessions live when host process identity is verified"
status: archived
outcome: implemented
review_trigger: "on issue-close #4079"
created: 2027-01-01
last_updated: 2027-01-01
issue: "#4079"
track: standard
---

# Plan: fix(peer-campaigns): detect prints solo for a live session whose heartbeat lapsed while it waited on a watcher (#4079)

## Problem & Root Cause

`livePeers()` in `scripts/lib/peer-campaigns.ts` treated any peer session whose `heartbeat_at` was older than `PEER_LEASE_MS` (40 minutes) as expired, using host PID liveness only to drop dead peers early (`self.gone`) and never to keep a live same-host session whose heartbeat lapsed while waiting on a forge watcher.

## Acceptance Criteria

- [ ] `detect` does not report `solo` when a same-host record is past its lease but its host process is alive and verified to be the recorded session; the verified state is named in the output (`liveness: "pid-verified"`).
- [ ] A reused PID belonging to another process does not keep a dead record alive.
- [ ] A record with no `host_pid`, or from another host, keeps lease-only behaviour.
- [ ] Unit and CLI tests cover all three cases.

## Touch-Paths

- `scripts/lib/peer-campaigns.ts`
- `scripts/lib/peer-campaigns.test.ts`
- `scripts/peer-campaigns.ts`
- `scripts/peer-campaigns.test.ts`
- `scripts/lib/build/session-start-resume-pid.test.ts`
- `scripts/public-commands.test.ts`
- `schemas/campaign-session.json`
- `documentation/reference/public-commands.md`
- `documentation/reference/state-schemas.md`
- `documentation/decisions/ADR-057-peer-campaign-detection-registry.md`
- `src/references/multitask-mode.md`
- `src/references/launch-gate.md`
- `src/references/forge-sync.md`
- `src/references/orchestrator-runtime.md`
- Generated copies under `.cursor/`, `.claude/`, `.agents/`, `plugins/`

## Approach

1. Extend the campaign-session schema (`schema_version: 2`, `backward_compatible_since: 1`) with optional `host_pid_started_at` and `host_pid_cmd` captured from `TZ=UTC LC_ALL=C ps` on heartbeat and PID refresh.
2. Add `pid_verified` verification in `scripts/lib/peer-campaigns.ts` rejecting zombies, unparseable start times, executable mismatches, start times outside tolerance, and `--fork-session` children.
3. Preserve lease-only liveness for records lacking `host_pid` or belonging to another host, and report `liveness: "pid-verified"` for verified lapsed same-host peers.
4. Add unit and CLI regression tests and rebuild synced plugin copies (`bun run build`).

## Verification

- `bun test --timeout 20000 scripts/lib/peer-campaigns.test.ts scripts/peer-campaigns.test.ts scripts/lib/build/session-start-resume-pid.test.ts scripts/state-schemas.test.ts scripts/public-commands.test.ts`
- `bun run build` and `bun run scripts/generate-doc-index.ts --check`
