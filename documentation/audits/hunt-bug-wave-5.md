---
type: analysis
summary: "Improvement hunt report: bug, wave 5"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: bug
wave: 5
territory:
  bands_scanned: ["src/references"]
  exhausted: false
---

## Findings

Read at commit `0b46a64ec`. Script results were reproduced by running the named command or function; text against text is quoted in the issue.

### F1: CONFIRMED: `run --unattended` shows overrides the run never reads

- **file:line**: `src/references/launch-gate.md:295`
- **severity**: HIGH, gain 7, effort 4. Issue #3065
- **wrong output**: with `merge_mode: immediate` in the file, `--merge-mode leave-open` prints `leave-open`, while the merge
  step, the forge sync and the usage check read the file. No full headless campaign was run.

### F2: CONFIRMED: conflict and recovery steps name `blackhole/issue-N` on a lane

- **file:line**: `src/references/gate-modules/05-conflict-resolution-gate.md:29`, also `recovery-protocol.md:63`, `epic-orchestration.md:132`
- **severity**: MEDIUM, gain 5, effort 1 (2 with F8). Issue #3066
- **wrong output**: `workerBranchFor(12, 'claude')` gives `claude/issue-12`; the text pushes `blackhole/issue-12`.

### F3: CONFIRMED: the journeys check reads the wrong path

- **file:line**: `src/references/hunt/ux-coherence.md:55`
- **severity**: MEDIUM, gain 5, effort 1. Issue #3067
- **wrong output**: the guide reads `journeys.md` at the root; the scaffold writes `documentation/reference/journeys.md`.

### F4: CONFIRMED: `execution_mode` is never derived from `route.task_type`

- **file:line**: `src/references/implementer-schemas.md:71`, also `src/references/phase-implement.md:161`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3068
- **wrong output**: a `docs` issue is implemented as `standard`, then blocked for a missing Drift-Check Table.

### F5: CONFIRMED: `group-check` refuses Go and Python test paths

- **file:line**: `scripts/lib/group-plan.ts:31`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3069
- **wrong output**: `parse_test.go` and `test_empty.py` give `unmapped-criterion`, exit 1.

### F6: CONFIRMED: two CI gaps share one dedup key

- **file:line**: `src/references/hunt/ci.md:111`, also `:105`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3067
- **wrong output**: with a deferred "missing concurrency" row, the ledger check skips "missing permissions" of the same file.

### F7: CONFIRMED: the parity check is off when `docs_governance` is absent

- **file:line**: `src/references/hunt/parity.md:63`
- **severity**: MEDIUM, gain 4, effort 1. Issue #3067
- **wrong output**: an absent block means on (`writeGovernanceActive(undefined)` is `true`); the guide skips the check.

### F8: CONFIRMED: the sweep item cannot be met beside another lane

- **file:line**: `src/references/phase-implement.md:19`
- **severity**: LOW, gain 3, effort 1. Issue #3066

### F9: CONFIRMED: the schema denies the investigator route of two triggers

- **file:line**: `src/references/implementer-schemas.md:88`
- **severity**: LOW, gain 3, effort 1. Issue #3068

## Below the filing floor

Kept as open ledger rows: `state-branch.md:94` omits `agent-wait.json`; the comment at `scripts/lib/config-defaults.ts:6` states
the wrong default; the planner example at `worker-schemas.md:169` fails its validator; `audit-route.md:42` and `:70` disagree on
the ledger check.

## Scanned without a finding

`gates`, `gate-modules`, `audits`, `audit-modules`, `planner-tracks`, the hunt guides, the schema, launch, state and status references,
`doc-governance.md`, `claude-code-native.md` and `model-routing.md`.
With wave 4, every file of `src/references` has been read. Not compared value by value: the defaults of
`config-template.md` outside `usage_budget`, `catchup` and `agent_wait`, and the page layout in `status-page.md`.
