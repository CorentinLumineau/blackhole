---
type: analysis
summary: "Improvement hunt report: perf, wave 3"
status: current
review_trigger: "on release"
created: 2026-12-25
last_updated: 2026-12-25
kind: perf
wave: 3
territory:
  bands_scanned: ["scripts/metrics/**", "scripts/*.sh", "scripts/*.py", "templates/**", "e2e/bin/**", "e2e/live/**", "src/agents/**"]
  exhausted: false
---

# Hunt Wave Note — perf wave 3

## Scan scope & Path 2 status

- **Path 1 (static hot-path anti-patterns)**: scanned all non-test runtime files across `scripts/metrics/**`, `scripts/*.sh`, `scripts/*.py`, `templates/**`, `e2e/bin/**`, `e2e/live/**`, and `src/agents/**` (`src/agents/**` contains markdown prompt definitions only, with no executable code or Path 1 defects).
- **Path 2 (regression baseline)**: no `status: current` performance budget artifact and no measurement runner in `package.json` cover these bands; regression analysis did not run.
- **Remaining unscanned territory**: `workflows/campaign-chains.js`, `.githooks/pre-push`, and `skills/shadcn/scripts/showcase-coverage.mjs` remain unscanned (`exhausted: false`).

## Findings

### 1. `scripts/pr-lint.sh:94` — N+1 and duplicate uncached `gh api repos/$REPO/issues/$n` calls across `closing_issues` in `pr-lint.sh` (CONFIRMED)

- **Score**: gain=6, effort=2, priority=54, severity=MEDIUM
- **Rationale**: `scripts/pr-lint.sh` runs on every PR event in CI (`.github/workflows/pr-lint.yml`, where `READY_LABEL=ready` is always set). At line 36, the `READY_LABEL` loop calls `gh api "repos/$REPO/issues/$n" -q '[.labels[].name] | join("\n")'` sequentially for every issue in `$closing_issues` and discards the rest of the issue payload. At line 94, the Review trace loop iterates over `${closing_issues:-${ref:-}}` and calls `gh api "repos/$REPO/issues/$n" -q .title` a second time for every closing issue — issuing `2N` serial HTTP requests instead of `N` (or a batched query).
- **Fix direction**: Fetch each issue payload once into a per-issue cache file (or extract both `.title` and `.labels[].name` on the first `gh api "repos/$REPO/issues/$n"` call at line 36) and reuse the cached title in the review-trace loop at line 94; verify with `bun test scripts/pr-lint.test.ts`.

### 2. `scripts/agent_claim.py:95` — Unbounded `while True` pagination loop in `Gh.open_prs` without `max_pages` cap (CONFIRMED)

- **Score**: gain=5, effort=2, priority=45, severity=MEDIUM
- **Rationale**: `Gh.open_prs` (invoked by `eligible` and `claim`) loops `while True:` fetching `repos/{repo}/pulls?state=open&per_page=100&page={page}` until a short page is returned, with no maximum page cap — unlike `scripts/lib/forge-adapter/gitlab.ts`'s `MAX_PAGES = 50` and `github.ts`'s bounded page caps. A repository with a large open PR backlog or a broken pagination response can force unbounded serial `gh api` subprocess spawns.
- **Fix direction**: Add a bounded `max_pages: int = 50` parameter to `Gh.open_prs` (raising `GhError` or stopping cleanly on overrun) matching the forge-adapter convention; verify with `python3 -m unittest scripts/agent_claim_test.py`.

### 3. `scripts/detect-frontend.sh:31` — Unpruned `find` over `.` (including `node_modules`/`.git`) and redundant re-traversal of `apps`/`packages`/`services` in `detect-frontend.sh` (CONFIRMED)

- **Score**: gain=5, effort=2, priority=45, severity=MEDIUM
- **Rationale**: `scripts/detect-frontend.sh` is a shipped plugin detector with a documented `< 500ms` fast-exit contract. Inside `for dir in . apps packages services`, line 31 runs `find "$dir" -maxdepth 4 -type f ...` without pruning `node_modules`, `.git`, `vendor`, `.venv`, `dist`, or `build`. On non-frontend consumer repositories, the `dir=.` pass traverses all dependency and git object subdirectories up to depth 4, and the subsequent `apps`, `packages`, and `services` iterations re-walk subtrees already traversed under `.`.
- **Fix direction**: Prune ignored directories (`-name node_modules -o -name .git -o -name vendor -o -name .venv -o -name dist -o -name build` with `-prune -o`) and avoid re-walking `apps`/`packages`/`services` at overlapping depths (or scan once with `-prune` and `-quit` where supported); verify with `bun test scripts/detect-frontend.test.ts`.
