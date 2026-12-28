---
type: review
summary: "Review artifact for issue #3876 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3876
---

# Review: `antigravity/issue-3876` (ca94f2b)

**Verdict: LGTM** — 0 BLOCK, 2 WARN at merge-readiness.

Diff: PR #3891, branch `antigravity/issue-3876`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3876 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/checks/sleep-choke-point.check.ts:41` | V-PAT-03 | **WARN** | Low-confidence classification, verify before acting (the behaviour is executed; whether it is a V-PAT-03 violation is the uncertain part). A missing scan directory is now silent. With src/agents absent, `checkSleepChokePoint()` and `checkUsageGateWiring()` throw ENOENT on origin/main and return ok:true at this head (same cause at scripts/checks/stop-mode.check.ts:150). Why not BLOCK: an absent directory has no playbook text in which a violation could hide; the [] return for a missing directory is the documented contract of scripts/lib/fs.ts; the issue asks for this walker; and the live sleep test still requires src/agents/coordinator.md, so the test suite would stay red. A missing src/references should still fail through stale allowlist entries and pattern-site reads (reasoned). Possible remedy: fail when a listed directory is absent. [low-confidence finding: verify before acting — confidence 55] |
| 2 | `scripts/checks/stop-mode.check.ts:146` | V-DRY-02 | **WARN** | `readFrom` plus `spawnSiteFiles` (lines 146-152) repeat the walk, POSIX-relative, sort and root-aware read steps of `playbookFiles` (scripts/checks/sleep-choke-point.check.ts:39-47), within the 3-10 line band. A later change to one loader, such as include expansion for a non-live root, can miss the other. One shared loader would also give back line budget to stop-mode.check.ts, which sits at 217 of 218. Not V-INT-02: `walkMdFiles` (scripts/lib/check-common.ts:196) is bound to the live root and cannot serve a temporary tree. Non-blocking. |
