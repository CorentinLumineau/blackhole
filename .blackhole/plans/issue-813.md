---
issue: #813
plan_base_commit: bdc42c96
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #813

## Objective

`gh pr edit` fails unconditionally on this repo (`has_projects: true` + deprecated classic
Projects — the mutation path resolves `repository.pullRequest.projectCards` before it ever
touches the body). Two implementers this session (impl-777 on PR #799, impl-784 on PR #810)
independently rediscovered the same `gh api -X PATCH repos/<owner>/<repo>/pulls/<N> -f
body=@<file>` REST workaround and reported it as novel — grep across `src/` confirms zero
codified call sites for a PR-body edit anywhere in the repo (`prCreate`/`prComment` exist in
`scripts/lib/forge-adapter/github.ts`; no `prEdit`). The risk the issue names is real: an agent
that hits the GraphQL error cold can misread "Projects (classic) is being deprecated" as a
permissions problem and skip the PR-body update entirely — which is never optional, since
`implementer.md`'s Bugfix Gate (Root-Cause Decision Record), `docs-only` Drift-Check Table,
Reuse Check entry, Sensitive-Filename Exclusion lines, and every fix-round re-invocation of step
6 all require writing into the PR body.

Fix is documentation-only: add a short callout at `implementer.md` step 6 ("Verify & Open PR" —
the one place in the whole agent roster that opens or updates a PR body, covering both initial
`gh pr create` and every later edit a fix round makes) stating the failure mode and the REST
workaround, so an agent reads it **before** hitting the error rather than after.

**KISS/YAGNI call (per spawn instructions)**: no wrapper script. The workaround is a genuine
one-liner (`gh api -X PATCH repos/<owner>/<repo>/pulls/<N> -f body="$(cat <file>)"`) with no
error-prone parts to wrap (single flag, no multi-step sequencing, no output parsing). A script
would also have to be forge-conditional to stay correct — the bug is a GitHub-specific classic-
Projects sunset (Gitea/`tea`, GitLab/`glab` have no equivalent failure per ADR-027's adapter
survey), and `implementer.md` already hardcodes plain `gh` verbs elsewhere (`gh pr create`, `gh
pr checks`, `gh pr merge`) without a forge-conditional layer — introducing one just for this one
command would be a new pattern for a concern the file doesn't otherwise generalize (V-KISS-01).
The existing `scripts/lib/forge-adapter/*.ts` layer is not the right home either: it backs
orchestrator-level TS automation (forge-sync, queue mutations), not the implementer agent's own
direct Bash/`gh` invocations, which is how this failure is actually hit — extending that
interface with a `prEdit` method would fix a different call path than the one the issue reports
(noted as an out-of-scope follow-up below, not part of this fix).

**Duplicate note for the orchestrator**: `queue.json` issue #772 ("[Discovery] gh pr edit fails
unconditionally on this toolchain... campaign PR-body edits need the gh api fallback
documented") makes the identical point, filed one turn earlier (`phase: handle`, no `route` yet,
`touch_paths: ["src/references/**", "documentation/runbooks/**"]`). Once this plan's PR merges,
close #772 as a duplicate of #813 — #813 already carries the router's routed `task_type: docs` /
`plan_mode: quick` decision and a scoped Touch-Paths list (`src/agents/implementer.md` only),
which is narrower and more correct than #772's `**` globs: the fix belongs in the one agent
prompt that actually opens/edits a PR body, not scattered across `src/references/**` or a new
`documentation/runbooks/` file (there is no human-operational runbook here — this is agent-prompt
guidance consumed mid-task, not an ops procedure a human runs).

## Touch-Paths

- `src/agents/implementer.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact (docs_governance.enabled: true)

This plan's Touch-Path *is* the documentation being fixed — `src/agents/implementer.md` is the
agent-prompt source file (SSOT per `blackhole-protocol.md` § Campaign state vs. agent handoff
dirs: "edit `src/`... do not hand-edit" the compiled `.claude/`/`.cursor/`/etc. dist trees).
No other companion doc needs a matching update:

- `ARCHITECTURE.md` / `DESIGN.md`: not applicable — this is agent-prompt operational guidance,
  not a structural or visual-design change.
- `documentation/decisions/INDEX.md`: not applicable — no ADR is being created or amended.
- `documentation/runbooks/`: **not** the right target, despite #772 naming it — a runbook is a
  human-operational guide; this note is consumed by an agent mid-task, at the exact point it is
  about to run `gh pr create`/edit a PR body, which is `implementer.md` itself, not a separate
  doc a human or agent would have to know to go look up.

## Task Breakdown

- [ ] **Add the `gh pr edit` failure-mode callout**: in `src/agents/implementer.md`, locate step
  6 ("Verify & Open PR") under `## Refactoring & Implementation Workflow`, immediately after the
  existing bullet `Commit, push, and open a PR with \`Closes #N\` or \`Fixes #N\` in the PR body
  (\`V-GIT-01\`).` (currently line 112). Add a new bullet there — not a new numbered step, not a
  new section — stating:
  1. `gh pr edit` fails unconditionally on a repo with `has_projects: true` and classic Projects
     enabled: its mutation path resolves `repository.pullRequest.projectCards` before touching
     the body, and classic Projects is deprecated, so the call exits 1 with a GraphQL error
     before any edit is attempted.
  2. This is a CLI-toolchain limitation, never a permissions or auth failure — do not skip a
     required PR-body update (Root-Cause Decision Record, Drift-Check Table, Reuse Check entry,
     Sensitive-Filename Exclusion lines, a fix-round's added section, etc.) because of it.
  3. Workaround: `gh api -X PATCH repos/<owner>/<repo>/pulls/<N> -f body="$(cat <bodyfile>)"` —
     the REST endpoint is unaffected because it never resolves project-card metadata. Use this
     for every PR-body edit after the initial `gh pr create` (fix rounds, Decision Record
     insertion, any later body append).
  — **AC**: `git grep -n "projectCards\|gh api -X PATCH" src/agents/implementer.md` returns at
  least one match inside the step-6 bullet block (between the "Verify & Open PR" heading and the
  start of step 7 "Continuous Discovery"), and `git grep -n "gh pr edit" src/agents/implementer.md`
  shows it named only as the failing command being warned against, never as an instruction to run
  it.
- [ ] **Rebuild dist trees**: run the project's build command (`bun run build`, per
  `phase-implement.md` § Quality gate (pre-PR)) so the compiled mirrors under
  `scripts/lib/build/targets.ts`'s target list pick up the new prose, then commit source +
  regenerated output together (build → commit → verify ordering, not verify-before-commit). —
  **AC**: `bun run build` exits 0 and the diff includes both the edited `src/agents/implementer.md`
  and its regenerated build-output copies.
- [ ] **Verify no check regresses**: run `bun run verify`. — **AC**: exits 0; in particular
  confirm the new bullet's `gh api -X PATCH ...` example line is plain prose/bash, not a fenced
  JSON block, so it cannot trip `scripts/checks/inline-schema-drift.check.ts` (`V-BRIEF-02`,
  which only fires on a literal `"status": "<value>"` skeleton inside fenced JSON).

## Sweep scope note

This is not a sweep/grep-to-zero task — a single, targeted prose addition at one named location
in one file. No exemption clause is needed because no repo-wide pattern is being swept.
