---
type: research
summary: "What GitHub documents and what was observed about the stacked-PR REST API for issue #1626: endpoints, merge semantics, plan/private-repo availability evidence and the live write probe that settled U1-U4"
status: current
review_trigger: "on slices 3 and 4 landing or on GitHub documenting stack permissions"
created: 2026-12-01
last_updated: 2026-12-03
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

## Observed (live write probe)

One probe on 2026-12-03 in `CorentinLumineau/blackhole` (public), on throwaway branches `stack-probe/{base,a,b}` (base cut from `main`, `a` from base, `b` from `a`; PR A on base `stack-probe/base`, PR B on base `stack-probe/a`; stack `[A, B]` created with `POST /stacks`). No PR targeted `main`; branches and PRs were removed afterwards. Token: classic OAuth token via `gh` with scopes `admin:gpg_key, gist, read:org, repo, workflow` (value never recorded).

| ID | Question | Call | Observed | Source |
|----|----------|------|----------|--------|
| U1 | Does the stack restack after the bottom is squash-merged? | `PUT /pulls/A/merge-async` squash, polled to terminal, then `GET /pulls/B` and `GET /stacks?pull_request=B` | Poll 1: `{"status":"merged","details":{"message":"Pull request was merged."}}`. B was retargeted automatically: `base.ref` went `stack-probe/a` to `stack-probe/base`, `head.sha` changed `6558db3f...` to `57f72555...` (rebased), `mergeable: true`, `mergeable_state: unstable` (no CI), `state: open`. The stack stayed `open: true` with A `closed`/merged and B `open`. Not CONFLICTING. | live 2026-12-03 |
| U2 | Does the sync merge work on a stack bottom? | `PUT /pulls/A/merge` `merge_method=squash` | 403 Forbidden: "Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead." Async path: `PUT /pulls/A/merge-async` answered 202 `{"status":"pending","details":{"message":"Merge request enqueued.","uuid":...,"merge_method":"squash","expected_head_sha":...}}`. | live 2026-12-03 |
| U3a | Read stack from the bottom PR | `GET /stacks?pull_request=A` | 200; one row `{open: true, base: stack-probe/base, pull_requests: [A, B]}` | live 2026-12-03 |
| U3b | Read stack from a member | `GET /stacks?pull_request=B` | 200; same row, same two members | live 2026-12-03 |
| U3c | Change the base of a member | `PATCH /pulls/B` `base=stack-probe/base`, then `base=stack-probe/a` | Both 422 "Validation Failed", error on field `base`: "Cannot change the base branch because the pull request is part of a stack." The stack is unchanged after each call (no silent unstack). | live 2026-12-03 |
| U4a | `POST /stacks` permission | `POST /stacks` | 201; `X-Accepted-GitHub-Permissions` header absent; `X-Accepted-OAuth-Scopes` empty; token scopes as above | live 2026-12-03 |
| U4b | `PUT merge-async` permission | `PUT /pulls/A/merge-async` | 202; `X-Accepted-GitHub-Permissions` header absent; `X-Accepted-OAuth-Scopes` empty | live 2026-12-03 |
| U4c | Sync merge permission | `PUT /pulls/A/merge` | 403 for the stack reason above, not a permission reason; header absent | live 2026-12-03 |
| U4d | `PATCH /pulls` permission | `PATCH /pulls/B` | 422 for the stack reason above; header absent | live 2026-12-03 |
| U4e | `POST /stacks/{n}/unstack` permission | `POST /stacks/1891/unstack` | 200; header absent; `X-Accepted-OAuth-Scopes` empty | live 2026-12-03 |
| U4f | Ref create and delete | `POST` and `DELETE /git/refs` | 201 and 204; `X-Accepted-OAuth-Scopes: repo`; `X-Accepted-GitHub-Permissions` absent | live 2026-12-03 |
| U4g | Private Free repo (`CorentinLumineau/monorepo`): read-only evidence, no write exercised | `GET /stacks`; `POST /stacks` with an invalid payload | GET 200 with rows; invalid POST 422 "object is missing required key: pull_requests" (validation error, not 404, so the endpoint exists there). A private-repo write was not exercised. | live 2026-12-03 |

Other facts seen: stack ids share the PR number space (the stack was `1891` after PRs `1889` and `1890`); `POST /stacks` with a repeated `pull_requests[]` form field was accepted; `GET /stacks?pull_request=N` after the stack ended returns the row with `open: false`.

Not settled: fine-grained token and GitHub App permission names (`X-Accepted-GitHub-Permissions` was never sent, so no permission string could be read), and any write on a private repo.

## Consequences for slices 3 and 4

- Safe to enable: creating a stack with `POST /stacks`, reading it with `GET /stacks?pull_request=N`, and merging the bottom with `merge-async` followed by a poll. GitHub retargets and rebases the next member itself, so a slice that restacks by hand after a bottom merge would race GitHub.
- Never use the sync merge on a stack member; it answers 403.
- Never retarget a stacked member with `PATCH base`; it answers 422. Changing a stack means `unstack` first, then rebasing and recreating.
- Stays gated: private-repo writes (existence of the endpoint is shown, behavior is not), and any assumption about fine-grained token permissions. Slices 3 and 4 must treat a 403 or 422 from a write as "unknown", not as "absent".
