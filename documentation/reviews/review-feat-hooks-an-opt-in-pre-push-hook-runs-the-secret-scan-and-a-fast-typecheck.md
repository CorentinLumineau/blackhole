---
type: review
summary: "Review artifact for issue #3209 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3209
---

# Review: `claude/issue-3209` (a09a852)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #3258, branch `claude/issue-3209`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #3209 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `.githooks/pre-push:24` | V-PARETO-02 | **WARN** | New in this head: every push that sends a commit is refused on a clone with the usual pair 'read over https, push over ssh' for ONE repository: `url.<https>.insteadOf <ssh>` plus `url.<ssh>.pushInsteadOf <https>`, with an https remote. The push URL is then the ssh one, `git ls-remote --get-url` gives the https one, and line 24 refuses. Reproduced with local paths on git 2.56 and 2.43: this head exits 1 without a scan; the hook of round 1 passed after one scan. The push fails closed and README line 306 names the refusal, so nothing leaks. But the message shows no way out, and that person has to drop the rule or use --no-verify, which skips the secret scan. Likelihood is low: it needs both rules, and no non-test script or workflow here sets an insteadOf rule. A fix I ran on both gits: put `-c "url.$2.insteadOf=$2"` on all three calls (get-url, ls-remote, fetch). A clean push of the pair then passes, a leak in it is refused, and a mirror that already holds the leak is refused too. Keep the get-url check: without it, a rule on the full URL ties with the added one and the leak goes out unscanned. The `-c` form refuses a URL that holds `=`; GIT_CONFIG_COUNT/KEY/VALUE should avoid that (not run in the hook). Alternative: name the pair in the README and the way out in the message. |
