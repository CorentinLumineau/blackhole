---
type: plan
summary: "Plan for naming --repo on every PR/issue forge call so a multi-repo campaign worker cannot edit the wrong repo's PR (forge-channels.md rule, implementer.md PR step)"
status: archived
outcome: implemented
review_trigger: "on release"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1795

## Objective

A worker in a joint blackhole+monorepo campaign ran a PR-number forge call (`gh pr edit N`) from a cwd in the other repo and overwrote blackhole PR #1782's body (V-GIT-01 then failed). Root cause: `gh` resolves the repository from the working directory, not from the PR number, and a PR/issue number can exist in two repos. Fix: every PR/issue-number forge call names its repository explicitly (`--repo <owner/name>` on porcelain, `repos/<owner>/<repo>/...` on REST).

## Touch-Paths

- `src/references/forge-channels.md`
- `src/agents/implementer.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

None - the rule lives in the playbook references themselves (`forge-channels.md`); no companion file or consumer doc changes.

## Task Steps

1. `forge-channels.md`: add a "Name the repository on every call" paragraph before the Operation table: porcelain calls that take a number or act on a PR (`gh pr create|edit|comment|view|merge`, `gh issue edit|comment|close`) carry `--repo <owner/name>`; REST calls spell `repos/<owner>/<repo>/...` from the repo the brief names, never the cwd; a body/comment write is verified by reading the PR back from that repo; a `Closes #N` must resolve to an issue in the PR's own repo. **AC**: `grep -c "Name the repository on every call" src/references/forge-channels.md` returns 1 and the paragraph names both the porcelain and REST forms.
2. `implementer.md` PR step: `gh pr create --repo <owner/name>`, and every later `gh pr`/`gh issue` call names `--repo`, with the cwd-resolution reason. **AC**: `grep -n -- "--repo <owner/name>" src/agents/implementer.md` matches the commit/push/open-PR bullet, which still carries `Closes #N` or `Fixes #N` (V-GIT-01).
3. Regenerate build output via `bun run build`. **AC**: CI `verify` is green on the PR head (no local run per CI-first policy).

## Out of scope

A pr-lint/merge-gate check that each `Closes #N` resolves in the PR's own repo is a separate script change, reported as a discovery.

## Codebase Conventions

- `src/**` is the build source; compiled trees (`.claude/`, `.cursor/`, `agents/`, `skills/`, `codex-*`, `plugins/`, `.agents/build/`) are generated, never hand-edited.
- Forge transport rules live once in `forge-channels.md` (V-DRY-01); `implementer.md` cites the rule and states only what is locally new.
- No issue/PR numbers in source comments or prose (V-DOC-06).

