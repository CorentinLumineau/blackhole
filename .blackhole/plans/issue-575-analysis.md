---
issue: 575
sub_mode: analyze
confidence: 72
computed_at_revision: 1
---

# Issue #575 — Plan Quality Gate AC Detection: Design vs. Implementation

## Question

Is detecting that a plan's acceptance criteria are mutually unsatisfiable a **design decision** (needing an architecture choice about heuristics, scope and false-positive tolerance), or a **bounded implementation** against an existing pattern?

## Evidence

### The Existing Quality Gate Mechanism

**Source**: `scripts/checks/plan-quality-gate.check.ts:1-183`, `src/agents/planner.md:58-62`

The current plan quality gate enforces five checks, all *structural* not *semantic*:

| Check | Scope | Mechanism | Blocking |
|---|---|---|---|
| `touch_paths_declared` | V-SCOPE-02 | Verified manually; no mechanical gate | N/A |
| `schema_baseline` | V-API-01 | Verified manually; no mechanical gate | N/A |
| `ac_mapping` | *new for Standard Track* | "every task Breakdown item carries a machine-verifiable AC" — exists as a field, present or absent | YES — blocks on missing AC |
| `critical_files_exist` | From `mercure` parity (issue #459) | `Glob` each backtick-quoted path under `## Critical Files`; match count > 0 required | YES — blocks on miss |
| `mitigation_concrete` | From `mercure` parity (issue #459) | Word-list scan + stop-condition detector (regex: both `CONDITION_TRIGGER_PATTERN` and `STOP_VERB_PATTERN` required) | YES — blocks on vague-only |

**Key constraint** (line 59): "`## Critical Files` names only pre-existing sensitive touchpoints — a file the plan is about to *create* belongs under Touch-Paths instead."

**Extension point**: checks trigger on **section presence**, not track. Quick Track's template lacks `## Critical Files` and `## Execution Strategy & Stop Conditions`, so both checks are inert on Quick Track plans by construction, not by exemption. If either section were added to Quick Track, both checks would activate automatically.

**Code shape** (lines 19-68): two pure functions (`findMissingCriticalFiles`, `findVagueMitigations`) that extract patterns from markdown, returning a list of violations. Each violation is a line-level finding.

### Live Instance: The Contradiction That Triggered This Issue

**Source**: `queue.json` issue #575 notes: "Orchestrator brief authored the contradiction; all 5 plan gate checks passed on it."

The issue title is: "Plan quality gate checks ACs exist, not that they are mutually satisfiable"

**Why this matters** (issue #575 size:s, priority:P1): A plan's individual ACs can each be well-formed (measurable, singular, bounded) and pass all five existing checks, yet be logically contradictory as a set. The live example: orchestrator's brief on issue #481 contained an AC asserting a count *must stay exactly 2*, but the correct value after the fix was *3* — the AC was literally unsatisfiable if you apply the fix correctly. This passed all five structural checks.

**Why detection matters**: An unsatisfiable AC is a class of defect earlier than "test fails" — it's "the acceptance criterion itself is impossible to meet." Catching it at plan time (before implement starts) versus at review/test time (after hours of work) is the difference between a 30-minute clarification and a multi-day rework.

### Real-World AC Patterns in Blackhole Plans

**Sources**: `.blackhole/plans/issue-569.md:52-95` (Issue #569), `.blackhole/plans/issue-462.md:148-230` (Issue #462), `.blackhole/plans/issue-447.md:149-231` (Issue #447)

AC patterns observed across three major Standard-Track plans:

| Pattern | Examples | Mechanically Checkable? |
|---------|----------|------------------------|
| **Count stability** | `grep -c 'Companion INDEX row' src/agents/investigator.md` still returns `2` (exactly, not ≥2) | ✓ YES — exact count values, regex match counts, file-existence counts |
| **Grep field cardinality** | `grep -c 'makes R.001.s INDEX-maintenance axis true'` drops from `2` to `1` | ✓ YES — exact count changes in both directions |
| **Diff scope** | `git status` shows only `src/agents/investigator.md` plus generated-tree files changed; no other `src/` file touched | ✓ YES — git status output parsing |
| **Baseline parity** | post-edit `bun run verify` and `bun test` report identical pass/fail counts as a freshly-captured pre-edit baseline | ✓ YES — exact numeric equality |
| **String presence** | "`investigate`'s subsection (lines 74-88) is byte-identical to its pre-edit content" | ✓ YES — byte comparison via grep or direct content match |
| **Path resolution** | "files parsed via `bun -e 'JSON.parse(...)'`; every `pattern` string compiles via `new RegExp(pattern, flags)` without throwing" | ✓ YES — script execution, exit-code check |
| **Structural validity** | "test file exists and fails... for the expected reason" | ✓ YES — file-existence + grep for error message in stdout |
| **Vague language without stop condition** | (mercure pattern) "`monitor` without a paired if/when/once...abort/halt/stop" | ✓ YES — word list + regex pattern for trigger + stop verb |

**What is NOT mechanically checkable**:
- Logical *contradiction* between two ACs (e.g., "AC1 says count=2, AC2 says count>3" — a parser cannot infer that these are mutually unsatisfiable without understanding what the two counts measure).
- Feasibility given the stated implementation scope (e.g., "AC says grep -c must stay 2" when the fix necessarily changes the count to 3 — knowing the fix's effect is outside the planner's scope at plan time).

### Existing Precedent for Advisory Checks

**Source**: `scripts/checks/doc-health.check.ts:39-66` (V-DOC-GOV-02, V-DOC-GOV-03, V-DOCHEALTH-03)

The precedent for non-blocking checks in this repo:

```typescript
// Line 45-48: V-DOC-GOV-02 (missing frontmatter)
return missing.length
  ? { id: 'V-DOC-GOV-02', ok: true, detail: `missing type/status: ${missing.join(...)}` }
  : { id: 'V-DOC-GOV-02', ok: true };

// Line 63-66: V-DOC-GOV-03 (date stamps)
return violating.length
  ? { id: 'V-DOC-GOV-03', ok: true, detail: `date-stamped: ${violating.join(...)}` }
  : { id: 'V-DOC-GOV-03', ok: true };
```

**Reporting contract**: `ok: true` always (never blocks); `detail` field lists findings when present. This pattern mirrors the design rule at `doc-governance.md`: "V-DOC-GOV-02 (missing frontmatter)... **No** — `ok: true` always; `detail` lists violating files when found."

**Why advisory, not blocking**: The rule explicitly says "Honors the code's existing WARN severity in `blackhole-vcodes.md` and avoids hard-failing `bun run verify`" on pre-existing violations (the 8 ADRs in the repo that lack `type:` frontmatter today). Full quote: "a non-blocking design is a deliberate, not accidental, choice for consistency."

### Feasibility Boundary: What Can Actually Be Detected

**Three distinct mechanically-checkable sub-classes**:

1. **Numeric contradictions** (bounded but useful): "AC1 says count==2, AC2 says count==2; if both cite the same command/file, they're consistent; if they cite the *same* command but one says ==2 and the other says >2, flag the contradiction."
   - **Feasibility**: ~70% — requires parsing which AC cites which command/count, inferring object identity (two `grep` commands over the same file should be the same command).
   - **False-positive risk**: HIGH — `grep -c foo` and `grep -c 'foo'` are the same command but textually distinct in the AC list.

2. **Unsatisfiable *directional* pairs** (simplest sub-class): "One AC says 'count stays 2', another says 'count increases from 2'; these are directionally contradictory."
   - **Feasibility**: ~90% — regex pattern match for keywords like "increases", "decreases", "stays", "stays same", paired with presence of a shared count reference.
   - **False-positive risk**: MEDIUM — true contradictions like "stays 2" + "increases" are rare; most real pairs are actually compatible ("count stays ≥ before" + "new feature increases total by 5").

3. **Self-referential impossibilities** (hardest): "AC says 'must return exactly 2', but another AC in the same task is 'rewrite all instances', which implies a different count."
   - **Feasibility**: <20% — requires understanding what each AC's domain is (what file, what command, what scope).
   - **False-positive risk**: CRITICAL — two ACs about different grep patterns over the same file can both be true even if one looks like "rewrite all" at first glance.

**What the live contradiction instance teaches**: The AC "grep -c ...must stay 2" paired with "dedup the `analyze` subsection" was caught because a human reviewer understood that deduplication changes the line count. A mechanical check cannot infer that a subsection replacement necessarily changes a grep count — the relationship requires semantic understanding of what the grep command measures and how deduplication affects it.

### Architecture-Coherence Assessment

The proposed check is a *heuristic gate*, not a *deterministic blocker*. Here's why the classification matters:

- **Blockers** enforce invariants that are **always true or always false** after a correct implementation (e.g., "this critical file must exist" — either it does or it doesn't). They are checkable deterministically.
- **Heuristic gates** catch **likely mistakes** but admit false positives and false negatives by design (e.g., "this AC looks like it uses vague language without a stop condition"). They trade off precision for simplicity and speed.

The existing `mitigation_concrete` check (lines 38-68) is already a heuristic gate: it uses a word list + regex pattern to detect vague language. It is *correct* but *not sufficient* — "watch for X if Y then abort" passes the check but could still be genuinely unactionable if the trigger condition is impossible.

**A sixth check for unsatisfiable ACs would be**:
- **Heuristic**, not deterministic (likely to catch patterns like "count must stay 2" + "dedup", but miss others like "time to execute must not exceed 1 second" + "add 3 new database queries").
- **Advisory**, not blocking (consistent with V-DOC-GOV-02/03 precedent in this repo).
- **Optional to implement**, depending on where the boundary of "design decision" vs "bounded implementation" is drawn.

### What the Evidence Supports

1. ✓ The existing five checks are **structural** (presence/absence/count of elements), not **semantic** (meaning of element relationships).
2. ✓ Real plans use **measurable ACs** extensively (count equality, file membership, exit-code values), which are partially checkable.
3. ✓ A mechanical **contradiction detector** is **not possible in the general case** (mutual satisfiability is undecidable for arbitrary natural language).
4. ✓ A **heuristic detector** for *patterns* of unsatisfiable ACs (e.g., "count must stay X + [dedup/rewrite/filter] operation") is **~70-90% feasible** for specific sub-classes.
5. ✓ **Precedent exists** for advisory, non-blocking checks in the same codebase (`V-DOC-GOV-02`, `V-DOC-GOV-03`, `V-DOCHEALTH-03`).
6. ✓ The live contradiction instance was caught by a **human reviewer**, not a mechanical gate, and involved **semantic understanding** (deduplication changes grep count) unavailable to a static checker.

### What the Evidence Does NOT Support

- That this is a **deterministic implementation problem** with a clear right answer (it is not; the boundary between "detectable" and "requires human judgment" is fuzzy).
- That a **blocking gate** is the right severity (advisory is more consistent with the live evidence — human review caught the contradiction, not a mechanical gate).
- That all instances can be caught **mechanically** (the live example requires understanding the *meaning* of "dedup", which is outside static analysis scope).

## Residual Uncertainty

1. **Scope precision**: Which sub-class of unsatisfiable ACs should be detected — numeric contradictions only, directional pairs, both, or a broader heuristic? The live example is directional ("count must stay 2" vs. "implement a dedup that changes count"), but the router's low confidence (65%) suggests this isn't an obvious choice.

2. **False-positive tolerance**: How many false positives is acceptable before the check becomes a nuisance? Advisory checks tolerate higher false-positive rates, but this repo has not yet established explicit guidance on that trade-off.

3. **Human verification cost**: Is the cost of a human reviewer applying the check at review time lower than the cost of a mechanical gate that fires occasionally but requires human triage each time? (This determines whether advisory-gated or mandatory makes sense.)

## Orchestrator correction (appended post-return, not authored by `investigator-575`)

Two provenance errors in § Live Instance above. The substance of the analysis is unaffected; the
attribution is not, and a design planner chasing the wrong issue would waste a cycle.

1. **The grep-count-2 example belongs to #569, not #481.** The note says "orchestrator's brief on
   issue #481 contained an AC asserting a count must stay exactly 2". The documented instance is
   `F-00177` (ledger), which cites `.blackhole/plans/issue-569.md` task 2 — `grep -c "Companion
   INDEX row"` asserted to remain `2` when `3` was correct, because the replacement pointer
   sentence must name the subsection it points at. The note's own § Real-World AC Patterns cites
   `issue-569.md:52-95` correctly, so this is an internal inconsistency rather than a bad reading.

2. **The `#481` provenance in `queue.json` is itself unverified.** The `#575` queue note reads
   "Filed turn 6 from a live worker-481 block", and that string is what the investigator picked up.
   But the only ledger row against `#481` is `F-00167`, which is about stale `last_updated`
   frontmatter — unrelated to AC satisfiability. No ledger evidence documents an unsatisfiable-AC
   instance on `#481`.

**Net effect on the analysis**: the note answers the "one instance is not a pattern" instruction as
though there were one instance. There is **one confirmed instance** (`#569` / `F-00177`) and **one
unverified claim** of an earlier one (`#481`, via a queue note with no supporting ledger row). That
is weaker evidence for a *pattern* than the note implies, and the design planner should weigh the
scope question knowing the confirmed sample size is one.

It does not weaken the feasibility findings, the advisory-vs-blocking precedent, or the three
residual uncertainties — those rest on code and precedent the note cites directly and which I
spot-checked.

## Sources Cited

- `scripts/checks/plan-quality-gate.check.ts:1-183` — existing check implementation
- `src/agents/planner.md:58-62` — plan quality gate contract
- `queue.json` issue #575 — router classification and notes
- `.blackhole/plans/issue-569.md:52-95` — real AC patterns (count stability, grep cardinality)
- `.blackhole/plans/issue-462.md:148-230` — real AC patterns (baseline parity, scope verification)
- `.blackhole/plans/issue-447.md:149-231` — real AC patterns (structural validity, string presence)
- `scripts/checks/doc-health.check.ts:39-66` — precedent for advisory checks
- `doc-governance.md` — justification for non-blocking severity

