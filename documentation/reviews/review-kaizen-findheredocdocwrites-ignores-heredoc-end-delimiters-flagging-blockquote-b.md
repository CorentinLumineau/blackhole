---
type: review
summary: "Review artifact for issue #3851 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3851
---

# Review: `antigravity/issue-3851` (8046683)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3861, branch `antigravity/issue-3851`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #3851, 5 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/checks/prose-heredoc.check.ts:24` | V-DOCFACT-01 | WARN | The code comment (`so a misread opener cannot hide a write`) and the Root-Cause Decision Record's why_this_fix (`An opener in a comment, or one whose delimiter is misread, hides nothing`) are not true at this head. `true;# cat <<EOF` is an opener in a comment, and it hides a following `cat <<'EOF' > documentation/c.md` ([] at head, [2] on main). Correct both texts, or make them true by fixing the V-TEST-10 finding. | #3914 |
| 2 | `scripts/checks/prose-heredoc.check.ts:30` | V-DOCFACT-01 | WARN | F-00032 still open. Two sentences are false at this head. (1) Code comment, lines 30-32: a misread opener's 'closing delimiter is then missing or belongs to a later heredoc'. It can also be a bare word line such as `done` that no heredoc opens. (2) Root-Cause Decision Record: '`cat <<` in a comment or in a quoted string on its line opens nothing'. A same-line string holding `$(`, a backtick or an escaped quote before `cat` can still open a body. Correct both texts so they match the limitation sentence the record already states. | #3914 |
| 3 | `scripts/checks/prose-heredoc.check.ts:19` | V-PARETO-02 | WARN | The quote pattern `"[^"]*"` added by the fix commit ends a string at an escaped quote. False positive: `echo "a \"b\" c" && cat <<'EOF' > /tmp/a` with body `> documentation/x` reports [2] (315d22d63: []). Misread opener: `echo "say \"cat <<done now"` opens a body and hides a later mv before `done`. Using `"(?:\\.\|[^"\\])*"`, the form redirectsToFile already uses in scripts/lib/eval/shell-command-analysis.ts, gave [] and [6] on those two inputs in a probe. It does not address the `$(` or backtick cases. | #3914 |
| 4 | `scripts/checks/prose-heredoc.check.ts:37` | V-PARETO-02 | WARN | Trade-off of the fix commit, disclosed in the record: any `<<` in a safe body leaves the whole body checked, so the issue's false positive returns for such bodies. A /tmp heredoc holding `> documentation/guide.md was updated` and `x << y` reports [2] (315d22d63: []). It fails closed and the live tree has no violation. No change is needed in this pull request. | #3914 |
| 5 | `scripts/verify.prose-heredoc.test.ts:171` | V-TEST-05 | WARN | The test titled 'a body with a heredoc of its own stays checked' has no assertion that depends on that: with the `<<` guard removed it still gets [] and [6]. It is not V-TEST-11, because its line-number assertion fails on main ([2] instead of [6]) and the guard is pinned by the spanning-string test at line 167 (guard removed: [] instead of [5]). Put a `> documentation/x` line in the outer body after the inner `B`, or retitle the test. | #3914 |
