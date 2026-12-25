---
type: review
summary: "Review artifact for issue #3198 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3198
---

# Review: `claude/issue-3198` (e474e66)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3241, branch `claude/issue-3198`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3198, 1 deferred |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/ci-watch.ts:76` | NONE | **INFO** | watchedPrs turns a cross-repo queue key such as 'x#7' into NaN. When that entry has a pr and a read exists for it, planCiDrain throws "TypeError: undefined is not an object (evaluating 'issues[String(n)].ci_watch')". Executed on the head. watchedPrs returns the same [[50,[2,null]]] on the base and planCiDrain is not changed by this diff. Other readers guard with isSameRepoKey. |
| 2 | `scripts/lib/record-ci-fix.ts:69` | NONE | **INFO** | Follow-up of F-00062, which closed as a documented known limit: planRecordCiFix refuses a round only for an issue that waits for the owner (isPrHeld). It accepts one for an issue with a waiting-on-trunk-fix note and replaces that note with ci-red. A round recorded through a sibling issue is counted on all issues of the pull request while the trunk hold lets no worker start. Only the text of ci-diagnosis.md prevents both. Fix: refuse the round while any open issue of the pull request has a trunk wait. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/doc-index-generate.ts:108` | UNCODED | WARN | `renderRootIndexFile` keeps the first two lines of `documentation/INDEX.md` as the title block without looking at them. A merge that loses the title is not noticed, and the next regeneration breaks the table.

Executed on main at d4f6f2e63, where #3234 had lost the title: `generate-doc-index.ts --check` exits 0 on the file without a title; `--write` then keeps the table header as the title and writes a second header below it; only after that does `--check` exit 1. #3232 brought the title back on main, so only the weakness of the generator is left.

Fix: keep a title block only when the first line is a heading, else write the default title; let `--check` refuse a file without a title. | #3240 |
