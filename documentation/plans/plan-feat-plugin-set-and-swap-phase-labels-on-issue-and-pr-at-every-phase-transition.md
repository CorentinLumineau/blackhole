---
type: plan
summary: "Plan for #1778: set and swap one phase:* label on issue and PR at every phase transition"
status: archived
outcome: implemented
review_trigger: "on issue-close #1778"
created: 2026-12-02
last_updated: 2026-12-02
related: [documentation/decisions/ADR-054-catchup-mode-quota-pacing.md]
---

# Plan - Issue #1778

## Objective
At every lifecycle phase transition the plugin sets exactly one `phase:*` label (`handle|plan|implement|review|loop`) on the issue and on its PR, removing the previous one in the same step (add first, then remove), through the forge adapter only, for github/gitea/gitlab. Labels clear on merge/close/release/stop/park/campaign end; backlog hygiene sweeps strays; failures are non-fatal (ledger WARN, retried next transition). The issue's single Blackhole status comment carries a hidden `<!-- blackhole:state wave=… run=… phase=… lane=… at=… -->` marker, edited in place. The claim label `in-progress:<lane>` stays the agent identity; `phase:*` is never a claim. No comments on the issue; the issue body is binding. Pareto: gain 7, effort 5, priority 42 (>= 30, proceeds).

Design (shape mirrors `claim.ts`): one flow module `phase.ts` takes a backend-supplied `PhaseOps` channel; a thin CLI `scripts/phase-label.ts` is the single call-site command (same role as `scripts/claim.ts`), so "wire into the step that persists `queue.json` phase" is one checklist line next to each existing queue-phase write. The CLI is idempotent and convergent (it reads real labels), so a failed write is repaired by simply re-running at the next transition.

## Touch-Paths
New:
- `scripts/lib/forge-adapter/phase.ts` — `PHASES`, `PHASE_LABEL_PREFIX`, `PHASE_LABEL_META` (colour ramp E4D9FC to 5A2DB8, descriptions), `isPhaseLabel`, `PhaseOps`, `setPhase`, `clearPhase`
- `scripts/lib/forge-adapter/phase.test.ts`
- `scripts/phase-label.ts` — CLI: `--set <phase> --issue <N> [--pr <M>]`, `--clear --issue <N> [--pr <M>]`, `[--campaign-dir]`; prints one JSON line
- `scripts/phase-label.test.ts`
- Wave marker lives in `phase.ts` (`STATE_MARKER_PREFIX`, `formatStateMarker`) with `upsertStateComment(issue, prefix, body)` on each backend (task 7); no separate `status-comment.ts` module (one concern, one module, V-KISS-01)

Modified:
- `scripts/lib/forge-adapter/types.ts` — `PhaseTarget`, `PhaseResult`; `ForgeAdapter.setPhase` / `clearPhase` / `upsertStateComment`
- `scripts/lib/forge-adapter/github.ts`, `gitea.ts`, `gitlab.ts` — `phaseOps()` next to `claimOps()`
- `scripts/lib/forge-adapter/github.test.ts`, `gitea.test.ts`, `gitlab.test.ts` — backend cases
- `scripts/lib/backlog-hygiene.ts`, `scripts/backlog-hygiene.test.ts` — stray `phase:*` sweep (step 5)
- `scripts/lib/lane.test.ts`, `scripts/lib/campaign-status/blocked-classes.test.ts`, `scripts/claim.test.ts` — assertions only that `phase:*` is ignored (no production change to `lane.ts` / `claim.ts` / `classifyBlocked`)
- `src/references/phase-handle.md`, `phase-plan.md`, `phase-implement.md`, `phase-review.md`, `phase-loop.md`, `phase-stop.md` — one checklist line each, label swap beside the existing queue-phase write
- `src/references/orchestrator-dispatch.md` (CI-repair loop-back at line ~225 and claim release block), `src/references/forge-sync.md` (label table + hygiene step), `src/references/coordinator-dashboard.md` (one line)
- `documentation/decisions/ADR-054-catchup-mode-quota-pacing.md` — `## Post-acceptance amendments` entry citing #1778 (note extending C4; no new ADR)
- Plus all generated dist trees per `scripts/lib/build/targets.ts` (never hand-edited).

Owner-gated paths: no `contributor-contract.json` exists in this checkout; none of the Touch-Paths is a workflow file (`.github/workflows/**`) or other owner-gated surface. The issue puts consumer workflow files out of scope. If the implementer discovers a contract naming any path above, stop and return blocked naming it.

## Scope Amendments

