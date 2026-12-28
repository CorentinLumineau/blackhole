---
type: review
summary: "Review artifact for issue #3852 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3852
---

# Review: `antigravity/issue-3852` (bb3b49d)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3863, branch `antigravity/issue-3852`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #3852, 1 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/checks/test-hygiene.check.ts:64` | V-TEST-10 | WARN | The check now lets through real code that origin/main caught, because it trusts stripTsCommentsAndStrings. Input: "const n = size! / 2; const s = 'a/b';\nawait Bun.sleep(1);\nconst z = 'q';\n". main reports line 2; head returns []. The same input with `const d = mkdtempSync(p);` on line 2 also returns [] at head (main flags it), so no-uncleaned-tempdir is hidden too.

Token dump: after the non-null `!`, the `/` is read as a regex `/ 2; const s = 'a/`. The leftover quote then opens a string that swallows the following lines. A regex statement right after `)` does the same: `if (x) /'/.test(y);` or ``if (x) /`/.test(y);`` followed by `await Bun.sleep(1);` returns [] at head.

The cause is in scripts/lib/ts-tokens.ts (canStartRegex, and STRING_RE allowing raw newlines), but main's check never used the tokenizer, so the exposure is new. The PR's stated reason covers comments and strings, not this loss of executable code.

No file in the repository is affected today: a probe comparing literal spans against the TypeScript 6.0.3 scanner found 0 mismatches over 668 test files.

Remedy tried in a probe: exclude raw newlines from both STRING_RE alternatives (`[^'\\\n]` and `[^"\\\n]`). The `!` cases and the `)` + quote case are then flagged again and the live check still passes. The `)` + backtick case stays open and needs the regex-position rule itself. | #3907 |
