---
type: plan
summary: "Bind owner-decision release of a re-parked blocked entry to a comment newer than its recheck_at"
status: archived
outcome: implemented
review_trigger: "on issue-close #2275"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2275

## Objective
A stale answered `Owner decision PD-NN` comment from an earlier block must not release a re-parked `awaiting-*` entry. The queue entry has no block timestamp, but it already carries `recheck_at`: the sync stamps it on every release and on every read that leaves the entry blocked (`scripts/lib/forge-sync.ts:504,507`). Bind the release to a comment newer than that mark: when `entry.recheck_at` is set, the owner-decision recheck releases only if `decision.at` is non-null and strictly later than `recheck_at`. Absent `recheck_at` keeps today's behaviour (a never-rechecked entry has no earlier block to be stale against). A decision with a null or older `at` is treated as a read with no usable decision: the entry stays blocked and `recheck_at` advances. Pareto: gain=5 effort=4 priority=35 (>= 30).

Assumption (stated, not asked): `recheck_at` is a sufficient lower bound. Residual gap: a re-park of an entry never rechecked before is unprotected; closing it needs a new `blocked_at` stamp at every park site, which is out of scope for a P3 fix.

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `src/references/forge-sync.md`
- `src/references/queue-dag.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/forge-sync.md` (recheck table row ~182) and `src/references/queue-dag.md` (`recheck_at` field row near line 71) state the new "comment newer than `recheck_at`" condition.

## Threat Model
Threat screen (STRIDE-lite): (1) touches auth/authz: yes, the release condition is an approval gate for entries parked behind an Owner decision; (2) reads or writes user data: no (forge comment metadata only); (3) adds or modifies an endpoint: no. One "yes" escalates Quick to Standard, so `threat_screen_passed` stays `null` and this section is the audit evidence. Actors: repo owner/member/collaborator (trusted, `OWNER_ASSOCIATIONS`), any other commenter (untrusted), and the sync itself. Authority check already in place: `scripts/forge-sync.ts:106` accepts a decision comment only when `authorAssociation` is in `OWNER_ASSOCIATIONS` and the body matches `OWNER_DECISION_COMMENT`; this plan does not weaken it and adds the freshness check below.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | Non-owner posts a forged `Owner decision PD-NN` comment to release a parked entry | High | Existing author-association filter at `scripts/forge-sync.ts:106`; no new trust path is added. Test: existing forge-sync CLI test for non-owner association stays green | Mitigated |
| Tampering | Stale answered owner comment from an earlier block replayed to release a re-parked entry (the bug) | High | Release requires `decision.at` strictly later than `entry.recheck_at`; null or older `at` keeps the entry blocked. Tests: stale-older, null-`at`, newer-releases | Mitigated |
| Repudiation | Release cannot be traced to a comment | Low | Release keeps `recheck_decision` and `notes: ... owner-decision PD-NN` and `rechecked[]` ref (unchanged) | Mitigated |
| Information Disclosure | None: only ids and timestamps are compared, no comment text is stored | Low | n/a | Mitigated |
| Denial of Service | Stale decision loops release/re-park churn | Low | Stale read now advances `recheck_at`, so it is not re-evaluated as fresh; `recheck_decision` dedupe unchanged | Mitigated |
| Elevation of Privilege | Re-park of a never-rechecked entry (no `recheck_at`) still releasable by an old owner comment | Medium | Accepted: author is still an owner-class commenter, so no privilege is gained; closing it needs a `blocked_at` stamp at every park site, out of scope | Accepted Risk |

## Task Steps
1. Add a failing test in `scripts/lib/forge-sync.test.ts` (`syncQueue — blocked-entry recheck` block, helpers `queueOf`/`recheck`): entry `{ notes: 'awaiting-owner-on-return', recheck_at: '2026-11-20T00:00:00Z' }` with `ownerDecisions: { '78': { id: 'PD-5', at: '2026-11-17T11:00:00Z' } }` (comment older than `recheck_at`, id differs from `recheck_decision`) stays `blocked`, `rechecked` is `[]`, and `recheck_at` advances to `NOW`.
2. Add companion tests: a comment newer than `recheck_at` releases; `at: null` with a set `recheck_at` does not release; no `recheck_at` still releases (existing test at line ~1179 stays green).
3. In `scripts/lib/forge-sync.ts` (~line 503) add a `newerThanBlock(decision, entry)` predicate (`!entry.recheck_at || (decision.at !== null && Date.parse(decision.at) > Date.parse(String(entry.recheck_at)))`) to the release condition; extend the second branch so a stale decision counts like "no decision" (`recheck_at` advances).
4. Update the two reference docs and the `blockedRecheck` doc comment (line ~54) in one sentence each; run `bun run build`.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/forge-sync.test.ts`. — **AC**: pass/fail counts quoted in completion evidence.
- [ ] **Write Failing Tests**: steps 1-2 above. — **AC**: the stale-comment test fails before the fix because the entry is released (`status: 'ready'`), and the other new tests pass or fail as specified.
- [ ] **Implement Minimal Logic**: step 3, restricted to Touch-Paths. — **AC**: `bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts` green; the stale-comment test asserts `rechecked` equals `[]`.
- [ ] **Docs and build**: step 4. — **AC**: `bun run build` leaves no diff outside Touch-Paths and generated trees; both reference rows mention `recheck_at`.
- [ ] **Verify Integrity**: lint and typecheck. — **AC**: both clean, output quoted.
