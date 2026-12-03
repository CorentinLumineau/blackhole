---
type: research
summary: "Research for issue 1630: GitHub native blocked-by and sub-issue REST endpoints answer on public and private Free-account repos, with the failure codes, identity and one-parent rules a queue mirror must respect"
status: current
review_trigger: "on issue-close #1630"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/investigations/investigation-issue-1630.md]
---

# Research - issue #1630: native dependencies and sub-issues over REST

Question (issue step 1): are GitHub native blocked-by edges and sub-issues available over REST on the public blackhole repo and on a private Free personal-account repo, and what must a one-way queue mirror with read-back respect?

## Findings

1. **Availability, re-verified 2026-12-03.** `GET repos/CorentinLumineau/blackhole/issues/1630/dependencies/blocked_by` and `.../sub_issues` return HTTP 200; `.../parent` returns 404 for an issue with no parent. The private Free-account monorepo answered 200 on both lists on 2026-11-29 (investigation note, evidence 1). The 404 on `/parent` is ambiguous, so the availability probe is the parent's `sub_issues` list.
2. **Failure vocabulary.** 404 and 410 mean the feature is absent (fail open, report); 403 (rate limit, token scope) must throw. This is the `isUnavailable` rule already in `scripts/lib/forge-adapter/dependencies.ts`.
3. **Identity.** Writes name the other issue by its global `id`, so each added edge costs one read of the target plus one write. Pull requests are refused as sub-issues.
4. **One parent per child.** A second parent is refused unless `replace_parent` is set; the mirror never sets it.
5. **Scheduling stays queue-owned.** A forge sub-issue edge reads back into `epic_parent` only (non-blocking); a forge blocked-by edge reads back into `depends_on` for queue issues only.
6. **Other backends.** Gitea has issue dependencies but no sub-issue API; GitLab joins dependencies on merge requests and hierarchy is Premium. Both are an explicit skipped row.

## Decision input

Proceed with the owner-approved scope (pre-PR blocked-by edges plus sub-issues, GitHub only, capped calls per sync). Design in staged ADR-079; evidence in the staged analysis and investigation notes.
