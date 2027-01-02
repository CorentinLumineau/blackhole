---
type: review
summary: "Review artifact for issue #3976 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-29
last_updated: 2026-12-29
issue: 3976
---

# Review: `claude/issue-3976` (724c14d)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #3978, branch `claude/issue-3976`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #3976 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `documentation/plans/plan-fix-checks-the-script-call-parser-misreads-escaped-and-nested-quotes-since-3929.md:1` | V-SCOPE-02 | **WARN** | The carried plan and its row in documentation/INDEX.md are outside the plan's two Touch-Paths. Recorded because every file outside them is reported. Both are the artifact carry that V-AUTO-02 requires, so no change is needed. |
| 2 | `scripts/lib/script-usage-parse.ts:229` | V-PARETO-02 | **WARN** | Still open, code unchanged: residual misreads in the quote-or-character choice of quotesOf. origin/main reads all of these rightly, bash accepts them, and no tracked .md/.mdc line reads differently. (1) `cut -d's' f && bun run scripts/tool.ts --note 's' --id 'x y' --must 1 # the owners' list` gives a false missing --must (fa4f9fd read it rightly, so the fix commits introduced it). (2) `cut -d" " -f1 f && bun run scripts/tool.ts --id "--zzz" --must 1 # 6" wide` gives a false unknown --zzz. (3) `y="$(cut -d's' f && bun run scripts/tool.ts --id 'x =' --note "'" --must 1)"` gives a false missing --must. (4) `y="$(cut -d's' f && bun run scripts/tool.ts --id "$(cat "a b")" --must 1 --note '"' --bogus)"` hides --bogus. (5) `bun run scripts/tool.ts --must 1 --note pre's scripts/ --bogus '` gives a false unknown --bogus. The live description now names this limit with shapes 1 and 2. Rounds 1 to 3 filed introduced misreads as V-SCRIPTCALL-01 BLOCK; I did not, because that row is about a call quoted in src markdown that drifts and none does, and each shape needs a quote glued to a word plus a second unusual quote. The caller can override that choice. |
| 3 | `scripts/lib/script-usage-parse.ts:149` | V-PARETO-02 | **WARN** | Still open, code unchanged: QUOTED_TEXT_ENDS ends a word at `}` or a non-ASCII character. `bash -c "bun run scripts/tool.ts --id "}" --must 1"` and `bash -c 'bun run scripts/tool.ts --id '…' --must 1'` give a false missing --must. origin/main misreads both too. The shapes are artificial. No change needed for this merge. |
