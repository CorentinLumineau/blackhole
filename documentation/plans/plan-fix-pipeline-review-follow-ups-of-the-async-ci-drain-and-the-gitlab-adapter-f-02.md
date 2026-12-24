---
type: plan
summary: "Review follow-ups of the async CI drain and the GitLab adapter: a moved head is unread, no deprecated glab flag, three texts"
status: archived
outcome: implemented
review_trigger: "on issue-close #3161"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3161"
track: quick
supersedes_adr: null
---

# Plan - Issue #3161

Written during the review of the pull request, not before it: the issue groups five ledger rows of a few lines each.

## Objective
The CI drain never records one commit's checks on another, and the adapter and three reference texts match what `glab`, GitLab and the code do.

## Touch-Paths
- `scripts/ci-drain.ts`
- `scripts/ci-drain.test.ts`
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- `src/references/forge-channels.md`
- `src/references/decision-parking.md`
- `src/references/merge-gate.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The three reference texts are part of the issue.

## Root cause
`prChecks` takes a pull request number, so on GitLab and Gitea its answer belongs to the head of that moment, not to the head the drain read before it.

- **Chosen**: read the head again after the checks and leave the pull request unread when it moved.
- **Rejected**: a checks read by commit on every adapter. It changes the `ForgeAdapter` interface and its fakes for one caller.
- **Corrected in review**: ledger row F-02125 said that a GitLab project setting forces the branch deletion. GitLab's merge service reads the merge request's own flag, and the project setting only pre-fills it. The text says that now.

## Task Breakdown
- [ ] **Drain**: a second head read on a forge whose checks are not read by commit. — **AC**: a push between the two reads lists the pull request in `unread` and leaves `ci_watch` as it was; an unchanged head is recorded.
- [ ] **GitLab lists**: drop `--opened`. — **AC**: open lists pass no state flag, for issues and for merge requests.
- [ ] **Texts**: the three sentences. — **AC**: each one matches the code or GitLab's source, and `bun run build` leaves the tree clean.
