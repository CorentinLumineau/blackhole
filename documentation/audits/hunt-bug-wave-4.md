---
type: analysis
summary: "Improvement hunt report: bug, wave 4"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: bug
wave: 4
territory:
  bands_scanned: ["src/agents", "src/skills", "src/SKILL.md", "templates/companion-files"]
  exhausted: false
---

## Findings

Read at commit `a03c689f8`. Each script result was reproduced by running the named command or function.

### F1: CONFIRMED: the environmental blocker is set to `blocked`, which gets no unit

- **file:line**: `src/references/orchestrator-dispatch.md:145`
- **severity**: MEDIUM, gain 6, effort 1. Issue #3057
- **wrong output**: step 1 sets `status: blocked`, step 2 orders a direct retry. `planWave` gives no unit for a
  `blocked` entry and one for the same entry with `status: ready`. There is no `blocked` to `in-flight` move.

### F2: CONFIRMED: the CI fix loop does not write `ci-red`

- **file:line**: `src/references/ci-diagnosis.md:108`, also `src/references/orchestrator-dispatch.md:252`
- **severity**: MEDIUM, gain 6, effort 1. Issue #3057
- **wrong output**: for an approved pull request noted `ci-diagnosis: genuine pr=12 jobs=verify`, `planWave` plans
  `merge-gate` and no worker. With `ci-red` in the note it plans `ci-fix`. No playbook says who clears the token.

### F3: CONFIRMED: two branch reads know only `blackhole/issue-N`

- **file:line**: `src/references/orchestrator-dispatch.md:46`, also `src/references/orchestrator-delegation.md:114`
- **severity**: MEDIUM, gain 5, effort 1. Issue #3058
- **wrong output**: with `blackhole/issue-1` and `claude/issue-2` both tracking `origin/main`, the sweep prints the
  first only. The continuation check of a lane branch reads a branch that does not exist, so it is always false.

### F4: CONFIRMED: the pipeline detection reads the first 30 labels

- **file:line**: `src/references/forge-sync.md:217`
- **severity**: MEDIUM, gain 5, effort 1. Issue #3058
- **wrong output**: on this repository (60 labels) the command answers `true`, with `--order desc` `false`, and with
  `--limit 1000` `true`.

### F5: CONFIRMED: the scaffold writes `AGENTS.md` as a regular file and no `CLAUDE.md`

- **file:line**: `src/SKILL.md:76`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3059
- **wrong output**: after the scaffold, `companion-file-sync.ts --diff-file` answers `repairs: []` and `CLAUDE.md`
  stays missing. In a project with neither file it creates `CLAUDE.md` and links `AGENTS.md` to it.

### F6: CONFIRMED: `--abandon` writes a note that nothing reads

- **file:line**: `src/references/phase-stop.md:132`
- **severity**: MEDIUM, gain 4, effort 1. Issue #3057
- **wrong output**: `waitReason('recovery-needed')` is not an owner wait, `waitReason('awaiting-recovery-approval')` is.

### F7: CONFIRMED: `mergeStateStatus` is compared with `CONFLICTING`

- **file:line**: `src/references/phase-loop.md:47`, also `src/references/ci-diagnosis.md:183` and `:189`
- **severity**: LOW, gain 4, effort 1. Issue #3058
- **wrong output**: the field has no such value, so "no conflict" is always true. Step 0.5 of the same playbook reads
  `mergeable` and runs first.

## Scanned without a finding

- The recent changes of `scripts/wave-plan.ts`, `pareto-order.ts`, `state-write-guard.ts`, `peer-campaigns.ts`,
  `initiative-design.ts`, `owner-hold.ts`, `stack-parent.ts`, `pr-readiness.ts` and `record-review.ts`.
- Every script call in `src` and `templates`: no unknown flag or subcommand.

## Not read

About half of `src/references`: `gates`, `audits`, `audit-modules`, `planner-tracks`, the other hunt guides,
`config-template.md`, `status-page.md`, `doc-governance.md`, `claude-code-native.md`, `model-routing.md` and the schemas.
