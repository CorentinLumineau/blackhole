---
type: plan
summary: "Withhold route-record reason and roadmap Why rationale for security-named issues"
status: archived
outcome: implemented
review_trigger: "on issue-close #2077"
created: 2026-12-08
last_updated: 2026-12-08
---
# Plan - Issue #2077

## Objective

Withhold the free-text rationale that PR #2076 (issue #2073) left exposed on two surfaces: the
router rationale of a security-routed issue (route records) and the Pareto rationale of a
V-SEC-named issue (roadmap `Why` cell). Other free-text surfaces are out of scope. Priority 40
(gain 5, effort 3), above the filing gate.

Stamped against `origin/main` (`24a7b89`), not local `HEAD` (`be17f6b`), which is 3 commits
behind and lacks `namesSecurityCode` (merged by #2076). The implementer works from a branch off
`origin/main`.

## Touch-Paths

- `scripts/lib/decision-journal.ts` (route redaction; export `namesSecurityCode`)
- `scripts/lib/decision-journal.test.ts` (route-record test)
- `scripts/lib/roadmap/render.ts` (`whyOf` guard)
- `scripts/lib/roadmap/render.test.ts` (Why-cell test)
- `src/references/status-page.md` (withheld-text list), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Task Steps

1. **Journal, route record.** In `projectLedger` (`decision-journal.ts`, the `routes.forEach` block),
   set `reason` to `null` when `flags.security_review_required === true && !opts.includeSecurityText`;
   otherwise `str(r.rationale)` as today. The route `text` is flag names only, so it stays.
   **AC**: with the router's `security_review_required: true`, `buildDecisionJournal(dir)` returns
   the `route:` record with `reason: null`, and `includeSecurityText: true` returns the rationale.
   Test (`decision-journal.test.ts`, `security findings` describe, using a fixture
   `routing_decisions` row with a distinct rationale constant): asserts `JSON.stringify(hidden)`
   does not contain the rationale (fails on the unfixed code), and a route without the flag keeps
   its reason.
2. **Export the predicate.** Change `const namesSecurityCode` (`decision-journal.ts:57`) to
   `export const`. No second regex (V-DRY-01, V-INT-02).
   **AC**: `grep -rn "V-SEC-" scripts/lib/roadmap/` shows no regex; `render.ts` imports `namesSecurityCode`.
3. **Roadmap Why cell.** In `render.ts`, `whyOf` drops `issue.pareto?.rationale` when
   `namesSecurityCode(issue)` (QueueIssue passes as `Record<string, unknown>` with a cast if the
   type needs it); the `drain:`/`action:`/`held:` prefix stays. Import direction is
   roadmap to decision-journal; the journal does not import roadmap, so there is no cycle.
   **AC**: `buildRoadmap` rows for an issue with title `Fix X (V-SEC-03)` or label `V-SEC-04` have a
   `why` without the rationale text, and an ordinary issue is unchanged. Test in `render.test.ts`
   with two such issues plus a control; asserts the rendered body (`renderRoadmapBody`) does not
   contain the rationale constants.
4. **Doc.** In `src/references/status-page.md` (§ Decisions panel, lines ~237-239) add a third
   case: the `reason` of a route record whose route has `security_review_required: true`. Mention
   that the roadmap `Why` cell also omits a V-SEC-named issue's rationale.
   **AC**: `grep -n "security_review_required" src/references/status-page.md` hits that list.
5. Run `bun run build` so the generated mirrors match (rebuilt mirrors are required before push), then push; CI verifies.
   No local test suite (ci-first rule); at most one focused spec of the two touched test files.

## Documentation Impact

`src/references/status-page.md` (step 4) and its generated copies. No other companion doc names the roadmap Why cell's content.

## Cross-checks

- Data-structure citation: `namesSecurityCode` reads `issue.title` and `issue.labels` of a queue
  issue (`decision-journal.ts:57-59`); the production consumer is `decision-journal.ts:230`, which
  passes the raw queue issue record, the same shape `QueueIssue` has.
- Pareto: gain 5, effort 3, priority 40, at or above 30.
- Note: a router-recorded route has no title or labels, so the route-record rule keys on the
  route flag, per the issue's AC, not on `namesSecurityCode`.
