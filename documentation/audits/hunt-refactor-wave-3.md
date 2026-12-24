---
type: analysis
summary: "Improvement hunt report: refactor, wave 3"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: refactor
wave: 3
territory:
  bands_scanned: ["scripts/lib/forge-adapter", "scripts/lib/merge-gate", "scripts/lib/worker-json", "scripts/lib/build", "scripts/lib/improvement-loop", "scripts/lib/roadmap"]
  exhausted: false
---

## Findings

The finding was checked by running the validators on payloads with missing fields.

### F1: CONFIRMED: worker-JSON validators report a nested field without the object it belongs to

- **file:line**: `scripts/lib/worker-json/validators/hunter.ts:28`, and the same in `router.ts:22-56`, `auditor.ts:16-33` and `planner.ts:99-103`
- **severity**: LOW, gain 4, effort 3. Issue #3170
- **wrong output**: two hunter findings without a `kind` give `kind: required` twice, and a route without `plan_mode` in itself and in its `confidence` gives `plan_mode: required` twice. No message says which object is meant.
- **verified by**: a run of `validateHunter`, `validateRouter` and `validateAuditor` on such payloads.

## Looked at and left alone

- The import cycles inside the scanned folders: they are between types and functions that are read at call time, so no module sees an undefined import.

## Scope of this pass

Read: the six folders under `scripts/lib` named above. Not read: `scripts/lib/campaign-status`, `scripts/lib/e2e`, `scripts/lib/eval` and `templates`.