Takeover note (retro-plan, PR #1808 on branch `antigravity/issue-1778`, other lane): the PR is judged against this plan, not the reverse. Accepted PR naming: CLI `scripts/phase-label.ts`, wave marker inside `phase.ts`, `upsertStateComment` adapter method. Gaps the takeover must close or justify in the PR body: (a) `src/references/orchestrator-dispatch.md` release block and CI-repair loop-back carry no `phase-label.ts` line (T5 AC rows "release", "loop-back", "campaign end", "park" must be grep-visible somewhere in `src/references`); (b) the PR ships its own `documentation/plans/plan-phase-labels-on-issue-and-pr-transitions.md` while the staged plan carries `plan-feat-plugin-set-...md`: keep exactly one plan doc (search-before-write, V-DOC-GOV-01) and one `documentation/INDEX.md` row; (c) `scripts/claim.test.ts` isolation case (T4) is present only as `forge-adapter/claim.test.ts`: confirm it asserts `CLAIMED` with `phase:*` labels present; (d) no `V-PHASE-*` code is added.

## Documentation Impact
- `src/references/forge-sync.md` (label table, hygiene step), `phase-*.md`, `coordinator-dashboard.md`: updated in the same PR (V-DOCSYNC-01).
- `documentation/decisions/ADR-054-...md`: amendment entry (search-before-write: ADR-054 C4 already owns claim/lane; extending, not a new ADR).
- `documentation/INDEX.md`: regenerated by the carry step from the staged plan's `summary`; nothing hand-edited.
- No `ARCHITECTURE.md` Active Constraint staged (no analysis note exists; the heuristic scores 1/3).

## Critical Files
- `scripts/lib/forge-adapter/claim.ts`
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/lane.ts`
- `scripts/lib/campaign-status/blocked-classes.ts`
- `scripts/lib/backlog-hygiene.ts`
- `scripts/claim.ts`

## Codebase Conventions
- Flow module + `XxxOps` channel per concern, backend wires `private xxxOps()` beside `claimOps()` (`scripts/lib/forge-adapter/claim.ts:7-18`, `github.ts:141`, `gitea.ts:373`, `gitlab.ts:324`); do not add a second dispatch pattern (V-INT-04).
- Labels: reuse `ForgeAdapter.labelAdd/labelRemove({type:'issue'|'pr', number}, labels)` (`types.ts`); GitHub and Gitea PR labels go through the issue endpoint, GitLab uses `mr`/`issue` kinds, so `PhaseTarget` carries `type`. `ensureLabel` is a no-op on GitHub/GitLab and creates on Gitea (`gitea.ts:373-380`); `phase.ts` calls `ops.ensureLabel` once per set that must add, passing name, colour and description via `PHASE_LABEL_META` (extend `ensureLabel(label, meta?)` additively; existing claim callers unchanged). Fresh consumer repos work without Chef.
- Reading labels: issue via the same read `claimOps.read` uses; PR via `prView(...).labels`, which is optional (`types.ts` `ForgePr.labels`): when absent on GitHub/Gitea, read through the issue endpoint (a PR is an issue there); when it cannot be read, return `FAILED` and write nothing (never a blind write).
- CLI shape: `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts`, `adapterForCampaign`, `UsageError`, exit 0 on every verdict and on FAILED, 2 on usage (`scripts/claim.ts:1-90`). `import.meta.main` guard. No shell pipes, jq, sed or POSIX paths: Bun/TS via the adapter only, `path.join` for any path (agent/OS agnostic).
- `phase:*` must be invisible to `LANE_LABEL` (`^(?:in-progress|agent):`, `lane.ts:11`) by construction: do not touch that regex; add tests instead. `phase:` is a new prefix constant owned by `phase.ts` and imported by hygiene (single source, V-DRY-01).
- Tests: `CI-run test` with injected fake `PhaseOps` (see `scripts/lib/forge-adapter/claim.test.ts`) and backend fakes already in `github.test.ts`/`gitea.test.ts`/`gitlab.test.ts`; new files need paired tests (`scripts/new-file-test-pairing.ts`).
- Playbook prose invokes `bun run scripts/phase-label.ts` by source path (V-INVOKE-01); wait for the generated dist trees from `bun run build`.
- Never bump numeric facts as frozen literals (`facts.ts`): re-derive at implement time.

## Database/API Schema Changes
`ForgeAdapter` (public interface, `types.ts`) gains, additively, no existing signature changes:
```ts
export type PhaseName = 'handle' | 'plan' | 'implement' | 'review' | 'loop';
export type PhaseTarget = { type: 'issue' | 'pr'; number: number };
export interface PhaseResult { verdict: 'SET' | 'NOOP' | 'CLEARED' | 'FAILED'; phase?: PhaseName; added?: string; removed?: string[]; detail?: string }
setPhase(target: PhaseTarget, phase: PhaseName): Promise<PhaseResult>;
clearPhase(target: PhaseTarget): Promise<PhaseResult>;
upsertStateComment(issue: number, markerPrefix: string, body: string): Promise<'created' | 'updated' | 'skipped'>;
```
Contract: `setPhase` reads labels (1 read); wanted label the only `phase:*` present then `NOOP` with zero writes; else `ensureLabel`, add wanted, then remove every other `phase:*` (add strictly before remove; a failed remove leaves the item with the new label plus a stray, still never phase-less, and returns `FAILED` with `detail`). `clearPhase` removes all `phase:*`; none present then `NOOP`. Neither throws on a forge error: it returns `FAILED` (non-fatal). CLI line: `{verdict, issue, pr?, phase?, detail?}`. `queue.json`, ledger and config schemas are unchanged (no new config key; the lane for the marker comes from `readLaneConfig`). Other `ForgeAdapter` implementers (test fakes such as `scripts/backlog-hygiene.test.ts`) must gain the methods: grep for `ForgeAdapter` fakes at implement time.

[NEEDS CLARIFICATION: ledger code for a failed label write. The issue wants a WARN ledger row but no `V-PHASE-*` code exists and `findings-ledger.md` requires a vcode. Proposed: no new V-code; record the row as WARN under `V-INT-03` (tracked-state/convention drift, closest existing) with message prefix `phase-label-sync:`, because a new code would bump `VCODE_TABLE_ROW_COUNT`, the mercure parity snapshot and the reviewer audit registry for an advisory signal. Implementer confirms against `findings-ledger.md` before writing the doc line.]

## Dependency Blast-Radius

Consumers of the extended `ForgeAdapter` interface (`setPhase`, `clearPhase`, `upsertStateComment`):

- `scripts/lib/forge-adapter/github.ts` (`GitHubForgeAdapter`)
- `scripts/lib/forge-adapter/gitea.ts` (`GiteaForgeAdapter`)
- `scripts/lib/forge-adapter/gitlab.ts` (`GitLabForgeAdapter`)
- `scripts/lib/backlog-hygiene.ts` and its test fake `makeFakeForge` in `scripts/backlog-hygiene.test.ts`

Verification is CI-only (typecheck plus the per-backend and hygiene tests); no local run.

## Execution Strategy & Stop Conditions
- If `ForgeAdapter` gains methods and any existing fake or backend stops compiling (typecheck), then stop and add the missing methods to that fake rather than widening types to optional.
- If a backend's PR label read returns no labels field and the issue-endpoint fallback is unavailable (GitLab MR), then abort that backend's `read` with `FAILED`; never write without a successful read.
- If a test shows `setPhase` issuing a write when the wanted label is already the only `phase:*`, then halt and fix before any call-site wiring.
- If `laneOfLabel('phase:plan')`, `claim.ts`, or `classifyBlocked` behaviour changes in any existing test, then revert the change that caused it; those files stay production-unchanged.
- If `bun run build` leaves a diff on its second run, then stop and fix the source instead of committing generated trees.
- If a phase-doc edit pushes a `src/references/*.md` section past its `CONTENT_GATE_BUDGETS` ceiling (`V-CONTENTGATE-01`), then move the prose into a single `forge-sync.md` table row and shorten the phase-doc lines to a pointer.
- If the status-comment upsert (task 7) needs a forge endpoint a backend cannot offer, then return `UNSUPPORTED` as a no-op on that backend; labels alone stay sufficient and the PR still ships.

## Task Breakdown
- [ ] **Test-first, CI-verified (owner rule: no local test runs)**: write each failing test before its code but do not execute it locally; CI on the pushed head is the evidence — **AC**: `gh pr checks` on the head shows every required check green, job names quoted in the PR body.
- [ ] **T1 flow module**: add `phase.ts` with constants, `PhaseOps`, `setPhase`, `clearPhase`; `phase.test.ts` first — **AC**: tests cover swap (add new, remove old), idempotent no-op (zero `labelAdd`/`labelRemove`/`ensureLabel` calls, one read), loop-back implement to review to implement, `clearPhase`, add-before-remove ordering with a failing remove (item keeps the new label, result `FAILED`), strays (two `phase:*`) collapse to one; CI runs `scripts/lib/forge-adapter/phase.test.ts` green.
- [ ] **T2 adapter surface and backends**: extend `types.ts`; add `phaseOps()` to github, gitea, gitlab; delegate `setPhase`/`clearPhase`; additive `ensureLabel(label, meta?)` — **AC**: CI runs `github.test.ts gitea.test.ts gitlab.test.ts` green with new cases proving label add/remove hit the correct endpoint for issue and PR on each backend (GitHub REST issues endpoint, Gitea `ensureLabel` creates with colour, GitLab `issue`/`mr` kinds); Gitea creates a missing label before first add; typecheck clean.
- [ ] **T3 CLI**: `scripts/phase-label.ts` and `scripts/phase-label.test.ts` — **AC**: `--set plan --issue 5 --pr 9` sets both targets and prints one JSON line; bad phase, missing `--issue`, unknown flag exit 2 with `usage:`; a forge failure prints `FAILED` and exits 0; `--clear` removes all; no lane required (`SKIP` never returned).
- [ ] **T4 isolation tests**: add cases that `phase:plan` etc. are ignored — **AC**: `laneOfLabel('phase:review') === null`, `claimIssue` with `phase:*` labels on the issue yields `CLAIMED` and never `HELD`, `classifyBlocked` of an issue whose labels include `phase:loop` is unchanged; `ready` stays on claim (existing test unchanged and green).
- [ ] **T5 call sites**: add one `bun run scripts/phase-label.ts ...` checklist line beside every existing queue-phase write: handle (`phase-handle.md:18`, set `plan`), plan start (set `plan`), implement spawn (`phase-implement.md:9`, `--set implement --issue N`), PR opened (`phase-implement.md:28`, `--set implement --pr P` then queue review), review spawn (`phase-review.md:8`, `--set review --issue N --pr P`), loop triage (`phase-loop.md`, `--set loop`), CI-repair/fix loop-back (`orchestrator-dispatch.md:~225`, `--set implement`), and clear on merge (`phase-loop.md:9`), release (`orchestrator-dispatch.md` Release block), `phase-stop.md` stop/abandon, `blocked-*` park, campaign end — **AC**: a table in the touched docs lists transition to command; grep of `src/references` for `scripts/phase-label.ts` finds every row of the issue's transition list (handle, plan, implement, PR opened, review, loop, loop-back, merge, close, release, stop, park, campaign end); CI playbook checks (V-INVOKE-01) pass.
- [ ] **T6 hygiene sweep**: in `backlog-hygiene.ts` clear `phase:*` on closed items and on open items with no live `in-progress:*` lease and no `in-flight` queue entry — **AC**: `backlog-hygiene.test.ts` cases: stray on a closed issue cleared; on an open lease-less issue cleared; on an open claimed `in-flight` issue untouched; `--dry-run` writes nothing; report line unchanged format plus `phase cleared N` documented in `forge-sync.md`.
- [ ] **T7 wave marker (independently landable)**: `phase.ts` `formatStateMarker` renders `<!-- blackhole:state wave=<N> run=<id> phase=<name> lane=<lane> at=<ISO> -->`, backends `upsertStateComment` the single comment by marker prefix (create once, edit in place, `NOOP` when only `at` differs less than the phase) — **AC**: tests prove first call creates, second edits the same comment id (`updated`), never a second comment; `formatStateMarker` output matches the issue's exact marker string and sanitizes tokens; marker carries no secret; wave from `queue-dag.md` Step 4; carries the `<!-- blackhole:` identity prefix (forge-sync Comment Identity Marker). Phase labels do not depend on this task.
- [ ] **T8 docs**: label table + hygiene step in `forge-sync.md`, one paragraph per phase doc, one line in `coordinator-dashboard.md` (WARN rows with `phase-label-sync:` shown), ADR-054 amendment — **AC**: each named file mentions the five labels or its row; ADR-054 `## Post-acceptance amendments` cites #1778; CI doc-index and verify jobs pass; no section exceeds its content-gate budget.
- [ ] **T9 build and CI**: `bun run build` (generation only, since `src/` changed) — **AC**: the committed generated trees (`.claude/`, `.cursor/`, `codex-skills/`, `.agents/build/`, `plugins/`, root `references/`) match a rebuild (CI drift check green); no local test or verify run; CI green on the pushed head.
- [ ] **Scout Check**: improve one thing inside the diff and write the Improvement Record — **AC**: record present in the PR body ("already clean" counts).

## Sprint Contract
Done when: (1) every acceptance bullet of #1778 maps to a test or doc row above; (2) `claim.ts`, `lane.ts`, `classifyBlocked`, merge gate and V-GIT-01 code are production-unchanged and their tests green; (3) re-running a phase with the label correct performs one read and zero writes; (4) no secret or token appears in labels, comments or logs; (5) `bun run build` idempotent and CI green on the pushed head (CI is the sole verifier; no local test runs). Windows path cases apply only if a path is added (none planned); 3-OS CI (#1756) is not a blocker.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | ADVISORY: new check/script rows are not planned; if the implementer adds a check module, register it with its companions (`EXPECTED_CHECK_COUNT` live re-derived) |
| `ac_facts_literal_bump` | PASS |
