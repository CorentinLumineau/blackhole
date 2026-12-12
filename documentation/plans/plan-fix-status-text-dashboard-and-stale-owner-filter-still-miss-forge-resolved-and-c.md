---
type: plan
summary: "Filter text dashboard owner rows via view.waiting_on_owner, honour custom pending_label in dropStaleOwnerItems, and share COUNT_LIMIT from forge.ts (#2139)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2139"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2139

## Objective
Close the three deferred gaps from #2114 (PR #2128) in campaign status owner-item filtering:
1. Make the text dashboard `renderBlockedSection` (`scripts/lib/campaign-status/dashboard.ts`) consume `view.waiting_on_owner` (already filtered by `dropStaleOwnerItems` against live forge reads in `buildStatusReport`) so merged, closed, or label-cleared owner items no longer appear under `### Blocked` (ledger F-00937 / F-00981).
2. Teach `dropStaleOwnerItems` (`scripts/lib/campaign-status/report.ts`) to accept `ownerGateLabel` (defaulting to `DEFAULT_OWNER_GATE_LABEL = 'needs-owner'`) and honour custom `decisions.owner_gate.pending_label` values both when the label is named in `notes` and when the item was classified as an owner wait by its label (`waits_on === ownerGateLabel`, F-00982).
3. Export `COUNT_LIMIT` from `scripts/lib/campaign-status/forge.ts` and import it in `scripts/lib/campaign-status/report.ts`, deleting the duplicated local `OPEN_ISSUE_READ_LIMIT = 1000` constant (F-00983).

Pareto: Gain 4, Effort 3, Priority = 4 × (11 − 3) = 32 (≥ 30).

## Touch-Paths
- `scripts/lib/campaign-status/forge.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/dashboard.ts`
- `scripts/lib/campaign-status/report.test.ts`
- `scripts/lib/campaign-status/dashboard.test.ts`
- `src/references/status-page.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Codebase Conventions
- **No circular import between `dashboard.ts` and `report.ts`**: `report.ts:9` imports `dashboard.ts` (`checkpointSection`, `computeQueueHealth`, `sortOpenFindings`), so `dashboard.ts` must not value-import `report.ts`. `dashboard.ts:30` already type-imports `StatusReport`, and `DashboardView` (`dashboard.ts:326-327`) already picks optional fields from `StatusReport` (`budget`, `run`, `pending_decisions`, `concept_approvals`). Extending `DashboardView` with `waiting_on_owner` reuses that exact seam (`V-DRY-01`, `V-KISS-01`).
- **Live CLI wiring already passes `view: report`**: `scripts/campaign-status.ts:645-656` already calls `formatDashboard({ ..., view: report, ownerGateLabel: ownerGateLabelOf(state.config) })`, so no edit to `scripts/campaign-status.ts` is required.
- **Label-default SSOT**: `DEFAULT_OWNER_GATE_LABEL` (`'needs-owner'`) is already exported by `scripts/lib/campaign-status/blocked-classes.ts:14` and imported alongside `ownerGateLabelOf` in `report.ts:5`.
- **Token-safe custom label matching**: Custom `pending_label` values may contain regex metacharacters (e.g. `gate:pending`, `owner/gate+1`) or be short tokens (e.g. `p`). Escape regex metacharacters and require non-identifier boundaries (`(?<![A-Za-z0-9_/-])...(?![A-Za-z0-9_/-])`, case-insensitive) when scanning `item.notes`, and compare `live.labels` by exact case-insensitive label name (`l.name.toLowerCase() === labelLower`) so a short custom label like `p` never false-matches `awaiting-plan-approval` or `owner-approved`.
- **No extra JSON fields on `StatusItem`**: Strip temporary `waits_on` before mapping `pr_url` in `buildStatusReport` (`report.ts:378-384`) so `report.waiting_on_owner` keeps the exact `StatusItem` contract (`types.ts:294-305`).
- **PR #2195 non-overlap**: Keep edits in `report.ts` strictly to lines 5, 16, 93–118, and 378–384 (leaving lines 12 and 464 untouched so there is zero merge conflict with PR #2195).

## API / Schema Baseline
- `scripts/lib/campaign-status/forge.ts`: exports existing `COUNT_LIMIT = 1000` (previously module-private `const COUNT_LIMIT = 1000` at line 10). No signature changes to `readOpenIssues`, `fetchForgeCounts`, `fetchMergedPrs`, or `crossRepoBlockersOf`.
- `scripts/lib/campaign-status/report.ts`: `dropStaleOwnerItems` widens its generic constraint additively (`waits_on?: string`) and adds an optional 3rd parameter `ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL`. Existing 2-argument callers remain source- and behavior-compatible. `StatusReport` JSON schema (`schema_version: 1`) is unchanged.
- `scripts/lib/campaign-status/dashboard.ts`: `DashboardView` adds optional `waiting_on_owner` (`Partial<Pick<StatusReport, ...>>`). Standalone `formatDashboard` callers omitting `view` or `view.waiting_on_owner` fall back to raw `blocked` rows as before.

## Documentation Impact
- `src/references/status-page.md` (line 292): update the `dropStaleOwnerItems()` sentence to note that it drops items whose PR merged, whose issue closed, or that no longer carry the configured owner-gate label (`decisions.owner_gate.pending_label`, default `needs-owner`), and that the text dashboard (`dashboard.ts`) reads the same filtered `waiting_on_owner` list under `### Blocked`. Regenerate dist copies via `bun run build`.
- `src/references/coordinator-dashboard.md` (line 129): already describes `waiting_on_owner` using "the owner-gate pending label" — no change needed.

