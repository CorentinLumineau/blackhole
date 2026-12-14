---
type: plan
summary: "Add a short Checks table to AGENTS.md and a PR template with Verification and Not run sections"
status: archived
outcome: implemented
review_trigger: "on issue-close #2340"
created: 2026-12-14
last_updated: 2026-12-14
related: []
---
# Plan - Issue #2340

## Objective
Add a "Checks" table (at most 10 lines) to `AGENTS.md` giving change type, narrow local command and measured duration, and add a small `.github/pull_request_template.md` carrying `Closes #N`, "Verification" and "Not run (and why)". Text only: no script, workflow or CI check.

## Touch-Paths
- `AGENTS.md`
- `.github/pull_request_template.md`

(The queue's `touch_paths` entry `vercel/next.js` is an inspiration reference scraped from the issue, not a path; ignore it. `AGENTS.md` is hand-authored at the repo root and is not a build source, so no generated-trees phrase applies.)

## Documentation Impact
None beyond the two Touch-Paths: `AGENTS.md` is itself the doc. Search-before-write done: no existing PR template (`ls .github` shows none) and no existing Checks table in `AGENTS.md`.

## Task Steps
1. Add `## Checks` to `AGENTS.md` after `## Work claims (all agents)`: a table `| Change type | Narrow command | Duration |` with at most 10 lines, rows such as `.ts script` (`bun test <file>`), `agent/reference prose` or build source (`bun run build` then `bun run verify`), docs only (`bun run verify`), PR body (`closing keyword per V-GIT-01`). Each duration is measured by running the command once, serialized through `with-test-lock` (resource-frugal rules); a command that `ci-only-guard` denies locally (full `bun test`, `make test`) is not listed with a local duration: write "CI only" instead of an estimate. Do not restate the Work claims text; link `.github/workflows/pr-lint.yml` for what pr-lint enforces (`V-GIT-01`, `V-STACK-02`).
2. Create `.github/pull_request_template.md` with: `Closes #N` (`Part of #N` for a stacked PR, per `scripts/pr-lint.sh`), `## Verification` (commands run, result), `## Not run (and why)`. Under 20 lines.
3. Confirm `scripts/pr-lint.sh` does not reject the template's placeholder text (it reads only the body's closing keywords; an unfilled `Closes #N` is an author error, not a template defect).

## Acceptance Criteria
- **AC1**: `AGENTS.md` contains a `## Checks` heading followed by a markdown table of at most 10 lines with columns change type, narrow command, measured duration. Test: `awk '/^## Checks/{f=1;next} /^## /{f=0} f && /^\|/' AGENTS.md | wc -l` is between 3 and 10.
- **AC2**: `.github/pull_request_template.md` exists and contains the headings `Verification` and `Not run (and why)`. Test: `grep -c -e 'Verification' -e 'Not run (and why)' .github/pull_request_template.md` returns 2 or more.
- **AC3**: No script, workflow or CI file changed. Test: `git diff --name-only origin/main` lists only the two Touch-Paths. Exemptions: none.
- **AC4**: `bun run verify` passes (doc-health and companion-file checks unaffected).
