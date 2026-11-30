---
issue: #455
plan_base_commit: 4446419493e5e7a11edf5f111d1d19d18220383e
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #455

## Objective

Close the mercure-parity SOLID gap (PM-001 residual): add `V-SOLID-02`, `V-SOLID-04`, and `V-SOLID-05` to the SSOT V-code table with severities, named enforcement sites, and reviewer §3 audit bullets so all five SOLID principles (SRP, OCP, LSP, ISP, DIP) are checklist-enforced — not just the existing `V-SOLID-01/03` pair.

## Touch-Paths

- `src/references/blackhole-vcodes.md`
- `src/agents/reviewer.md`
- `scripts/lib/build/facts.ts`
- `scripts/router-local-analyze.test.ts`
- `scripts/verify.ground-truth.test.ts` (only if a hardcoded row-count fixture needs updating)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/hunt/best-practices.md` — line 10 still says "four SOLID principles"; update to **five** (SRP/OCP/LSP/ISP/DIP) in the same PR so hunt prose matches the expanded reviewer audit surface.
- `documentation/audits/mercure-parity-matrix.md` — PM-001 row evidence column still cites "SRP only"; append a one-line note that #455 closes the OCP/ISP/DIP residual (status stays `adapted` until a maintainer reconciliation pass updates it).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` (or `bun run verify` if faster for this repo) before edits; quote pass/fail counts in completion evidence. — **AC**: baseline suite green, counts quoted.

- [ ] **Add three V-code rows to SSOT table**: In `src/references/blackhole-vcodes.md`, insert three new rows immediately after the existing `V-SOLID-01/03` row (keep that bundle unchanged):

  | Code | Rule (concise) | Severity | Primary enforcement site |
  |------|----------------|----------|--------------------------|
  | `V-SOLID-02` | Open/Closed — existing code modified (switch/if-else on type tag edited per variant) instead of extended | `BLOCK` | `reviewer.md §3 (V-SOLID-02 — SOLID & DRY Compliance)` |
  | `V-SOLID-04` | Interface Segregation — interface/abstract class forces stub/no-op members implementers never use | `WARN` | `reviewer.md §3 (V-SOLID-04 — SOLID & DRY Compliance)` — in-table note: mercure MEDIUM; kept WARN here per #441 precedent (ISP is structural quality, deferrable, not autonomous-merge-blocking like OCP/DIP churn) |
  | `V-SOLID-05` | Dependency Inversion — module instantiates a concrete dependency directly instead of an injected abstraction | `BLOCK` | `reviewer.md §3 (V-SOLID-05 — SOLID & DRY Compliance)` |

  Do **not** split the existing `V-SOLID-01/03` bundle — issue scope is additive only. — **AC**: three new `| V-SOLID-0*` rows present; `V-SOLID-02` and `V-SOLID-05` severity cells read `BLOCK`; `V-SOLID-04` reads `WARN` with an in-table mercure-divergence justification; every new row's enforcement-site cell is non-empty.

- [ ] **Bump declared row count**: Set `VCODE_TABLE_ROW_COUNT` in `scripts/lib/build/facts.ts` from `72` to `75` (exactly +3). — **AC**: `grep 'VCODE_TABLE_ROW_COUNT = 75' scripts/lib/build/facts.ts` succeeds; live `src/references/blackhole-vcodes.md` `^\| V-` row count equals 75.

- [ ] **Expand reviewer §3 SOLID audit**: Under `src/agents/reviewer.md` §3 `SOLID & DRY Compliance`, add three bullets after the existing `V-SOLID-03` LSP bullet — each must cite its V-code parenthetically and reuse the mechanical triggers already defined in `src/references/hunt/best-practices.md` § Scan heuristics (cross-reference by path, do not duplicate the full calibration table — `V-INT-02`):

  1. **OCP (`V-SOLID-02`)** — flag switch/if-else chains branching on a type tag that must be edited for every new variant when extension is viable.
  2. **ISP (`V-SOLID-04`, `WARN`)** — flag interfaces/abstract classes with >7 methods where implementers stub or no-op unused members.
  3. **DIP (`V-SOLID-05`)** — flag direct concrete instantiation (e.g. `new ConcreteClient()`) inside business logic instead of constructor/parameter injection of an abstraction.

  Leave existing `V-SOLID-01` and `V-SOLID-03` bullets untouched. — **AC**: `rg 'V-SOLID-0[2-5]' src/agents/reviewer.md` returns ≥3 matches (one per new code); §3 still contains `V-SOLID-01` and `V-SOLID-03` bullets unchanged.

- [ ] **Registration tests**: Add a `describe` block to `scripts/router-local-analyze.test.ts` (same pattern as the existing `V-DOCFACT-01` / `V-UX-01` blocks) asserting:
  - table rows exist with correct severities for `V-SOLID-02` (BLOCK), `V-SOLID-04` (WARN), `V-SOLID-05` (BLOCK);
  - `reviewer.md` §3 body contains each code string.
  — **AC**: new tests pass; `bun test scripts/router-local-analyze.test.ts` green.

- [ ] **Companion doc alignment**: Update `src/references/hunt/best-practices.md` line-10 prose from "four SOLID principles" to "five SOLID principles (SRP, OCP, LSP, ISP, DIP)" and add LSP to the heuristic list (currently lists SRP/OCP/ISP/DIP but omits LSP even though reviewer audits it via `V-SOLID-03`). — **AC**: `rg 'five SOLID' src/references/hunt/best-practices.md` matches; LSP heuristic bullet present.

- [ ] **Build & verify**: Run `bun run build` then `bun run verify`. — **AC**: build succeeds; verify green including `V-GROUND-01` (row count), `V-GROUND-02` (enforcement sites), `V-CITE-01`/`V-CITE-02` (citation resolution for new rows).

- [ ] **Verify Integrity**: Full `bun run verify` + lint clean; quote counts in completion evidence. — **AC**: zero verify failures; generated dist trees contain the three new table rows (spot-check `.cursor/rules/blackhole-vcodes.mdc`).