## Task Steps
- [ ] **1. TDD Baseline Verification**: Run `bun test scripts/lib/campaign-status/report.test.ts scripts/lib/campaign-status/dashboard.test.ts scripts/lib/campaign-status/blocked-classes.test.ts scripts/lib/campaign-status/forge.test.ts` and record baseline pass counts before editing.
- [ ] **2. Write Failing Tests (Red)**:
  - In `scripts/lib/campaign-status/dashboard.test.ts`, add a `describe('formatDashboard — Blocked section omits forge-resolved owner items (#2139)')` suite verifying:
    - When `view` comes from `buildStatusReport` with a merged PR for an owner-gated blocked issue, the text dashboard omits that issue from `### Blocked` (and omits the `### Blocked` section entirely when no other blocked rows remain).
    - When `view` comes from `buildStatusReport` with `openIssues` omitting a closed owner-gated issue, the text dashboard omits that issue from `### Blocked` while keeping still-blocked non-owner reason classes.
    - When `view` is built offline (`openIssues: null`, `mergedPrs: null`), the owner item stays in `### Blocked`.
  - In `scripts/lib/campaign-status/report.test.ts`, extend `describe('buildStatusReport — owner items re-read against the forge')`:
    - Add a test proving `dropStaleOwnerItems` and `buildStatusReport` honour a custom `decisions.owner_gate.pending_label` (e.g. `gate:pending`): kept when `openIssues` carries `gate:pending`, dropped when `openIssues` drops `gate:pending` — covering both a label-classified item whose `notes` do not mention the label (`notes: 'held'`, `labels: ['gate:pending']`) and a note-referenced item (`notes: 'awaiting-owner-review: gate:pending approve'`).
    - Add a negative guard test proving a short custom `pending_label` (e.g. `p`) does not falsely drop an `awaiting-plan-approval` item whose live issue carries no `p` label, and does not falsely keep a label-gated item when another label happens to contain the substring `p` (e.g. `owner-approved`).
    - Import `COUNT_LIMIT` from `./forge.ts` in the existing truncation-guard test (`report.test.ts:806-811`, replacing literal `1000`) to prove the shared exported constant is the single source of truth.
  - Run the targeted test files and verify the new tests fail for the expected reasons.
- [ ] **3. Export `COUNT_LIMIT` in `forge.ts`**:
  - In `scripts/lib/campaign-status/forge.ts:10`, export `COUNT_LIMIT` (`export const COUNT_LIMIT = 1000;`) with a concise JSDoc comment matching `MERGED_PR_LIMIT`.
