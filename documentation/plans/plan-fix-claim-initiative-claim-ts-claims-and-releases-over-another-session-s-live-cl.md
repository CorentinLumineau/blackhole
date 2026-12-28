---
type: plan
summary: "A claim marker of another session of the same lane holds the issue"
status: archived
review_trigger: "on issue-close #3744"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3744"
outcome: implemented
track: standard
route: {"task_type":"bugfix","plan_mode":"full","security_review_required":true}
---

# Plan - Issue #3744

## Objective
`initiative-claim.ts` leaves an issue alone, on claim and on release, while the live marker comment of another session of the same lane holds it.

## Record
This record was written after the implementation; it is not a plan that preceded the code. The implementation is PR #3745, branch `claude/issue-3744`, reviewed heads `6d6448faf061511f15668283c3ace79c4d7caa6f` and, after the fixes, `0e134abc7a0d78ef7c44c956a10c6f55cdb9fd81`.

## Root cause
The command read only the lane label and the claim ref. Neither names the session, so a session could not see that another session of its own lane held the issue.

## Design decisions
- **Read the marker comment before any label write.** The oldest live marker of the lane wins; the comment id breaks a tie; a marker counts for 3 h 30.
- **Session identity** is `--session`, else `T3CODE_THREAD_ID`, else `CLAUDE_CODE_SESSION_ID`. With none, every live marker counts as foreign.
- **Whose marker counts**: the owner, members, collaborators, and the logins in the new key `trusted_marker_authors`. It is separate from `trusted_authors`, which makes a login's issue text campaign work.
- **An author whose access cannot be read counts as unknown, and a live marker of an unknown author holds.** Ignoring it could let two sessions work on one issue. The cost is that an outside commenter can block a claim on such a repository while the marker is live.
- **Alternatives set aside**: a label per session (new labels and their cleanup), and a claim ref per marker (this command would own claims that a host posts and releases itself).

## Touch-Paths
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `scripts/lib/initiative-claim.ts`
- `scripts/lib/claim-cli.ts`
- `scripts/lib/claim-marker.ts`
- `scripts/lib/author-trust.ts`
- `scripts/lib/forge-adapter/`: `types.ts`, `dependencies.ts`, `github.ts`, `github-rest.ts`, `gitea.ts`, `gitlab.ts`, and the tests of the three forges
- `src/references/config-template.md`
- `src/references/orchestrator-dispatch.md`
- `e2e/scenarios/initiatives-and-peers/golden/trace.json`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
`config-template.md` describes the new key. `orchestrator-dispatch.md` describes how a marker holds an issue.

## Critical Files
- `scripts/initiative-claim.ts`
- `scripts/lib/claim-marker.ts`
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/gitlab.ts`

## Codebase Conventions
- `isOwnerAssociation` decides who counts as an owner; no second list.
- One reader, `readLogins`, checks both login lists of the config.
- A failed forge read ends the command before any write.
- Owner decisions and acceptances still fail on an author whose access cannot be read; only the marker read accepts it.

## Database/API Schema Changes
- Config: the optional key `trusted_marker_authors`, a list of logins, default empty.
- Command: the optional flag `--session <id>`; the output gains `label_kept`.
- Adapter: `issueComments` takes two optional arguments and returns the comment author's login.

## Threat Model

| threat | risk | mitigation |
|---|---|---|
| Spoofing | an outside account posts a marker | it counts only for an owner, member, collaborator or listed login; the unreadable author is the stated exception |
| Tampering | a marker's fields reach a command or a label | the session id has a closed character set and is only compared |
| Repudiation | a dropped issue gives no reason | it is reported as `claimed-elsewhere`, a kept label as `label_kept` |
| Information disclosure | none: the command prints issue numbers and session ids already in public comments | - |
| Denial of service | a stale or hostile marker blocks an issue | it expires 3 h 30 after it was posted; where the author cannot be read, an outside commenter can post a new one |
| Denial of service | a crafted comment makes the marker pattern slow | the pattern stops at the next `<`, so it reads a comment in linear time |
| Elevation of privilege | a listed marker author gets work into the queue | the key only lets a login hold a claim |

## Issue acceptance criteria and their tests
In `scripts/initiative-claim.test.ts`, block `per-session claim markers`.

| criterion | test |
|---|---|
| Another session's live marker drops the issue as `claimed-elsewhere`, with no label | the claim cases, the tie and the lease included |
| `--release` keeps the label while another session's marker is live | the release cases, the claim ref included |
| No marker: unchanged behaviour | `with no marker at all, claim and release are unchanged`; the marker-free thread on a forge that refuses the author lookup |
| Waiting for the owner comes first | an issue that waits and carries a marker stays `unaccepted`, with no label or ref |

## Execution Strategy & Stop Conditions
- One worker, one pull request.
- If a marker had to be written by this command, stop: hosts own their markers.

## Rollback
Revert the merge of PR #3745. A config that sets `trusted_marker_authors` can drop the key; nothing else reads it.
