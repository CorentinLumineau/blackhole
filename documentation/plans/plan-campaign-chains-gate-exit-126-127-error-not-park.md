---
type: plan
summary: "Treat gate exit 126/127 as outcome error instead of park in campaign-chains (issue #2601)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2601"
created: 2026-12-19
last_updated: 2026-12-19
---

# Plan - Issue #2601

## Objective
In `workflows/campaign-chains.js`, a gate step whose agent reports exit `126` (not executable) or `127` (command not found) is an environment failure, not a V-AUTO-03 verdict. Return `outcome: "error"` with a reason naming the missing binary instead of `park` (or `design-concept`), at both gate call sites: the dispatch gate (`dispatchOne`, `gateIssue`) and the decide-mode plan gate (`planGateIssue`). Genuine refusals (exit 1, 2, null, non-integer) keep their current behavior. The optional `bun()` PATH hardening is left out (KISS, issue marks it optional).

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`

The workflow ships verbatim (`scripts/lib/build/workflows-ship.test.ts`); no build-source mirroring beyond what `scripts/lib/build/targets.ts` already does for it.

## Task Steps
1. Test first (red): in `workflows/campaign-chains.test.ts` add
   - a dispatch case: gate result `{ exit: 127 }` and `{ exit: 126 }` yield `outcome: 'error'`, a `reason` mentioning the exit code, and no claim/implement/audit/review agent call;
   - the same for a route with `needs_design: true` (must be `error`, not `design-concept`);
   - a decide-mode case: `ui: true` route with plan gate `{ exit: 127 }` yields `outcome: 'error'`, not `park`.
   Existing `exit 1`/`exit 2`/`null` park tests stay unchanged and must still pass.
2. In `workflows/campaign-chains.js` add a small helper next to `passesGate` (line ~160): `const gateUnrunnable = (gate) => gate !== null && typeof gate === 'object' && (gate.exit === 126 || gate.exit === 127)`, with one comment stating that these codes mean the shell could not run the command.
3. Use it in `dispatchOne` (line ~422) before the `refused` branch and in the decide plan-gate branch (line ~351): `return failed(it, \`gate command could not run (exit ${gate.exit}); check that bun is on PATH\`)`. Keep `gate_exit` out of the error row unless `failed` already carries it (no new fields).
4. Run the single workflow test file (`with-test-lock`, scoped to `workflows/campaign-chains.test.ts`); CI runs the full suite.

## Acceptance Criteria
- **AC**: a gate agent reporting exit 127 (and 126) yields `outcome: "error"`, never `park` or `design-concept`, in dispatch mode. Test: `workflows/campaign-chains.test.ts` dispatch case above.
- **AC**: the decide-mode plan gate reporting exit 127 yields `outcome: "error"`. Test: `decide plan gate` describe block.
- **AC**: exit 1, 2, null, `{}`, string and fractional exits still park (existing `test.each` cases at the dispatch and decide gates stay green).

## Bugfix Root Cause
`dispatchOne` and the plan-gate branch treat every non-zero exit as a V-AUTO-03 refusal (`passesGate` is exit-0-only), so a shell that could not find `bun` (127) is indistinguishable from a verdict and parks a ready issue into owner decisions. Alternative considered: only fixing `bun()` PATH resolution; rejected as sole fix because any other missing binary or non-executable script would park the same way, and the issue asks for the error outcome as the contract.

## Threat Screen
`route.security_review_required=false`: threat escalation check inert.