- [ ] **4. Update `dropStaleOwnerItems` and `buildStatusReport` in `report.ts`**:
  - At `report.ts:5`, add `DEFAULT_OWNER_GATE_LABEL` to the `./blocked-classes.ts` import.
  - At `report.ts:16`, change `import type { OpenIssueRead } from './forge.ts';` to `import { COUNT_LIMIT, type OpenIssueRead } from './forge.ts';`.
  - At `report.ts:93-118`, remove `NEEDS_OWNER` and local `OPEN_ISSUE_READ_LIMIT`, add `escapeRegExp`, and update `dropStaleOwnerItems`:
    - Signature: `export function dropStaleOwnerItems<T extends { issue: number; pr: number | null; notes: string | null; waits_on?: string }>(items: T[], forge: { mergedPrs?: MergedPr[] | null; openIssues?: OpenIssueRead | null }, ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL): T[]`
    - Use `COUNT_LIMIT` in `const complete = forge.openIssues?.ok && forge.openIssues.issues.length < COUNT_LIMIT;`.
    - Resolve `const label = ownerGateLabel?.trim() || null;` and `const labelLower = label?.toLowerCase() ?? null;`.
    - When `live` exists and `labelLower` is non-null, compute `waitsOnLabel = item.waits_on?.toLowerCase() === labelLower || labelInNotes.test(item.notes ?? '')` (using escaped token-bounded regex `(?<![A-Za-z0-9_/-])${escapeRegExp(label)}(?![A-Za-z0-9_/-])` with flag `i`) and drop iff `waitsOnLabel && !live.labels.some((l) => l.name.toLowerCase() === labelLower)`.
  - At `report.ts:378-384`, pass `blockedGroups.filter((g) => g.owner).flatMap((g) => g.issues.map((item) => ({ ...item, waits_on: g.waits_on })))` and `ownerGateLabel` into `dropStaleOwnerItems`, then strip `waits_on` before adding `pr_url`.
- [ ] **5. Wire `view.waiting_on_owner` into `renderBlockedSection` in `dashboard.ts`**:
  - At `dashboard.ts:326-327`, add `'waiting_on_owner'` to `DashboardView`'s `Partial<Pick<StatusReport, ...>>` union.
  - At `dashboard.ts:54-68`, add optional `waitingOnOwner?: StatusReport['waiting_on_owner']` parameter to `renderBlockedSection`:
    - Build `ownerLines` from `waitingOnOwner` when `waitingOnOwner !== undefined` (`- **#${item.issue}** ${item.title} — ${item.notes ?? 'blocked'}`), else fall back to `blocked.filter(({ issue }) => waitReason(issue, issues, ownerGateLabel).owner)`.
    - Build `classLines` from `groupBlockedRows(blocked, issues, lane, ownerGateLabel)`.
    - Return `[]` when `ownerLines.length === 0 && classLines.length === 0`; otherwise return `['### Blocked', ...ownerLines, ...classLines, '']`.
  - At `dashboard.ts:438`, pass `view?.waiting_on_owner` to `renderBlockedSection(blocked, issues, lane, ownerGateLabel, view?.waiting_on_owner)`.
- [ ] **6. Update Documentation & Rebuild Dist**:
  - Update `src/references/status-page.md:292` to document custom `decisions.owner_gate.pending_label` handling in `dropStaleOwnerItems()` and the text dashboard `### Blocked` parity.
  - Run `bun run build` so all generated dist trees per `scripts/lib/build/targets.ts` are synced.
- [ ] **7. Verify Integrity**:
  - Run targeted tests (`report.test.ts`, `dashboard.test.ts`, `blocked-classes.test.ts`, `forge.test.ts`, `campaign-dashboard.test.ts`, `scripts/campaign-status.test.ts`) and `bun run check` / `bun run verify` (or repo lint/typecheck scripts) and verify clean green output.
  - Confirm `git diff --stat` modifies only declared Touch-Paths plus generated dist trees.

## Acceptance Criteria Mapping
- **AC1** (text dashboard omits merged/closed owner item): covered by `dashboard.ts` (`DashboardView` + `renderBlockedSection`) and new tests in `scripts/lib/campaign-status/dashboard.test.ts`.
- **AC2** (`dropStaleOwnerItems` honours custom `pending_label`): covered by `report.ts` (`dropStaleOwnerItems` + `buildStatusReport`) and new tests in `scripts/lib/campaign-status/report.test.ts`.
- **AC3** (one exported read-limit constant shared by `forge.ts` and `report.ts`): covered by `export const COUNT_LIMIT = 1000` in `forge.ts`, imported by `report.ts` and `report.test.ts` (and local `OPEN_ISSUE_READ_LIMIT` deleted).
