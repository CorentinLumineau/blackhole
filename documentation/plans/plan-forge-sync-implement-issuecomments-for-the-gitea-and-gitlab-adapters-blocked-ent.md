---
type: plan
summary: "Implement issueComments for the Gitea and GitLab adapters so the blocked-entry owner-decision recheck works off GitHub"
status: archived
outcome: implemented
review_trigger: "on issue-close #2124"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2124

## Objective
Implement the optional `ForgeAdapter.issueComments` (`scripts/lib/forge-adapter/types.ts:280`) for the Gitea and GitLab adapters so the owner-decision recheck in `scripts/forge-sync.ts:100` (`adapter.issueComments?.bind(adapter)`) works on those forges. Gitea reads `repos/{slug}/issues/{n}/comments?limit=100`, GitLab reads `projects/{id}/issues/{n}/notes?per_page=100`; each `upsertStateComment` reuses the same list call (the GitHub adapter's shape, `github.ts:245-257`).

Escalated from Quick to Standard: the STRIDE-lite screen answered "yes" to authorization. `forge-sync.ts:108` releases a blocked entry only when `authorAssociation` is OWNER, MEMBER or COLLABORATOR, and Gitea/GitLab comment payloads carry no author-association field. Returning `null` would leave AC1 unmet; guessing it would let any commenter release an entry. The adapter must derive the association from the author's repo permission.

Pareto: issue-stated priority 24 (below the gate of 30). The issue is already filed and labelled `blackhole/backlog`, is the promised follow-up of the shipped #2113 (closed), and `src/references/forge-sync.md:182` documents the gap; proceeding as a bounded exception (precedent: `documentation/plans/windows-gh-gt-stub-tests.md`).

## Touch-Paths
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/gitea.test.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- `src/references/forge-sync.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched (AC3): `scripts/forge-sync.ts`, `syncQueue`, `scripts/lib/forge-adapter/types.ts` (the optional method and `IssueComment` already exist).

## Documentation Impact
- `src/references/forge-sync.md:182`: drop "(GitHub only until the Gitea and GitLab adapters implement `issueComments`)"; state that Gitea and GitLab derive the association from the author's repo permission.
- `ARCHITECTURE.md`, `DESIGN.md`, ADRs: None, no contract or decision changes (ADR-027 interface is unchanged; the method is already optional).

## Critical Files
- `scripts/forge-sync.ts`
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/forge-adapter/github.ts`

## Codebase Conventions
- Adapter reads go through `runGtApiJson` (`gt-cli.ts:79`, returns `{ data, headers }`) and `glabApiJson` (`glab-cli.ts`, returns parsed JSON or null); a failed call throws, never an empty list.
- `upsertStateCommentWithOps` (`phase.ts`) takes a `listComments` op returning `{ id, body }`; GitHub feeds it from `issueComments` (`github.ts:257`). Do the same: one list call, two consumers.
- Tests mock the CLI wrapper per file (`mock$` / `mockGlab` helpers in the existing `gitea.test.ts:635` and `gitlab.test.ts:507` cases); extend those helpers, no new harness.
- Gitea REST uses `login`; GitLab notes use `author.id` / `author.username` and default to newest-first, so request `sort=asc&order_by=created_at` to honour "oldest first" (`types.ts:280`).

## Database/API Schema Changes
None to the adapter contract. Mapping baseline (the one new decision):

| Forge | Permission source | Mapping to `authorAssociation` |
|---|---|---|
| Gitea | `GET repos/{slug}/collaborators/{login}/permission` -> `permission` | `admin`/`owner` -> `OWNER`; `write` -> `COLLABORATOR`; `read`/`none` -> `NONE` |
| GitLab | `GET projects/{id}/members/all/{author.id}` -> `access_level` | `>=50` -> `OWNER`; `>=30` -> `COLLABORATOR`; below, or HTTP 404 (not a member) -> `NONE` |

A GitLab system note (`system: true`) and a comment with no resolvable author map to `null`. Lookups are memoized per author within one `issueComments` call. Any other lookup failure (non-404) throws, so the entry stays blocked and the read repeats next sync (AC2). `createdAt` comes from `created_at` on both forges.

## Threat Model
| STRIDE | Threat | Severity | Status |
|---|---|---|---|
| Spoofing | A comment body forges "Owner decision PD-NN"; the release trusts only the association, which the adapter derives from the author's forge-reported id/login, never from the body | High | Mitigated (association from permission API keyed by the comment's author field) |
| Tampering | A non-collaborator posts a decision comment to release a blocked entry | High | Mitigated (`NONE`/`null` is rejected by `OWNER_ASSOCIATIONS` at `forge-sync.ts:108`; test with a read-only author) |
| Repudiation | Release not attributable | Low | Accepted Risk (queue notes record `recheck-released owner-decision PD-NN`, unchanged) |
| Information Disclosure | Permission lookups expose member lists | Low | Mitigated (only the single permission of comment authors is read, with the CLI's existing token; nothing is logged or stored) |
| Denial of Service | Up to 100 comments x distinct authors -> many API calls per issue | Medium | Mitigated (memoized per distinct author; `BLOCKED_RECHECK_COMMENT_CAP` already bounds issues read per sync) |
| Elevation of Privilege | Permission-lookup error silently treated as `OWNER`, or an unknown permission string mapped upward | High | Mitigated (unknown values and system notes map to `NONE`/`null`; non-404 failures throw; tested) |

## Execution Strategy & Stop Conditions
- If `gt api repos/{slug}/collaborators/{login}/permission` is not reachable through `runGtApiJson` in the existing mock, then halt and add the endpoint to the test helper rather than adding a second transport.
- If the permission mapping needs any value outside the table above, then stop and ask via `[NEEDS CLARIFICATION]`; never widen to `OWNER`.
- If the diff touches `scripts/forge-sync.ts` or `types.ts`, then revert that hunk (AC3).
- If the build-generated trees differ after `bun run build` beyond the `forge-sync.md` sentence, then stop and inspect before committing.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/forge-adapter/gitea.test.ts scripts/lib/forge-adapter/gitlab.test.ts` before editing. — **AC**: pass/fail counts quoted in the completion evidence.
- [ ] **Write failing tests (Gitea)**: in `gitea.test.ts` add cases mirroring `github.test.ts:286-299`: lists oldest first with id/body/createdAt, endpoint is `repos/owner/repo/issues/78/comments?limit=100`; an admin author -> `OWNER`, write -> `COLLABORATOR`, read -> `NONE`; a repeated author triggers one permission call; a failed list throws; a non-404 permission failure throws. — **AC**: `bun test scripts/lib/forge-adapter/gitea.test.ts -t issueComments` fails before implementation (method missing) and passes after.
- [ ] **Write failing tests (GitLab)**: in `gitlab.test.ts` the same shape: endpoint `projects/group%2Fproject/issues/7/notes?per_page=100&sort=asc&order_by=created_at`; `access_level` 50/30/20, a 404 member -> `NONE`, `system: true` note -> `null`; failed read throws. — **AC**: `bun test scripts/lib/forge-adapter/gitlab.test.ts -t issueComments` fails before and passes after.
- [ ] **Implement Gitea `issueComments`** in `gitea.ts`: a private raw list helper (the existing `listComments` body at `gitea.ts:404`, now also returning `created_at` and `user.login`), `issueComments` = raw list + permission mapping, and `upsertStateComment`'s `listComments` reading the raw helper (no permission calls on the upsert path). — **AC**: Gitea tests green; the existing `upsertStateComment` test at `gitea.test.ts:635` still passes unchanged and makes no `collaborators` call.
- [ ] **Implement GitLab `issueComments`** in `gitlab.ts` the same way over `notes` (`gitlab.ts:361`). — **AC**: GitLab tests green; existing `gitlab.test.ts:507` case passes unchanged and makes no `members/all` call.
- [ ] **Owner-gating end to end**: add one test per adapter feeding `issueComments` output through `OWNER_ASSOCIATIONS` semantics (read-only author's "Owner decision PD-5" comment yields association `NONE`; admin author yields `OWNER`). — **AC**: both tests green; they assert the association value, not only the list shape.
- [ ] **Docs**: edit `src/references/forge-sync.md:182` and run `bun run build`. — **AC**: `grep -c "GitHub only until" src/references/forge-sync.md` returns `0` (scope: that file and its generated trees, no exemptions); `git diff --stat` shows only the files in Touch-Paths plus generated trees.
- [ ] **Verify Integrity**: run the two adapter test files, `bun run typecheck`/lint per `package.json` scripts, and confirm `git diff --name-only` excludes `scripts/forge-sync.ts` and `types.ts`. — **AC**: all green, output quoted; no excluded file in the diff.

## Sprint Contract
Per-task ACs above are the contract. Issue ACs map as: AC1 -> Gitea/GitLab association tests plus the existing `forge-sync` release path (no change there); AC2 -> failed-read and non-404 permission-failure tests; AC3 -> the diff-name check in Verify Integrity.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | PASS |
