---
type: adr
summary: "A tiered behavioural eval harness with zero runtime dependencies: an offline replay tier gated by V-EVAL-01..03 in bun run verify, plus an opt-in live tier run by hand; ported from Mercure's harness decision rather than reusing it"
status: accepted
review_trigger: "on a change to fixtures/evals, scripts/lib/eval or the V-EVAL rows"
created: 2026-12-11
last_updated: 2026-12-23
related:
  - documentation/reference/behavioural-eval-harness.md
  - documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md
---

# ADR-135: Tiered behavioural eval harness

## Status

accepted. Issue #2251. The Mercure harness decision this ports lives in the Mercure repository, not in this tree; this ADR is the Blackhole-side decision.

## Context

Every prompt-enforced V-code in `src/references/blackhole-vcodes.md` was proven only by a registration test (the prompt mentions the code). Nothing replayed a reviewer or worker run, so a prompt edit could silently stop catching a rule while the suite stayed green. Mercure solved this with a tiered harness ; Blackhole needs the same guard without adding a runtime dependency or putting model calls in pull request CI.

## Decision

1. **Tier 1, offline, blocking.** Committed fixtures under `fixtures/evals/` are replayed in `bun run verify` by `scripts/checks/enforcement-coverage.check.ts`: `V-EVAL-01` (inventory and row-level proof, ratcheted exemption budgets), `V-EVAL-02` (SHA-256 staleness locks tying each fixture to the composed prompt, V-code rows and audit modules it depends on), `V-EVAL-03` (replay of every reviewer and worker fixture).
2. **Tier 2, live, opt-in.** `bun run eval:record` records fixtures and `bun run eval:live` scores them against a real model with confidence intervals. It spends quota, so it runs by hand and never in pull request CI. No scheduled workflow ships with this decision.
3. **Provenance is explicit.** A fixture's `meta.json` / `fixture.json` carries `provenance`. The seed fixtures are `synthetic-seed`: hand-authored, so Tier 1 replay on them guards the assertion and aggregation wiring, not the reviewer prompt's judgment. Only a fixture re-recorded with `eval:record` counts as behavioural proof of the prompt (V-UNFALSIFIABLE-01: a gate must not be satisfied by the party it checks).
4. **Ratchet.** `fixtures/evals/exemption-budget.json` caps permanent exemptions and pending-fixture rows and sets a `minRows` floor, so coverage cannot shrink silently.

## Alternatives Considered

- **Live model calls in PR CI.** Rejected: cost, quota and nondeterminism in a blocking gate.
- **Registration tests only (status quo).** Rejected: cannot detect a prompt regression.
- **Depend on Mercure's harness.** Rejected: Blackhole ships as a plugin with no runtime dependencies and its own V-code table.

## Consequences

- `bun run verify` gains three blocking checks; any edit to `src/agents/*.md` or a declared audit module requires `bun run eval:lock write`. That refreshes the lock only: a recorded fixture whose `recordedInputs` no longer match its prompt is reported as not re-recorded and does not count as `covered` until `bun run eval:record` records it again.
- Adding a V-code row requires an inventory regeneration (`bun run eval:inventory`) and a coverage-map entry.
- The 84 pending-fixture rows are the backlog for real recorded fixtures.
