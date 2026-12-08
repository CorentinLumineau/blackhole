---
type: plan
summary: "Make campaign-chains decide mode park a ui:true unsized issue whose plan lacks ui_gate or threat_screen_passed instead of returning implement"
status: archived
outcome: implemented
review_trigger: "on issue-close #2079"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2079

## Objective
The `campaign-chains` decide mode returns `outcome: implement` for a `route.ui: true`, non-`size:xs` issue whose plan lacks `ui_gate` (or carries `ui_gate: pending`), and for a `route.security_review_required: true` issue whose plan lacks `threat_screen_passed`. Make decide refuse that: a deterministic script reads the plan frontmatter, route and size and the workflow returns `park` instead of `implement`. Root cause: `decideOne` trusts the planner's `status: complete` and never inspects the plan file (`workflows/campaign-chains.js:213`), so a planner under-run is only caught at review (`V-UI-01`).

## Touch-Paths
- `scripts/lib/route-artifacts.ts` (add pure `planGateVerdict`, next to `dispatchVerdict`)
- `scripts/lib/route-artifacts.test.ts` (existing)
- `scripts/plan-gate.ts` (new CLI, thin wrapper; exit 0 pass, 1 refuse with reasons on stderr, 2 usage)
- `scripts/plan-gate.test.ts`
- `scripts/lib/unit-size.ts` (shared `bareSize` normalizer for queue sizes such as `xs` and `size:xs`)
- `workflows/campaign-chains.js` (decideOne runs the gate after `planOne`)
- `workflows/campaign-chains.test.ts`
- `src/references/phase-plan.md` and `src/references/worker-schemas.md` (one sentence each naming the decide-time check; no restatement of the rule)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`None — the only prose touched is the two reference sentences above; no companion file (ARCHITECTURE.md, DESIGN.md, ADR index) changes.`

## Task Steps
1. **Pure verdict (test first).** In `scripts/lib/route-artifacts.ts` add `planGateVerdict({ route, size, frontmatter })` returning `{ ok, reasons }`:
   - `route === null` or `route.ui !== true` skips the UI leg; otherwise, when `size !== 'size:xs'` (null/unset size is gated, ADR-017 cautious default), require `frontmatter.ui_gate`: absent -> reason `ui_gate missing (route.ui: true, size not xs)`; `pending` -> reason `ui_gate: pending, awaiting owner interpretation approval`; `approved` -> ok.
   - When `route.security_review_required === true`, require `threat_screen_passed: true` or a `## Threat Model` marker passed in as `hasThreatModel`; otherwise reason `threat_screen_passed missing (security_review_required: true)`.
   - Reuse `parseMdFrontmatter` + `parseFrontmatterFields` from `scripts/lib/build/content.ts` (the reader `carry-staged-artifacts.ts` uses); do not write a second one (V-INT-02).
2. **CLI.** `scripts/plan-gate.ts --issue <N> --campaign-dir <abs .blackhole> --ui <true|false> --security-review-required <true|false>`: reads `plans/issue-N.md` frontmatter, the issue's size from `queue.json` (`size` field, else a `size:*` label), calls `planGateVerdict`, prints reasons prefixed `plan-gate: issue #N (V-UI-01)`. Flags via `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts` (V-ARGV-01 pattern). A missing plan file with a route that needs a gate is a refusal, not a pass (fail closed). The two route booleans are passed as flags because decide runs before `record-route`, so no route is on disk yet, and no free-text route field may reach the command line.
3. **Workflow.** In `decideOne` (implement branch, `workflows/campaign-chains.js:210-213`) after `planOne` succeeds, run the gate through a haiku `general-purpose` agent exactly like `gateIssue` (same `GATE_SCHEMA`, `passesGate`, integer exit 0 only), invoked with the route's two booleans. Non-zero exit -> `{ issue, outcome: 'park', route, gate_exit, ...withRouter(routed) }`; exit 0 -> `implement` as today. Same treatment in the investigate branch is out of scope (it re-routes afterwards and its plan is regenerated at dispatch).
4. **Docs.** One sentence in `phase-plan.md` (Planner gate) and `worker-schemas.md` (`ui_pending_approval` bullet) pointing at `scripts/plan-gate.ts` as the decide-time enforcement; the orchestrator still owns flipping `ui_gate: pending` to `approved`.
5. **Build.** `bun run build` to regenerate mirrors (`.claude/workflows/`, `plugins/blackhole-claude/workflows/`, others per `targets.ts`). Verification stays CI-first (no full local suite): run only the touched spec files.

## Acceptance Criteria
- **AC1** (`scripts/plan-gate.test.ts` or the route-artifacts test): `planGateVerdict` fed route `{ui:true}`, size `null`, frontmatter without `ui_gate` returns `ok: false` with a reason naming `ui_gate`; the same with `ui_gate: pending` returns `ok: false`; with `ui_gate: approved` returns `ok: true`; `size:xs` with no `ui_gate` returns `ok: true`; `route.ui: false` with no `ui_gate` returns `ok: true`; `security_review_required: true` without `threat_screen_passed` returns `ok: false`. The CLI test writes a temp `.blackhole` with a ui:true unsized queue entry and a plan lacking `ui_gate` and asserts exit 1; with `ui_gate: approved` asserts exit 0; with no plan file asserts exit 1.
- **AC2** (`workflows/campaign-chains.test.ts`): decide mode with a ui:true unsized route, planner stub `complete` and gate stub `{exit: 1}` yields outcome `park` (not `implement`) carrying `gate_exit: 1`; with gate stub `{exit: 0}` the outcome stays `implement`; a gate stub returning null or a non-integer exit yields `park` (fail closed).
- Test first: both specs are written red before the code (run each single spec locally only; CI runs the suite).

## Execution notes
- Reviewed data-structure assumption: `size` is read from `queue.json` `issues[N].size` (null here) with a `size:*` label fallback, matching how `scripts/lib/unit-size.ts` consumes `SizedMember.size`.
- Out of scope, filed separately if wanted: a planner returning `blocked`/`ui_pending_approval` is currently reported by `planOne` as an `error` outcome rather than `park`; the gate script covers the under-run case this issue describes.

## Pareto
Gain 5, Effort 3, Priority 40 (>= 30, proceed).
