---
type: analysis
summary: "Investigation of issue 1630: which GitHub, Gitea and GitLab endpoints can carry queue dependencies and epic parents, what failure each one reports, and the read-back and merge semantics a mirror must respect"
status: current
review_trigger: "on issue-close #1630"
created: 2026-12-01
last_updated: 2026-12-01
---

# Investigation - issue #1630

Base `a38f07f56`. Question set: can the queue DAG be mirrored as native edges and sub-issues, how does each backend fail, and what must read-back never do.

## Evidence

1. **Availability.** The `blocked_by` and `sub_issues` lists answer HTTP 200 on the public repo `CorentinLumineau/blackhole` and on the private repo `CorentinLumineau/monorepo` (Free personal account), checked 2026-11-29. `GET .../issues/{n}/parent` answers 404 for an issue without a parent, so a 404 there is ambiguous and must not be the availability probe. The probe is the parent's `sub_issues` list.
2. **Failure vocabulary already in the code.** `isUnavailable` (`scripts/lib/forge-adapter/dependencies.ts:124`) accepts only `HTTP 404` or `HTTP 410` as "no such feature"; a 403 (rate limit, token scope) throws. The sub-issue channel reuses this predicate unchanged rather than defining a second one.
3. **Identity.** Both native writes name the other issue by its global `id`, not its number (`github.ts:216-219` reads the blocker first and refuses a PR). Sub-issue writes need the same read of the child; that is two calls per added edge.
4. **One parent per child.** GitHub refuses a second parent unless `replace_parent` is set. The mirror never sets it: a child already parented elsewhere is reported as a failed row for the owner to resolve, never silently re-parented.
5. **Scheduling must not change.** `epic_parent` is non-blocking in the queue (`queue-dag.md`, `scripts/lib/stack-parent.ts` ignores it, `campaign-status/board.ts:80` only displays it). A forge-side sub-issue edge therefore reads back into `epic_parent` and never into `depends_on`.
6. **Two syncs write `epic_parent` today.** `scripts/lib/forge-sync.ts:156` overwrites the queue value whenever the body has `Part of #N`. A forge-side removal while the body line remains is therefore corrected by the body on the next forge sync; the mirror re-pushes it. Removing a parent means editing the `Part of` line, the same rule section 6.5 already states for dependencies.
7. **Gitea and GitLab.** Gitea has issue dependencies at `repos/{o}/{r}/issues/{n}/dependencies` (already used) but no sub-issue API. GitLab joins dependencies on merge requests, so a pre-PR issue has no native edge there, and its hierarchy is Premium work-item children. All three outcomes are reported as an explicit skipped row (`unsupported`), never as silence and never as an error.

## Conclusions fed to the design

- Reuse `getDependencies`/`setDependencies` for pre-PR edges by letting `DependencyTarget.pr` be null; no second dependency code path.
- Add a small sub-issue surface to the adapter (read children of a parent, add, remove) that mirrors the dependency channel's shape and failure rules.
- Bound calls per sync with fixed constants and a `read_at` rotation.
