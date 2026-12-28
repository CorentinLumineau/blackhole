---
type: review
summary: "Review artifact for issue #3875 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3875
---

# Review: `antigravity/issue-3875` (92035e5)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #3890, branch `antigravity/issue-3875`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #3875 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/checks/new-file-test-pairing.check.ts:34` | V-TEST-10 | **WARN** | The detector no longer catches untested new JavaScript, .mts/.cts or .tsx source. Input, using the real tree of origin/main: add scripts/lib/new-helper.cjs (or .mjs) with no test. origin/main returns ["scripts/lib/new-helper.cjs"] and returns [] once scripts/lib/new-helper.test.ts is touched, so that flag was correct and could be satisfied. The head returns [] in both cases. The repository already pairs such a source with a test (scripts/lib/release-cadence-issue.cjs with release-cadence-issue.test.ts). A .tsx, .jsx, .js, .mts or .cts file added to scripts/checks goes silent the same way. As a result, the reviewer's new-file pairing backstop gives no signal for these files. The comment at line 124 and the description justify the change as removing false flags and give .md, .json, .sh and .d.ts as examples. The issue's two scenarios need only that, and the reason does not hold for a .cjs file, whose flag was not false. Counter-argument for the verifier: the issue's fix direction prescribes exactly endsWith('.ts'), and the CLI is advisory (ok is always true). Also note that .sh files under scripts/ are paired with .test.ts files today (for example scripts/pr-lint.sh) and are silent at the head too; the issue names .sh as non-source, so that part is intended. Possible fix: accept JavaScript and TypeScript extensions, exclude declaration files (.d.ts, .d.mts, .d.cts), and add a test that an untested new .cjs file is still reported. |
