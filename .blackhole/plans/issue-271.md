---
issue: 271
title: "[Upstream] Add V-UX-01 information-hierarchy review check to reviewer.md"
track: standard
task_type: docs-adoption
execution_mode: docs-only
base_commit: 7aa905809567eb3f203b37653b055a1a49a0ac4f
plan_status: ready
approval: "clarify waived — narrow technical (clear AC, single reviewable PR, no product choice)"
---

# Plan — #271 Adopt mercure V-UX-01 information-hierarchy review check

## Objective

Adopt mercure's stack-agnostic **information-hierarchy / progressive-disclosure**
doctrine into blackhole's reviewer as a new **WARN** review V-code `V-UX-01`, firing
only on diffs the reviewer already detects as **frontend-touching**. ADAPT — not a
wholesale copy. Reject mercure's `x-improve-hunt` UX browser-enrichment swarm
(Playwright/axe-core/Lighthouse) — MCP/tool-specific, out of scope for a backlog
orchestrator that does not run a UI.

## Approach (chosen)

**Inline a compact new audit section in `reviewer.md` + one V-code row.** Do NOT create a
new `src/references/` doctrine file: reviewer.md is the single consumer (blackhole has no
`x-design`/`x-analyze`/`x-improve-hunt` equivalents that would reuse it), so a separate
reference file would be a single-consumer abstraction (`V-YAGNI-03`). This mirrors exactly
how the `V-ADA-03` companion-file sibling was adopted — inline in reviewer.md, WARN,
ledger-driven, no new route flag, no new skill/mode, no synchronous human gate.

### Hard-choice record
- **Context**: adopt a review-time UX doctrine check.
- **Easy path**: copy mercure's separate `information-hierarchy-doctrine.md` reference file verbatim.
- **Hard path**: inline a compact, blackhole-worded section reusing existing frontend detection.
- **Choice**: hard path (inline, single-consumer, reuse detection).
- **Rationale**: avoids a single-consumer reference file (`V-YAGNI-03`) and avoids
  reimplementing frontend detection (`V-INT-02`); matches the adopted `V-ADA-03` precedent.
- **Confidence**: High.

## Changes (numbered AC from issue)

1. **`src/references/blackhole-vcodes.md`** — add one row to the V-code table:
   `| V-UX-01 | Information overload on a UI-touching diff — flat field dumps, >~7-column
   dumps with no grouping/drill-down, everything-expanded-by-default, buried primary info,
   or deprecated data at equal prominence, instead of tiered at-a-glance/summary/detail/raw
   disclosure | WARN |`. Place it in the doc-quality neighborhood (near `V-ADA-*`).

2. **`src/agents/reviewer.md`** — add a new numbered audit section (append after the
   current last audit section, e.g. **§13. Information-Hierarchy Audit (`V-UX-01`)**)
   containing, in blackhole's own compact wording:
   - **Detection (reuse, do not reimplement — `V-INT-02`)**: fire only when the diff is
     frontend-touching per the **same keyword set already defined in §10's `V-ADA-03`
     bullet** (`.tsx`/`.vue`/`.svelte`/`.jsx`, `src/components/`, `app/components/`,
     `apps/web/`, `pages/`, `views/`, `public/`, framework/Tailwind/PostCSS/Vite/Next/Nuxt
     config, root `index.html`). Cross-reference §10; do NOT restate the keyword list.
   - **4-tier model** (compact table): at-a-glance / summary / detail / raw.
   - **5 anti-patterns** (compact table): flat field dump; no summarization above ~7
     facts/columns; everything expanded by default; buried primary info; deprecated data at
     equal prominence. All severity **WARN**, V-code `V-UX-01`, cite `file:line`.
   - **UNTRUSTED note** consistent with the rest of reviewer.md.

## Touch-Paths (V-SCOPE-02 — scope boundary)

Allowed to modify:
- `src/references/blackhole-vcodes.md`
- `src/agents/reviewer.md`
- Regenerated build outputs from `bun run build` (do NOT hand-edit — regenerate only)

Explicitly NOT allowed:
- New `src/references/*.md` doctrine file (rejected — single consumer)
- `scripts/detect-frontend.sh` / any detection reimplementation (`V-INT-02`)
- `scripts/verify.ts`, `scripts/build.ts` unless `bun run verify` proves a required drift
  check must learn about `V-UX-01` (if so, that is in-scope and must be documented in the PR)

## API / Schema baseline (V-API-01)

No public API, schema, or config-key changes. This adds a WARN review V-code + doctrine
prose only. No new route flag, no config key, no worker-schema change.

## V-code plan scan

- `V-INT-02` (BLOCK): mitigated — detection reuses §10's V-ADA-03 keyword set, not reimplemented.
- `V-YAGNI-03` (WARN): mitigated — inline (single consumer), no new abstraction/reference file.
- `V-DOC-02/04` (BLOCK): the change IS the doc; no separate public-API doc to sync.
- `V-EXT`: new numbered reviewer section — declare in PR body as intentional adoption.

## Documentation impact

The touched files ARE the behavioral spec. No separate consumer/companion doc update
required. `documentation/audits/mercure-sync.md` already records the adoption decision (PR #272).

## Verification (execution_mode: docs-only — failing-test-first suppressed)

In the worktree, all must be green:
```
bun install
bun run build      # regenerate build-output trees from src/
bun run verify     # structural/drift conformance (must stay green after new V-code)
bun test           # existing suite unchanged
git diff --stat    # confirm only src/ + regenerated outputs changed
```
Add a unit test ONLY if an existing test pattern asserts V-code-table / reviewer-section
presence (grep first). Otherwise rely on `bun run verify` — do not add a trivial
existence-only test (`V-KISS-03`/`V-TEST-05`).

## PR

Branch `blackhole/issue-271` off `origin/main`. PR body MUST contain `Closes #271`
(`V-GIT-01`) and an Extension-Tax note for the new reviewer section.
