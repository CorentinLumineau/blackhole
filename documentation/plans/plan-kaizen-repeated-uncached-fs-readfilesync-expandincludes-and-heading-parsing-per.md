---
type: plan
summary: "The V-code citation check reads and expands each cited file once"
status: archived
outcome: implemented
review_trigger: "on issue-close #3224"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3224"
track: quick
supersedes_adr: null
---

# Plan - Issue #3224

## Objective
`scanVcodeCitations` reads and expands a cited file once per scan, with the same verdicts.

## Touch-Paths
- `scripts/checks/vcode-citation.check.ts`
- `scripts/verify.vcode-citation.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None: an internal check, same output.

## Root cause
The scan reads a file for each table row that cites it. 77 of the 154 citations name `reviewer.md`, which expands to all its audit modules each time.

- **Chosen**: a map from path to expanded text, inside one scan. The check took 141 to 169 ms and takes 50 to 84 ms.
- **Rejected**: keep the parsed headings too, as the issue proposes. `resolveSection` is exported and takes text; a second cache would change its form for a few milliseconds.
- **Rejected**: a cache at module level. A spec or a watcher that changes a file between two scans would read old text.

## Task Breakdown
- [ ] **Change and spec**. — **AC**: a file cited by three rows is read once; each row is still judged on its own section; the existing specs pass unchanged.
