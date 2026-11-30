---
issue: #119
plan_base_commit: 8e41f7e
track: standard
---

# Plan - Issue #119: feat(router): local-analyze confidence-boost mechanism (ADR-004 step 5b)

## Objective

Add the **local-analyze confidence-boost mechanism** to the `router` agent
(`src/agents/router.md`), per ADR-004's Amendment section ("Corrected spec: 'local-analyze'
confidence boost (x-analyze parity)", lines 361-384 of
`documentation/decisions/ADR-004-adaptive-phase-routing.md`). This is a router-internal
sub-step: when the router's computed `route.confidence.plan_mode` falls below
`router_confidence_thresholds.plan_mode` (default 70), the router runs a direct grep/glob
scan — no agent spawn — over the routed issue's own declared `touch_paths`, before falling
back to the cautious `plan_mode: full` default. The scan may only ever **raise**
`route.confidence.plan_mode` and/or `route.security_review_required`; it is structurally
incapable of lowering either value. This is the safety-critical invariant this plan makes
mechanically unambiguous (see § Codebase Conventions and § Database/API Schema Changes) —
it is not left to implementer interpretation.

Constraints from the issue AC:
- Trigger: low `plan_mode` confidence only (never triggers on `split`/`design` confidence).
- No agent spawn — router performs the scan itself (keeps router haiku/sonnet-tier cheap
  per ADR-004 "cheapest capable model" discipline).
- Scoped strictly to the routed issue's declared `touch_paths` — never a full-repo scan.
- May influence only `plan_mode` (confidence) and `security_review_required` — never
  `needs_split`, `needs_design`, `task_type`.
- Security-pattern match → **monotonic raise-only** on `security_review_required`.
- One-line false-positive verification before trusting any grep hit.
- Every scan's match/non-match is recorded in the routing decision's ledger row
  (`findings-ledger.json` `routing_decisions[]`), not just the resulting confidence number.

## Touch-Paths

- `src/agents/router.md` — new `## Local-analyze confidence-boost mechanism (ADR-004 step
  5b)` section (mechanism spec) — issue's own declared touch-path.
- `documentation/decisions/ADR-004-adaptive-phase-routing.md` — reference-only per the
  issue; no content edit expected (the Amendment section already fully specifies this
  mechanism; only touch if implementation surfaces a genuine inconsistency with the
  Amendment text, and if so, treat that edit as a correction, not a redesign).
- `src/references/findings-ledger.md` — **touch-path extension, justified below** — adds
  the `local_analyze` field to the `routing_decisions[]` row schema (§ Database/API Schema
  Changes). Required to satisfy AC "every scan's match/non-match recorded in the routing
  decision's ledger entry": the row schema has no free-form evidence slot today.
- `src/references/blackhole-vcodes.md` — **touch-path extension, justified below** — adds
  two new V-codes (`V-SEC-09`, `V-SEC-10`) operationalizing the monotonicity invariant and
  the false-positive verification requirement as checkable review items.
