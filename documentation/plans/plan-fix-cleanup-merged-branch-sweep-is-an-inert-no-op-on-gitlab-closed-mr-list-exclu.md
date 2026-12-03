---
type: plan
summary: "Plan for #1819: list merged GitLab MRs for the closed state and map head sha and target branch"
status: archived
outcome: implemented
review_trigger: "on issue-close #1819"
created: 2026-12-03
last_updated: 2026-12-03
---
## Objective
Make the merged-branch sweep work on GitLab: `GitLabForgeAdapter.prList({state:'closed'})` must return merged and closed merge requests, and `mapMr` must carry the head sha and target branch so the sweep's tip-equality and stacked-child guards have data (issue #1819, deferred V-INT-01 from #1769).

## Touch-Paths
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Task Steps
1. In `GlabMrRow` add optional `sha` and `target_branch`.
2. In `mapMr` set `headRefOid` from `sha` and `baseRefName` from `target_branch`, only when present.
3. In `prList`, for `state: 'closed'` run `glab mr list` twice (`--merged`, `--closed`) and concatenate the mapped rows; other states keep their current flags (`--opened`, `--all`).
4. Add a unit test in `gitlab.test.ts` covering both flags, row order and the sha/target mapping.

## Acceptance Criteria
- **AC1**: `prList({state:'closed'})` invokes `runGlabJson` with `--merged` and with `--closed`; verified by the new `gitlab.test.ts` case asserting both flags were passed.
- **AC2**: the result is merged rows followed by closed rows (`[7, 8]` in the test).
- **AC3**: `mapMr` maps `sha` to `headRefOid` and `target_branch` to `baseRefName`; a row without them leaves both undefined (test asserts `prs[1].headRefOid` undefined).
- **AC4**: `open` and `all` states keep `--opened` / `--all` unchanged (existing adapter tests stay green in CI).
- **AC5**: committed build output under `plugins/` is regenerated to match the source (CI build-drift check green).

## Codebase Conventions
- Reuse `runGlabJson` and `mapMr`; no new helper (V-INT-02).
- Tests spy on `glabCli.runGlabJson` with `spyOn`, as the neighbouring adapter tests do.
- `ForgePr` optional fields are spread in only when present, so absent data stays `undefined`.
- Build output is generated, never hand-edited (`scripts/lib/build/targets.ts`).

## Risks
Two `glab` calls per closed listing double the page reads; the per-call limit stays `filter.limit`, so a full page of either list still trips the caller's truncation check.
