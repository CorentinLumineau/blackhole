---
type: research
summary: "What GitHub documents and what was observed about the stacked-PR REST API for issue #1626: endpoints, merge semantics, plan/private-repo availability evidence and the gaps only a live write probe can close"
status: current
review_trigger: "on GitHub documenting plan or private-repo availability, or on the slice-2 live write probe result"
created: 2026-12-01
last_updated: 2026-12-01
issue: 1626
---

# Research: GitHub stacked-PR REST API (issue #1626)

## Documented

- Endpoints: `GET` and `POST /repos/{o}/{r}/stacks`, `GET /stacks/{n}`, `POST /stacks/{n}/add`, `POST /stacks/{n}/unstack`, `PUT /pulls/{n}/merge-async` (202 plus `uuid`, polled at `GET .../merge-async/{uuid}`, kept 24 hours). Docs: docs.github.com/en/rest/pulls/stacks and /pulls/pulls.
- `POST /stacks` requires each PR's base ref to equal the previous PR's head ref, so a native stack is linear and same-repo.
- The sync `PUT /pulls/{n}/merge` is documented as not supporting stacked PRs. `merge-async` merges every open PR below the target; `merge_method`, `commit_title` and `commit_message` are only supported for direct merges.
- The `gh` default API version (2022-11-28) is sufficient for the read endpoint.

## Not documented

Plan or private-repo support, and the permissions the write endpoints need. Whether the feature is generally available is also unstated; a campaign tag in a URL suggests public preview.

## Observed (read-only)

The list endpoint answers 200 on a public repo and on a private Free-plan personal repo. A row has `open`, `base.ref` and `pull_requests[]` (`number`, `state`, `draft`, `merged_at`, `head.ref`, `head.sha`). Other lanes' stacks exist in both repos and none sits on `blackhole/issue-*` branches. Merged members each had `base: main` at merge.

## Consequences for the design

Availability is a per-repo observation, so it is probed, never assumed or configured (ADR-078). A 404 is the only answer read as "absent"; 403, 422, 5xx and network failures are unknown. Merge semantics, restack behavior and write permissions cannot be settled from reads, so native creation and `merge-async` are gated on a live write probe on a throwaway base branch.
