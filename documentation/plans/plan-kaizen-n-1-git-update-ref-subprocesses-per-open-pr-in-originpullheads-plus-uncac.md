---
type: plan
summary: "The fake forge reads the heads and writes the refs of all open pull requests with a fixed number of git processes"
status: archived
outcome: implemented
review_trigger: "on issue-close #3277"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3277"
track: quick
supersedes_adr: null
---

# Plan - Issue #3277

## Objective
A `gh` call through the fake forge of the e2e suite reads the heads and writes the refs of the open pull requests with a fixed number of git processes, however many are open. A list that asks for files or commits still reads those per pull request.

## Touch-Paths
- `scripts/e2e-forge.ts`
- `scripts/e2e-forge.test.ts`

## Documentation Impact
None: the runbook of the e2e suite does not describe how the refs are read or written.

## Root cause
The head of each open pull request is read with two processes (the origin's URL and the branch), and each `refs/pull/N/head` is written with one more.

- **Chosen**: `originHeadsOnce` lists all branches at the first lookup of a call. Each `gh` call is its own process, and every head it reads is read before its merge writes, so one read is enough.
- **Chosen**: all refs go into one `git update-ref --stdin`. That write is all or nothing, so when it fails each ref is written on its own, as before.
- **Rejected**: the batched write alone, as the issue proposes. One ref that cannot be written, for a commit the origin lacks or a leftover lock, would then hold back all others.
- **Rejected**: `git update-ref --batch-updates`, which is not all or nothing. It needs git 2.50.
- **Rejected**: the same single read for the scenario runner. Its context lives for the whole scenario, and a push between two steps must be seen, so `originHeadSha` stays for it.

## Task Breakdown
- [ ] **Change and specs**. — **AC**: a list of the numbers of five open pull requests starts as many git processes as one of a single one; a ref that cannot be written leaves only itself unwritten; the single read gives what `originHeadSha` gives for existing, nested, missing and dash-leading names.
