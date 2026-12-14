---
type: adr
summary: "GitHub native stacked PRs are used only where a per-repo REST probe finds them, as a derived run-context capability and never a config key; Blackhole never retargets, mid-stack-merges or parent-stacks on a native stack member, and base-branch stacking stays the single fallback"
status: accepted
review_trigger: "on the slice-2 live write probe result, on any proposal to create native stacks or merge through merge-async, or on GitHub documenting plan or private-repo availability"
created: 2026-12-01
last_updated: 2026-12-03
related:
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/decisions/ADR-048-github-rest-forge-channel.md
  - documentation/decisions/ADR-046-run-context-resolution.md
---

# ADR-078 — GitHub native stacks: detected, never configured

## Status

Accepted — 2026-12-01 (owner concept approval for issue #1626, PD-22; slice 1 only: detection, visibility, guards).

Delivery: the probe and the `stack_api` run-context fact (Decision 1) ship first; the snapshot visibility (Decision 2) and the three guards (Decision 3) are specified here and ship in the follow-up slice tracked by #1802. Slice 3 (#1743) adds creating or extending a native stack for a stacked child (`scripts/stack-native.ts`). Slice 4 (#1773) adds bottom-only `merge-async` (`merge_stacks`, `scripts/merge-stacks.ts`) and `merge_after` mapping with manual fallback.

## Context

Blackhole stacks by hand (ADR-051): the child targets the parent's branch, a squash-merged parent leaves the child CONFLICTING, and recovery is a replay merge plus a PATCH retarget. GitHub now has a REST stack API (`/stacks`, `merge-async`). `GET /repos/{o}/{r}/stacks` answered 200 on both campaign repos, a public one and a private Free-plan one (2026-11-29, 2026-12-01), but GitHub's documentation does not state plan or private-repo support. Other lanes (Cursor, owner sessions) already build native stacks that Blackhole neither creates nor reads. Constraints: owner ruling R-005 (stacking is the only behavior, no toggle, never by rebase or force-push), V-STACK-03 (no config key with a `stack` segment), ADR-051 D4 (nothing rebases a stacked branch).

## Decision

1. **Detect, never configure.** One read-only probe, `GET repos/{repo}/stacks?per_page=1`, records `stack_api` in the run context as `available` (200), `unavailable` (404/410) or `unknown` (403, 422, 5xx, network). Only `available` enables anything native; `unknown` behaves as `unavailable` for the turn but is never recorded as `unavailable`. No config key is added.
2. **See every lane's stacks.** When `available`, the open-PR snapshot records `nativeStack {number, position, size}` per open PR, with membership from the API and order from the base/head chain. Any non-linear shape (fan-out, fork head, cross-repo member) is non-native for guard purposes and fails closed to the manual path.
3. **Three guards, one seam** (`scripts/lib/native-stack.ts`): Blackhole never PATCH-retargets a native member; merges a native member only when it is the bottom; and offers a native member as a stack parent only when it is the top. A non-member, or a run whose probe is not `available`, behaves exactly as before.
4. **Base-branch stacking stays the only path Blackhole creates.** Native creation (`POST /stacks`) and `merge-async` are not part of this decision; each needs the live observations of the slice-2 write probe and a follow-up amendment here.
5. **R-005 compliance.** There is no toggle: the fallback is selected by what the repo answers, not by a key, and `stacking-only.check.ts` keeps enforcing it. Blackhole itself never rebases or force-pushes (ADR-051 D4 unchanged for Blackhole's own actions). Whether a GitHub server-side restack of a native member is acceptable under D4 is recorded as accepted in principle by the owner's concept approval and made operative only by slice 3, on slice 2's evidence.

## Alternatives Considered

| Option | Why not |
|---|---|
| A: awareness only, never create | Fixes the blind spot but leaves Blackhole's own squash-parent CONFLICTING rounds; it is slice 1 of the chosen path, not the end |
| B: stack-level `merge-async` on the top PR | One call lands every PR below, bypassing per-PR CI, LGTM, merge-risk and review gates and able to sweep a foreign lane's PR into a Blackhole merge |
| A config key (`native` on/off) | Forbidden by R-005 and V-STACK-03; also wrong, since availability is a property of the repo, not a preference |
| Treat 403 as `unavailable` | A transient or token-scope 403 would be cached as "feature absent" and silently disable native handling; `unknown` keeps the next probe honest |

## Consequences

- Positive: Blackhole stops fighting native stacks it did not create; the fallback is the existing, tested path, so a failed probe changes nothing; no new config surface.
- Negative: one extra REST read per snapshot on repos where the API answers; a `stack_api` of `unknown` hides native stacks from the guards for that turn, so an unobserved native stack can still be retargeted until the next successful probe.
- Maintenance: the `/stacks` row shape is held in one captured fixture; GitHub changing it fails that fixture test, not a campaign turn.

## Post-acceptance amendments

- 2026-12-03 (issue #1743, slice 3): Decision 4 is relaxed for creation. `scripts/lib/native-stack.ts` (`decideNativeStack`, `applyNativeStack`) now creates a native stack with `POST /stacks`, or appends with `POST /stacks/{n}/add`, for the child of a stacked PR, only for a linear chain of same-repo PRs on the target branch and only when `stack_api` is `available`; every other case, and any 403, 409 (after two retries) or 422, is the `manual` verdict and leaves the base-branch stack untouched. R-005 re-check: there is still no toggle (availability is probed, `stacking-only.check.ts` is unchanged), Blackhole itself never rebases or force-pushes, and the server-side restack of a native member after the bottom merges is accepted under Decision 5 on the slice-2 live write probe (the next member was retargeted and rebased by GitHub, `mergeable: true`, not CONFLICTING). `merge-async` stays out of scope (slice 4, #1773).
- 2026-12-04 (issue #1773, slice 4): Decision 4 now includes bottom-only merge transport. `merge_stacks` and `scripts/merge-stacks.ts` enqueue `PUT /pulls/{n}/merge-async` only when `guardNativeMember('merge')` allows (position 1); every other PR keeps the sync merge path. A `pending` poll is never written as merged; mid-stack merges stay refused. `mapStackMergeAfter` unions `merge_after` with `stacked_on` for both native and manual stacks so V-STACK-02 merge-time ordering stays the same when native creation falls back to manual.
- 2026-12-11 (issue #2255, fold delivery): `scripts/lib/native-stack.ts` (`dissolveNativeStack`) sends `DELETE /stacks/{n}` before a top PR of a native stack is folded into the target branch. No observation of that endpoint exists in this ADR or the repo, so its answer is never trusted: a 2xx, 404 or 410 counts as dissolved only when a re-read of the open stacks shows the PR is no longer a member, and any other answer or an unreadable re-read refuses the fold. A live write probe of the endpoint is still owed before this stops being a guess.
