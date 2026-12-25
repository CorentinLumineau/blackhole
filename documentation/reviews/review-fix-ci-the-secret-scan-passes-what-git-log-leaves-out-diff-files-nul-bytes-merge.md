---
type: review
summary: "Review artifact for issue #3216 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3216
---

# Review: `claude/issue-3216` (49be1a2)

**Verdict: LGTM** — 0 BLOCK, 4 WARN at merge-readiness.

Diff: PR #3218, branch `claude/issue-3216`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 4 BLOCK/WARN row(s) for issue #3216 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/gitleaks-scan.sh:5` | V-DOCFACT-01 | **WARN** | A file whose name ends with a backslash is never scanned, and the script exits 0 with default git settings. This contradicts 'Only 0 means that gitleaks read every changed line'. Git delivers the patch, so the wrapper leaves its marker. But the patch parser of gitleaks 8.28.0 (go-gitdiff `parseQuotedName`) reads the closing `\\"` of the quoted name as an escaped quote, fails on the header, and skips the hunk without an error. Attack scenario: a commit adds `foo\` (a shell typo, or on purpose) with a token in it; the required check is green or the recovery push goes out, and the token is published. Run with the pinned gitleaks: new 0, old 0, so it was already so in the base script and is not a regression. Only that file is lost; a leak in another file of the same commit gives 1. In a fuzz of 600 names with spaces, quotes, tabs, newlines, control and invalid UTF-8 bytes, the 46 missed files were exactly those that end with a backslash. Remedy, run on a patched copy: in `refuse_allowlist`, exit 4 when a line of `$FILES` ends with two backslashes and a quote (`grep -q '\\\\"$'`). The case then gives 4, and clean names such as `q"`, `w\"` and `a\b` still give 0. Add a spec for it. |
| 2 | `scripts/gitleaks-scan.sh:88` | V-PARETO-02 | **WARN** | A `.gitleaksignore` inside the git directory now hides a finding. gitleaks reads that file from the directory it scans, and that directory is now `$REPO`. With the fingerprint `<sha>:b:github-pat:1` in `.git/.gitleaksignore`, or in `.git/worktrees/<name>/.gitleaksignore` of a linked worktree, a real leak gives new 0, old 1. This was NOT so in the base script; it came with the move to the git directory in round 2 and I report it now. Limits: the file cannot be committed or pushed, CI never has one, and no normal tool writes it, so it needs a process that writes there on purpose, for example a stopped worker before a recovery push. Remedy, run on a patched copy: pass the empty directory `$DIR/noignore` as the source instead of `$REPO`. The exported absolute GIT_DIR already tells git which repository to read. Leak then gives 1 and clean 0, in a main checkout and in a linked worktree, also with `safe.bareRepository=explicit`. |
| 3 | `scripts/gitleaks-scan.sh:23` | V-PARETO-02 | **WARN** | Two personal setups refuse every range with exit 4. Both fail closed and CI has neither. (1) A relative `diff.orderFile`, which git resolves from the top of the work tree: git now runs in the git directory and ends with 'fatal: failed to read orderfile'. A clean range gives new 4, old 0; a leak gives new 4, old 1. The sweep of settings in the PR body does not name this one. (2) A RUNNER_TEMP or TMPDIR that is relative (clean: new 4, old 0) or holds a colon (leak: new 4, old 1), because the wrapper is then not found on PATH. None of this was so in the base script. Remedy for (1), run on a patched copy: add `-O/dev/null` to the options on line 23; clean then gives 0 and a leak 1. For (2), a line in the Limits section is enough. |
| 4 | `scripts/gitleaks-scan.sh:6` | V-PARETO-02 | **WARN** | A merge can move a token from a path the ruleset allows to a normal path, and the scan exits 0. Case run: the topic branch adds `node_modules/x/cfg.js` with a token, the base renames `node_modules/x` to `lib`, and the topic merges the base. Git moves the new file to `lib/cfg.js` by itself, so `--remerge-diff` shows no difference and the token is published there. New 0, old 0, so it was already so in the base script. It is very unlikely, and the token was first added in a path the header names as outside the scan. Remedy: one phrase in the header, for example 'also when a merge moves such a file'. |
