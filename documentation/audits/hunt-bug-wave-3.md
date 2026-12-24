---
type: analysis
summary: "Improvement hunt report: bug, wave 3"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: bug
wave: 3
territory:
  bands_scanned: ["workflows", ".github/workflows", ".github/actions", "scripts/checks", "schemas", "templates/status-dashboard", "templates/cursor-cloud"]
  exhausted: false
---

## Findings

Read at commit `63c5cfd69`. Each confirmed finding was reproduced by calling the named function.

### F1: CONFIRMED: the parity matrix check stops at the first row with an escaped pipe

- **file:line**: `scripts/checks/parity-matrix.check.ts:73`
- **severity**: MEDIUM, gain 5, effort 2
- **evidence**: `if (!cells || cells.length !== HEADER_COLUMNS.length) break; // table ends at first non-row line`
- **wrong output**: `splitRow` splits on every `|`, also on `\|` inside a cell. Row PM-086 of
  `documentation/audits/mercure-parity-matrix.md` (line 139) holds `Write\|Edit`, so it gives eight cells and
  the loop ends. Rows PM-086 to PM-110 are never checked and V-PMATRIX-01 passes. With the escaped pipes
  replaced by another character, the same function fails on eight rows whose status is not in the declared
  set: PM-087, 088, 091, 102, 103, 104, 106 and 107 (`adapted(#N)`).
- **reproduction**: `validateParityMatrixContent(matrix)` gives `ok: true`;
  `validateParityMatrixContent(matrix.replaceAll('\\|', '/'))` gives `ok: false` with those eight rows.
- **smallest fix**: split with `splitUnescapedPipes` (`scripts/lib/check-common.ts`), report a table line with a wrong cell count
  as an error instead of ending the table, and correct the eight statuses or accept `adapted(ref)`.

### F2: CONFIRMED: one shared pull request is listed once per issue under "Your move"

- **file:line**: `scripts/lib/campaign-status/board.ts:209`, shown by `templates/status-dashboard/index.html`
- **severity**: MEDIUM, gain 5, effort 2
- **evidence**: `buildMoves` maps every card of stage `ready` to a move, and a pull request that closes several
  issues has one card per issue.
- **wrong output**: three in-flight issues with `pr: 50`, approved with green checks, give `Merge #50: A`,
  `Merge #50: B` and `Merge #50: C`, all with the same link, and `on_you: 3` for one action. The delivered
  path does the same. One live queue holds fourteen merged pull requests shared by two or more issues.
- **how the state arises**: the forge sync gives the open pull request to every issue its body closes
  (`scripts/lib/forge-sync.ts:189` and `:645`).
- **reproduction**: `syncQueue` on a group of issues 1 and 2 in flight with one open pull request whose body closes
  both, then `buildBoard` and `buildMoves` on its result, gives two `Merge #50` rows and `on_you: 2`.
- **smallest fix**: in `buildMoves`, keep the first `ready` card per pull request number. Owner gates (stage
  `you`) stay one per issue.

### F3: CONFIRMED: V-PLAN-01 fails on a valid group of issues in flight

- **file:line**: `scripts/checks/playbook.check.ts:102`
- **severity**: MEDIUM, gain 4, effort 2
- **evidence**: ``const planPath = path.join(campaignDir, 'plans', `issue-${id}.md`);``
- **wrong output**: `src/references/queue-dag.md:158` says that the lead issue's plan is the group plan, so the
  other members have no plan file of their own. With issues 1 and 2 in one group, both in phase `implement`,
  and `plans/issue-1.md` present, the check reports `issue #2 (implement): missing plans/issue-2.md`. It
  happens only with `--campaign-dir`, the use `src/references/orchestrator-delegation.md:225` names for live state.
- **how the state arises**: the state write guard lets a member that is not the lead turn in-flight and change
  phase on the receipt of its lead (`src/references/blackhole-state.md:154`, test at
  `scripts/lib/state-write-guard.test.ts:1532`).
- **reproduction**: `validatePlanArtifacts(dir, dir + '/queue.json', dir)` on that directory.
- **smallest fix**: look for the plan of `issue.group_lead ?? id`. An epic milestone has the same rule
  (`epic-orchestration.md:132`) but no lead field in the queue, so accept its recorded `plan_path`.

### F4: CONFIRMED: V-VCODE-01 can never fail

- **file:line**: `scripts/checks/playbook.check.ts:172`
- **severity**: LOW, gain 3, effort 1
- **evidence**: `...walkMdFilesAbs(refDir).map((f) => fs.readFileSync(f, 'utf-8')),`
- **wrong output**: the searched text includes `blackhole-vcodes.md`, the table the codes come from, so each
  code finds itself and the list of unreferenced codes is always empty. A table with only two codes that nothing
  uses passes; the same table with itself left out of the searched text fails.
- **reproduction**: `validateVcodeReferences(table, table)` gives `ok: true`, `validateVcodeReferences(table, '')`
  gives `ok: false`.
- **smallest fix**: leave `blackhole-vcodes.md` out of the searched files. The current tree still passes: 26 of
  143 codes are unreferenced, under the 50% limit.

### F5: CONFIRMED, not triggered by the current table: V-GROUND-02 skips a row that lacks the site column

- **file:line**: `scripts/checks/ground-truth.check.ts:169`
- **severity**: LOW, gain 2, effort 1
- **evidence**: `if (cells.length < 6) continue;`
- **wrong output**: `| V-FOO-01 | desc | BLOCK |` is skipped and the check passes, although the comment at lines
  177 to 179 says that a missing column fails. All rows of the current table have the column.
- **reproduction**: `findMissingEnforcementSites(parseVcodeEnforcementSites('| V-FOO-01 | desc | BLOCK |'))` gives `[]`.
- **smallest fix**: skip only rows whose first cell is no code, and read the site as `cells[4] ?? ''` when the row
  has fewer than six parts.

## Scanned without a finding

- `workflows`, `.github/workflows`, `.github/actions`, `templates/cursor-cloud`: no new defect with a traced wrong output.
- `schemas`: a live queue, findings ledger, CI wait cache and two session records validate with no error against
  their schemas. The lifecycle contract is compared with the code by a test.
