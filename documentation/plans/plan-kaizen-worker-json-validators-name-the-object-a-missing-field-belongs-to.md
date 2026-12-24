---
type: plan
summary: "Worker-JSON validators name the object a missing or wrong field belongs to"
status: archived
outcome: implemented
review_trigger: "on issue-close #3170"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3170"
track: quick
supersedes_adr: null
---

# Plan - Issue #3170

## Objective
Every message about a nested field carries the full path of that field, and one helper puts it there.

## Touch-Paths
- `scripts/lib/worker-json/predicates.ts`
- `scripts/lib/worker-json/shared-validators.ts`
- `scripts/lib/worker-json/validators/hunter.ts`
- `scripts/lib/worker-json/validators/router.ts`
- `scripts/lib/worker-json/validators/auditor.ts`
- `scripts/lib/worker-json/validators/planner.ts`
- `scripts/lib/worker-json/nested-paths.test.ts`
- `scripts/lib/reformulation-surface.ts` (the same gap, found while writing the specs)
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None: no reference quotes these messages, and the payload shapes do not change.

## Root cause
`requireField` writes `<field>: …` and leaves the path to its caller. Each nested validator has to add it by hand at the end. Four files forget it for some or all of their messages, and so does `validateReformulation`.

- **Chosen**: a helper `validateObjectAt(value, path, check)` beside `requireField` in `predicates.ts`, which every validator already imports. It refuses a value that is not an object, runs `check` with bare field names, and puts the path in front of every message. The validators of this issue use it, and so do the shared ones that repeat the same first and last lines.
- **Rejected**: add `.map((error) => …)` to those validators. It is the line they forgot, so the next validator can forget it again.
- **Rejected**: give `requireField` a path parameter. It changes more than 100 calls, and each nested one would have to pass the path, which is the same thing to forget.

## Task Breakdown
- [ ] **Specs first**: hunter findings and `territory`, `route` and `route.confidence`, auditor remediations and `pr`, `suggested_route` of a planner child and `reformulation`, each with the exact messages. — **AC**: they fail on the current code because the path is missing.
- [ ] **Helper**: `validateObjectAt`, used by every validator of a nested object, so none builds a path by hand. — **AC**: the new specs pass, the existing ones pass unchanged, no message has its path twice, and `route-shape.check.ts` still reads every field of `validateRoute`.
