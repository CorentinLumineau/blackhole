---
kind: best-practices
wave: 1
territory:
  bands_scanned: ["scripts", "scripts/checks", "src/agents (spot-check)", "src/references (spot-check)"]
  exhausted: false
---

## Findings

### F1 — SRP + KISS: `build.ts` main() is a 253-line, high-complexity build orchestrator — CONFIRMED

- **file:line**: `scripts/build.ts:459-712`
- **evidence_snippet**: `const main = () => {` ... 9 numbered build-target sections (skills.sh, Cursor, Claude native, Claude marketplace, Gemini workspace, Gemini distribution, Codex) ... `};`
- **mechanical trigger**: SRP (>300 total file lines context; single function >250 lines mixing 6+ unrelated build-target concerns) and KISS (cyclomatic complexity far exceeds 10 — mechanical count over the function body: 19 `if`, 9 `for`, 3 `? :`, 3 `||`, 1 `&&` ≈ 35 decision points).
- **rationale**: `main()` sequentially cleans directories, then compiles the skills.sh target, the Cursor target, the Claude-native target, the Claude marketplace bundle, the (conditional) Gemini workspace + distribution targets, then generates 4 separate plugin manifests, then the (conditional) Codex target — each already delineated by a `// N. Compile Target X` comment, which makes extraction into named functions (`compileSkillsTarget()`, `compileCursorTarget()`, `compileClaudeNativeTarget()`, `compileClaudeMarketplaceTarget()`, `compileGeminiTargets()`, `compileCodexTarget()`) a low-risk mechanical extract-function refactor. `scripts/build.test.ts` (769 lines) already exercises the compiled output, giving a regression safety net for the split.
- **gain**: 7 — this is the single largest, most complex function in the corpus; splitting it materially improves readability/maintainability of the release-critical build pipeline.
- **effort**: 5 — mechanical extraction along already-marked boundaries, with existing snapshot-style tests to catch regressions.
- **severity**: LOW (best-practices kind has no BLOCK/WARN split at hunt time — Priority carries the signal)
- **Priority**: 7 × (11 − 5) = 7 × 6 = **42** (moderate — matches the SRP calibration worked example)
- **verification**: CONFIRMED (re-read `scripts/build.ts:459-712` in full; line numbers and structure match exactly)

### F2 — KISS: `campaign-status.ts` formatDashboard() exceeds the complexity trigger, low actionable value — CONFIRMED

- **file:line**: `scripts/campaign-status.ts:209-348`
- **evidence_snippet**: `export function formatDashboard(opts: {...}): string { ... if (forge.ok) {...} ... if (inFlight.length > 0) {...} ... if (blocked.length > 0) {...} ...`
- **mechanical trigger**: KISS — cyclomatic complexity mechanically exceeds 10 (13 `if` + 1 `||` ≈ 14 decision points over the function body, before counting inline pluralization ternaries).
- **rationale**: Each `if` guards an independently-addable dashboard section (In-flight, Blocked, Ready, Routing, Waves, Completed, Filed, Ledger-open, Active-workers) rather than nested branching logic — the function is flat and sequential, already visually delineated by blank lines/comments. This is a template-rendering pattern, not tangled control flow; splitting into one helper per section (`renderInFlightSection()`, `renderBlockedSection()`, …) is mechanical but the current form is already easy to read top-to-bottom. Reported because it mechanically clears the >10 threshold, but the calibration table's own "borderline" language applies here — value is marginal.
- **gain**: 4 — readability gain is real but small; the function is a leaf with a single call site and no reuse pressure.
- **effort**: 3 — one helper function per existing `if` block, mechanical, low regression risk.
- **severity**: LOW
- **Priority**: 4 × (11 − 3) = 4 × 8 = **32** (borderline)
- **verification**: CONFIRMED (re-read `scripts/campaign-status.ts:209-348` in full; line numbers and structure match exactly)

### Non-findings worth recording (ruled out during this wave)

- **`scripts/checks/core.check.ts`** (790 lines, 15 independent check functions) mechanically trips the SRP ">300 lines" trigger, but its file-header comment explicitly documents it as ADR-007 T5/R2''s designated "catch-all domain" — every check whose paired test predates the checks/ decomposition lands here by deliberate, already-accepted architectural decision. Filing this as a fresh SRP finding would contradict a documented decision rather than surface an oversight, so it is not reported as a finding this wave.
- **DIP**: grepped every `new [A-Z]…(` call site across `scripts/`; all are `Set`/`Map`/`Date`/`RegExp`/`Error` — no direct concrete-service instantiation blocking test doubles. The codebase is function-based, not class-based, so DIP is largely not applicable.
- **ISP**: no interfaces/abstract classes with >7 methods exist in the scanned territory (function/type-based code, not OOP).
- **OCP**: only two `switch` statements exist (`release.ts:198` CLI-subcommand dispatch, `validate-worker-json.ts:368` fixed 5-role worker-JSON validator dispatch). Both switch over small, genuinely closed enums (CLI commands, the campaign's fixed agent roster) — adding a new case is a deliberate, rare roster change, not the kind of frequent-edit churn the OCP heuristic targets. Not reported.
- **YAGNI**: grepped for dead-flag/unused-parameter/unreachable-branch markers; the only "deprecated" hits (`build.ts` `DEPRECATED_BUILD_FLAGS`) are a documented, intentional one-release migration aliasing (ADR-007 T2), not dead code.
- **DRY**: no >5-line block duplicated 3+ times found; the closest repeats (`JSON.parse(fs.readFileSync(...))` one-liners, a 2-line ensure-dir-exists snippet in `build.ts` used twice) are below the 5-line/3-occurrence threshold.

## Calibration notes

Per-principle satisfaction estimate over the scanned territory (`scripts/`, `scripts/checks/`; `src/agents/` and `src/references/` spot-checked only, per the directive that markdown rarely trips mechanical SRP/complexity triggers):

| Principle | Estimate | Basis |
|-----------|----------|-------|
| SRP | ~85% | Most files/functions are small and single-purpose; `build.ts` main() is the outlier (F1). `core.check.ts`'s size is a documented, deliberate exception (ADR-007), not counted against the score. |
| OCP | ~95% | Only 2 switch statements in the whole corpus, both over small closed enums — no type-tag chains requiring frequent edits. |
| ISP | ~100% | No OOP interfaces/abstract classes in scope; function/type-based design sidesteps this concern entirely. |
| DIP | ~100% | No direct concrete-class instantiation found; functional style with no service-object graph to invert. |
| DRY | ~95% | No qualifying (>5-line, 3+-occurrence) duplication found; minor sub-threshold repeats exist but don't meet the calibration bar. |
| KISS | ~90% | 2 of ~40+ scanned functions exceed cyclomatic complexity 10 (F1, F2); the rest are flat and low-branching. |
| YAGNI | ~95% | No dead or speculative code found; documented deprecation aliases are intentional migration scaffolding, not dead code. |
