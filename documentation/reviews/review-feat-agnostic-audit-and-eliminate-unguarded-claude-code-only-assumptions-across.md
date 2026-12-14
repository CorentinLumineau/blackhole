---
type: review
summary: "Review artifact for issue #2379 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-14
last_updated: 2026-12-14
issue: 2379
---

# Review: `blackhole/issue-2379` (f16a6bf)

**Verdict: LGTM** — 0 BLOCK, 2 WARN at merge-readiness.

Diff: PR #2387, branch `blackhole/issue-2379`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #2379, 1 deferred |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `plugins/blackhole-minimal/agents/implementer.md:277` | V-PARETO-02 | **WARN** | Minimal-tree staging-gate prose is stale after the path rewrite: it still says 'trying two candidate paths' with both rewritten to the same `${BLACKHOLE_PLUGIN_ROOT}/templates/patterns/file-patterns.json`, labels #2 'repo-root-relative', and #1 says it 'receives the compiled hooks/ tree' (minimal has no hooks/). The gate resolves; the text is misleading. Fix in the src gate prose with a {{#minimal}}-style branch or a single-path rewrite in shipSensitivePatterns. Not blocking. |
| 2 | `scripts/verify.claude-leak.test.ts:22` | V-TEST-10 | **WARN** | Low-confidence, verify before acting: the injected-leak test assertion was loosened from toHaveLength(1) to length >= 1, with errors[0] containing the path and `errors.some(includes(token))`, and no stated reason. Cause is real: `~/.claude/cache` now matches both `~/.claude` and the new `.claude/` token, so one site is reported twice. The check should de-duplicate per site, or the test should state the reason in a comment or PR body. The paired production file claude-leak.check.ts changed, but the token is still asserted and the test pins the file:line, so I hold this to WARN. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `src/references/gates/17-runtime-proof.md:9` | V-EVAL-02 | WARN | Runtime Proof gate still names .claude/skills/control-*; rewording needs a live `bun run eval:record --only implementer-tdd-and-branch` (eval fixture would go stale), so it is exempted in claude-leak.check.ts until recorded (implementer-reported, gain 4 effort 3) | #2390 |