- `src/references/ground-truth.md` — **mechanically required companion edit** — bump
  `vcode_table_rows` 29 → 31 to match the two new rows (`V-GROUND-01` fails `bun run
  verify` otherwise; same mechanical link #124 used for its own 27 → 29 bump).
- `.claude/rules/blackhole-vcodes.mdc`, and all other build-target mirrors
  (`.agents/build/`, `.claude/`, `.cursor/`, `codex-skills/`, `plugins/blackhole/`,
  `references/`, `rules/`, `skills/`) — **build output only**. Never hand-edit. Regenerate
  via `bun run build` and commit the regenerated mirrors alongside the `src/` diff (same
  discipline as PR #124).

### Decision Record — Touch-Paths correction

- **Context**: the issue's stated Touch-Paths list only `src/agents/router.md` and the ADR
  (reference-only). The AC's ledger-logging and monotonicity requirements are not
  satisfiable inside `router.md` alone without violating this codebase's own SSOT/DRY
  convention (`router.md` § Schema reference: "field names... are frozen at
  `queue-dag.md`... single source of truth... do not re-tabulate").
- **Alternatives**: (a) inline the ledger row's new field shape directly in `router.md`,
  duplicating what should be schema-SSOT content (violates `V-DRY-01`, and diverges from
  every other router.md schema reference, which points at `findings-ledger.md`/
  `queue-dag.md` rather than re-stating shapes); (b) extend `findings-ledger.md` (the true
  schema source, exactly where the sibling `routing_decisions[]` schema already lives) and
  `blackhole-vcodes.md` (the true V-code source), then reference them from `router.md`.
- **Choice**: (b), the same pattern PR #124 used verbatim for an analogous situation
  ("Touch-path correction... edit `src/references/blackhole-vcodes.md` and let `bun run
  build` regenerate all mirrors, plus a justified extension to `ground-truth.md`").
- **Confidence**: High — directly precedented by a merged PR against this same ADR.

## Critical Files

- `src/agents/router.md` — the router agent's full behavioral spec; a mis-specified
  monotonicity clause here is the actual safety hole this issue exists to close.
- `src/references/findings-ledger.md` — ledger schema SSOT; malformed schema here breaks
  every future consumer of `routing_decisions[]` rows, not just this mechanism.
- `src/references/blackhole-vcodes.md` + `src/references/ground-truth.md` — the
  `V-GROUND-01` row-count check is a hard `bun run verify` gate; a mismatch fails CI
  immediately for every subsequent PR, not just this one.

## Codebase Conventions

| Touchpoint | Established pattern | Source |
|---|---|---|
| Schema definitions | Live in `references/*.md` (queue-dag.md, findings-ledger.md, worker-schemas.md); agent `.md` files reference them, never re-tabulate (`V-DRY-01`) | `router.md` § Schema reference |
| New V-codes | Added to `blackhole-vcodes.md` table; `ground-truth.md` `vcode_table_rows` bumped in the **same PR** (`V-GROUND-01`, mechanical) | PR #124 (V-SEC-07/08 addition) |
| Confidence-gate precedence | "Void route → per-flag confidence gate → flag-specific dispatch", documented once in `orchestrator.md` § Route-derived dispatch and mirrored (not restated) in `review-core.md` § Security-mode review | `orchestrator.md` lines 39-96, `review-core.md` lines 70-94 |
| Ledger write protocol | `jq` read-modify-write + `.tmp`/`mv` atomic pattern; append-only; dedup by key before append | `blackhole-state.md`, `findings-ledger.md` § Write protocol |
| Sole edit surface | `src/` only; 5 build targets regenerated via `bun run build`, all committed together | ADR-004 Implementation Order footer; PR #124 "Build mirrors regenerated" |
| Cautious-default philosophy | Ambiguous/low-confidence → the more cautious outcome, never the more permissive one (repeated throughout ADR-004: `task_type` label conflicts, `plan_mode`/`needs_design`/`security_review_required` confidence-gate defaults) | ADR-004 Decision + Trade-offs table |
| Prose-only changes need no new test files | When a change is agent behavioral spec / documentation with no unit-testable TypeScript logic, `bun test` baseline is re-verified but no new `.test.ts` file is required (`V-YAGNI-01`) | PR #124 Test Plan: "Zero regressions, zero new test files (docs-only... no unit-testable prose logic exists)" |

## Database/API Schema Changes

### 1. `findings-ledger.json` — `routing_decisions[]` row (extend, backward-compatible)

Add one new optional field, `local_analyze`, to the row shape documented in
`findings-ledger.md` § "Routing decision records". `null` when the scan did not trigger
(i.e. `route.confidence.plan_mode` was already ≥ threshold, or the router step predates
this mechanism/is `void route`).

```json
{
  "id": "R-00042",
  "issue_ref": 298,
  "trigger": "initial",
  "route": { "...": "unchanged, see queue-dag.md § route object" },
  "local_analyze": {
    "triggered": true,
    "reason": "plan_mode confidence 55 < threshold 70",
    "touch_paths_scanned": ["src/auth/session.ts"],
    "matches": [
      {
        "file": "src/auth/session.ts",
        "line": 12,
        "pattern": "auth/",
        "verified": true,
        "classification": "real"
      }
    ],
    "security_review_required_raised": true,
    "plan_mode_confidence_boosted": false
  },
  "created_at": "2026-07-04T12:00:00.000Z"
}
```

| Field | Values | Notes |
|---|---|---|
| `local_analyze` | object \| `null` | `null` when the scan did not trigger this pass |
| `.triggered` | boolean | Always `true` when the object is non-null (kept for readability/future-proofing the `null` shorthand) |
| `.reason` | string | Human-readable trigger justification (which confidence score, threshold) |
| `.touch_paths_scanned` | string[] | The exact globs/paths scanned — the routed issue's own `touch_paths`, never repo-wide |
| `.matches` | array (may be empty) | One entry per **candidate** grep/glob hit, including hits later discarded by the false-positive verification step |
| `.matches[].file` / `.line` | string / number | Location of the candidate match |
| `.matches[].pattern` | string | Which security-adjacent pattern matched (`auth/`, `security/`, `crypto/`, `*secret*`, `*cred*`, `*token*`, `*passwd*`, `migrations/`) |
| `.matches[].verified` | boolean | Result of the one-line verification step (re-read the line) |
| `.matches[].classification` | `real` \| `comment` \| `fixture` \| `string-literal` | Only `real` classifications may raise `security_review_required`; the array retains discarded candidates too, for audit |
| `.security_review_required_raised` | boolean | Did this scan raise the flag from `false`→`true`? (`false` if it was already `true`, or if no `real` match) — this is the auditable proof of the monotonicity invariant, not just the final value |
| `.plan_mode_confidence_boosted` | boolean | Did this scan raise `route.confidence.plan_mode`? |

**Non-goal**: no change to the `route` sub-object's own shape (`queue-dag.md` § `route`
object is untouched — `plan_mode`/`security_review_required`/`confidence.plan_mode` remain
exactly as frozen; this mechanism only changes *how their values are computed*, and adds a
sibling audit-trail field to the ledger row, not to `route` itself).

### 2. `blackhole-vcodes.md` — two new rows

Insert immediately after the existing `V-SEC-08` row (keeps the V-SEC block contiguous,
matches PR #124's own insertion convention of appending after the last existing row in the
same family):

| Code | Rule | Severity |
|---|---|---|
| `V-SEC-09` | Local-analyze confidence-boost scan may only **raise** `security_review_required` — a clean/absent scan result must never lower an already-`true` value | `BLOCK` |
| `V-SEC-10` | Local-analyze grep matches must pass the one-line false-positive verification (comment/fixture/string-literal check) before counting toward a raise | `WARN` |

`ground-truth.md` `vcode_table_rows`: `29` → `31` (same PR, mechanical, `V-GROUND-01`).

### 3. `.blackhole/config.json` / `config-template.md`

**No change.** `router_confidence_thresholds.plan_mode` (default `70`) already exists and
is the exact threshold this mechanism's trigger condition consumes — confirmed by reading
`config-template.md` and `orchestrator.md` § Route-derived dispatch step 3. No new config
key is introduced (`V-CONFIG-01` — reuse the established threshold, do not add a
parallel one).

## Execution Strategy & Stop Conditions

1. **Monotonicity formula — spelled out exactly, not left to implementer judgment**:

   ```
   base_security = router's own content-classification result for security_review_required
                    (computed exactly as before this mechanism existed — unchanged)
   scan_raises_security = true  IFF  at least one verified (`classification: "real"`) match
                    against the pattern list below, found within the routed issue's own
                    declared touch_paths
   final_security_review_required = base_security OR scan_raises_security
   ```

   This is the only legal formula. `scan_raises_security = false` must **never** be used to
   overwrite an already-`true` `base_security` — the OR is one-directional by construction,
   not by a conditional check the implementer could get backwards. Any implementation that
   assigns `security_review_required := scan_raises_security` (overwrite) instead of `:=
   base_security OR scan_raises_security` (union) is a `V-SEC-09` BLOCK finding at review.

2. **Security-adjacent pattern list (verbatim from ADR-004 Amendment, restate directly in
   `router.md` — do not reference-only, since the router must be self-sufficient without a
   live ADR read at runtime)**:
   `auth/`, `security/`, `crypto/`, `*secret*`, `*cred*`, `*token*`, `*passwd*`,
   `migrations/`.

3. **Two-part scan mechanism** (both parts scoped to the routed issue's own
   `queue.json issues.<n>.touch_paths`, never repo-wide):
   - **(a) Path-glob check**: do any of the issue's declared `touch_paths` glob strings
     themselves contain/match a security-adjacent pattern (e.g. `touch_paths` includes
     `"src/auth/**"`)? No file I/O needed — a pure string/glob match against the declared
     paths.
   - **(b) Content grep**: for files that exist on disk and match the declared
     `touch_paths` globs, grep file contents for the pattern list's keyword forms
     (`secret`, `cred`, `token`, `passwd` as identifier/string substrings; `auth/`,
     `security/`, `crypto/`, `migrations/` as path-fragment forms already covered by (a) but
     also checked in-content for e.g. import statements).
   - Every candidate hit from (a) or (b) is logged to `local_analyze.matches[]`
     (§ schema above) **before** verification, so discarded candidates remain auditable.

4. **False-positive verification (x-analyze Phase 2.5 parity)**: for every candidate match
   from step 3, re-read that one line only (not the whole file) and classify:
   - `comment` — line is `//`, `#`, `/* ... */`, or inside a block comment
   - `fixture` — line is inside a test fixture / mock data file (path contains
     `__tests__`, `.test.`, `fixtures/`, `mocks/`)
   - `string-literal` — the match is inside a string literal used as example/doc text, not
     an actual reference/import/usage
   - `real` — none of the above; treat as a genuine security-adjacent touch
   - Only `real` classifications count toward `scan_raises_security` in step 1's formula.

5. **Trigger condition — resolved mapping**: ADR-004 Amendment says "Trigger: Axis 6
   (plan-strategy) confidence below threshold." This codebase's `route.confidence` object
   has exactly four keys (`split`, `design`, `plan_mode`, `security` — `queue-dag.md` §
   `route` object); there is no "Axis 6" field anywhere in this repo's own schema. "Axis 6
   (plan-strategy)" is x-analyze's external terminology for the flag this ADR's own mapping
   table already calls `plan_mode` ("plan-strategy" ≈ `plan_mode`; ADR-004 Appendix: "x-plan
   | existing-phase | Plan — `plan_mode` selects planner track"). **Resolved as**: trigger =
   `route.confidence.plan_mode < router_confidence_thresholds.plan_mode` (default `70`).
   High-confidence resolution (only 4 confidence keys exist; name correspondence is exact;
   no alternate mapping is plausible) — not treated as a `[NEEDS CLARIFICATION]` marker.

6. **`plan_mode` boost direction — generalized from the mechanism's own name**: the
   Amendment states the security constraint explicitly ("may only RAISE... never lower
   it") but is silent on whether `plan_mode` confidence can be lowered by a match. Resolved:
   this is a **confidence-boost** mechanism by name and design — it is additive-only for
   *both* flags it may influence. A clean scan (no `real` matches, narrow touch_paths) may
   raise `route.confidence.plan_mode` toward the threshold (enabling `quick` selection that
   would otherwise fall to `full`). A scan that finds `real` security-adjacent matches does
   **not** raise `plan_mode` confidence (finding security-sensitive content is not
   corroborating evidence for a lighter-weight plan track) — it simply leaves
   `plan_mode` confidence at its pre-scan value while separately raising
   `security_review_required` per step 1. The mechanism never actively lowers either value.
   This generalizes the ADR's explicit security-only "never lower" language to the whole
   mechanism, which is the more cautious reading and consistent with ADR-004's repeated
   "ambiguous → more cautious" philosophy.

7. **Stop condition — no dispatch-consumer changes in scope**: this issue only changes how
   `router` *computes* `route.confidence.plan_mode` and `route.security_review_required`
   before returning them. `orchestrator.md` § Route-derived dispatch and `review-core.md` §
   Security-mode review already *consume* these fields unconditionally once set — neither
   file needs to change, and neither is a declared touch-path. If implementation discovers
   either file needs a change to correctly consume the boosted values, **stop and escalate**
   — that would mean the existing consumer contract is broken by this change, which is a
   scope-expansion signal, not a small fix-up.

8. **Stop condition — ledger schema drift**: if `findings-ledger.md`'s `routing_decisions[]`
   row schema needs any change beyond adding the single `local_analyze` field (§ Database/API
   Schema Changes), stop — that signals the schema design in this plan was wrong, not a
   green light to freelance a different shape.

9. **No new `.ts` code, no new `.test.ts` files expected**: this is a prose/behavioral-spec
   change (agent markdown + reference schema docs), matching PR #124's precedent exactly.
   `scripts/validate-worker-json.ts` validates the router's **returned JSON envelope**
   (`{status, route, trigger}` — `worker-schemas.md` § Router) which is unchanged by this
   issue; it does not validate `routing_decisions[]` ledger rows (no existing validator
   covers that array), so no validator code changes are in scope. If an implementer finds
   themselves writing new `.ts` logic to satisfy this issue, stop — that is scope creep
   beyond "direct grep/glob scan... no agent spawn" prose spec.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` and `bun run build && bun run verify`
      before any edit; capture pass counts as the baseline (mirrors PR #124's documented
      baseline: 195/195 tests, 18/18 verify checks — re-confirm current counts since queue
      has advanced since #124).
- [ ] **Write Failing Tests**: N/A for this issue — no unit-testable TypeScript logic is
      introduced (prose/schema-doc change only, `V-YAGNI-01`, matching PR #124's precedent).
      Acceptance verification is checklist-driven against the AC + this plan's § Execution
      Strategy formulas, not `bun test` assertions.
- [ ] **Implement Minimal Logic — `src/agents/router.md`**: add
      `## Local-analyze confidence-boost mechanism (ADR-004 step 5b)` section, positioned
      after the existing `## Confidence` section and before `## Write protocol`. Must
      include, in this exact order: trigger condition (item 5), pattern list (item 2),
      two-part scan mechanism (item 3), false-positive verification (item 4), monotonicity
      formula (item 1, stated as a formula/pseudocode block — not prose alone), plan_mode
      boost direction (item 6), and a one-line pointer to `findings-ledger.md` § "Routing
      decision records" for the `local_analyze` ledger-row shape (do not re-tabulate the
      shape here — `V-DRY-01`, matches the section's own "Schema reference" convention).
- [ ] **Implement Minimal Logic — `src/references/findings-ledger.md`**: add the
      `local_analyze` field to the `routing_decisions[]` row schema + field-rules table per
      § Database/API Schema Changes item 1.
- [ ] **Implement Minimal Logic — `src/references/blackhole-vcodes.md`**: insert `V-SEC-09`
      and `V-SEC-10` rows after `V-SEC-08` per § Database/API Schema Changes item 2.
- [ ] **Implement Minimal Logic — `src/references/ground-truth.md`**: bump
      `vcode_table_rows` to match the new row count (29 + 2 = 31).
- [ ] **Rebuild mirrors**: `bun run build`; diff-review the regenerated `.claude/`,
      `.cursor/`, `codex-skills/`, `plugins/blackhole/`, `references/`, `rules/`, `skills/`
      trees to confirm only the expected 4 source files' content propagated (no unrelated
      drift).
- [ ] **Verify Integrity**: `bun test` (expect the same pass count as baseline — zero new
      tests, zero regressions) and `bun run build && bun run verify` (expect
      `V-GROUND-01` to pass with the new row count, all other checks unchanged green).
- [ ] Confirm every AC checkbox from the issue maps to a specific section of the edited
      `router.md` (trigger / mechanism / scope-of-influence / security bypass /
      verification / ledger logging / build+verify green) — do not mark the plan
      implementable until this mapping is explicit in the PR description, mirroring PR
      #124's "Decision Records (from the approved plan)" section.

## Sprint Contract

Done when:
1. `src/agents/router.md` contains the local-analyze section with all 6 sub-elements from
   § Execution Strategy items 1-6, in the exact formula/pseudocode form specified (not
   paraphrased prose that could be misread).
2. `src/references/findings-ledger.md`'s `routing_decisions[]` schema documents
   `local_analyze` exactly as specified in § Database/API Schema Changes item 1.
3. `src/references/blackhole-vcodes.md` has `V-SEC-09` (BLOCK) and `V-SEC-10` (WARN) rows;
   `ground-truth.md` `vcode_table_rows` = 31.
4. All 5 build targets regenerated (`bun run build`) and committed alongside the `src/`
   diff.
5. `bun test` shows zero regressions vs. the freshly-captured baseline.
6. `bun run build && bun run verify` is fully green (all checks, including `V-GROUND-01`).
7. PR body contains `Closes #119` (`V-GIT-01`) and a Decision Records section mapping each
   AC line to the corresponding `router.md` sub-section, per Task Breakdown's last item.
8. No file outside § Touch-Paths (including its two justified extensions) is modified,
   except mechanical build-output mirrors.
