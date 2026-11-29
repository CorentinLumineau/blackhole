---
type: plan
summary: "Launch gate prints the executive summary as chat text; the card preview shows only the one row"
status: current
review_trigger: "on issue-close #1672"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: launch gate prints the summary as chat text, card preview is one compact row

## Objective
The launch-gate summary table is printed as chat text right before the cards (full width), and each question's first option carries only a compact per-row `preview` (a few `key: value` lines), never the whole table.

## Touch-Paths
- `src/references/launch-gate.md` (§ Questions, ~lines 138-145)
- `scripts/lib/campaign-status/launch-summary.ts` (`gateCards` and its doc comment, ~lines 367-388)
- `scripts/lib/campaign-status/launch-summary.test.ts` (the two preview tests, ~lines 338-354)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; no hand edits)

## Documentation Impact
`launch-gate.md` § Questions is the only doc stating the preview rule (grep of `src` found no other). Generated skill copies follow from the build.

## Codebase Conventions
- `renderLaunchSummary` stays the single table renderer; `gateCards` must not reformat the table (V-DRY-01).
- `launch-gate.md` already says "print its output; never hand-format the table" (line 71): reuse that, add the "before the card" ordering to § Questions.
- Question text must stand alone (`question: "<label>: <consequence>"` already does); keep it unchanged.
- Preview shape: `row: <label>` / `now: <value>` lines (LaunchRow has `label`, `value`, `consequence`); no table pipes, no warnings or target.

## Task Steps
1. Test first (`launch-summary.test.ts`): replace "previews the full summary" with a test that for each question the first option's `preview` equals the compact row preview, contains `now: <row.value>`, does not contain `| Section |` nor any other row's label, other options have no preview. Replace "preview carries the warnings and target" with: warnings/target do not appear in any preview.
   - **AC**: `bunx vitest run --configLoader bundle scripts/lib/campaign-status/launch-summary.test.ts` fails before step 2, passes after.
2. `launch-summary.ts`: in `gateCards` drop `renderLaunchSummary(...)` as preview; add small `rowPreview(r)` returning `row: ${r.label}\nnow: ${r.value}`; attach to option 0. Update the doc comment (summary is printed as chat text by the caller, the preview shows only that row). `warnings`/`target` params stay in the signature only if still used by callers; otherwise drop them and update the one call site in `scripts/campaign-status.ts` (`printLaunchSummary`).
   - **AC**: `grep -n "renderLaunchSummary" scripts/lib/campaign-status/launch-summary.ts` shows no use inside `gateCards`; typecheck (`bun run typecheck` or `bunx tsc --noEmit`) passes.
3. `launch-gate.md` § Questions: replace "each question's first option a `preview` holding the summary exactly as the CLI prints it ... Never strip the `preview`." with: print the summary (the CLI output, unedited) as chat text in the body of the answer immediately before the cards; each question stands alone (names the row and its current value); the first option's `preview` is the compact row preview the CLI returns, never the whole table; do not strip it or widen it.
   - **AC**: `grep -n "exactly as the CLI prints it" src/references/launch-gate.md` returns nothing; the section contains "chat text" and "before the cards".
4. `bun run build` to regenerate dist trees.
   - **AC**: `git status --short` shows only the Touch-Paths plus generated trees; a second `bun run build` produces no further diff.

## Scope notes
Sweep scope: `src/references/launch-gate.md` only; exemption: none. CI runs the full suite; locally run only the one scoped test above.
