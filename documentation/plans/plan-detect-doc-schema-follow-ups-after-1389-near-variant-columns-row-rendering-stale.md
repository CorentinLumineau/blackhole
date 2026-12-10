---
type: plan
summary: "Close the six detect-doc-schema follow-ups from #1389: record near-variant and row-rendering decisions, update stale outcome-contract consumers, add vocabulary cross-reference, fix V-ADA-02 wording, harden tests"
status: archived
outcome: implemented
review_trigger: "on issue-close #1671"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan - Issue #1671

## Objective

Close the six follow-ups left by #1389 (PR #1634) on `detect-doc-schema.sh`'s `schema=foreign` outcome:
two decisions (near-variant columns, row rendering) recorded in the SSOT, two stale consumers updated,
one vocabulary cross-reference, two wording fixes, and test hardening. No detector behaviour change.
Pareto: gain 3, effort 3, priority 24 (issue-stamped; route is a refactor already `ready`, proceed).

## Decisions (owner comment: none; issue text says "decide", so this plan decides)

- **D1 near-variants stay `ambiguous`** (item 1). A subset threshold (4 of 5 columns) would map an
  unrelated table to `foreign`, which suppresses the V-INT-01 WARN and appends rows in a shape the
  detector cannot describe. `ambiguous` keeps the misfire visible (ADR-012 R6). Strongest case for
  the alternative: consumers that rename one column are common; but the cost is one visible WARN,
  and no consumer has reported one. Revisit only on a real report (YAGNI).
- **D2 planner reads the header cells; no `--columns` flag** (item 2). The planner already reads the
  target file in Step 3; a second output channel adds a stdout contract the test locks to one line.

## Touch-Paths

- `src/references/planner-tracks/04-design-track.md` (§4.8, ~line 103, net <= 4 lines)
- `src/agents/planner.md` (Step 7 item 1, ~line 115, net <= 4 lines)
- `src/references/doc-governance.md` (~lines 238, 283-295: cross-reference, D1, D2)
- `src/SKILL.md` (line 166, V-ADA-02 / F-DOCS-01 wording)
- `src/references/audit-modules/10-companion-file-audit.md` (line 8)
- `scripts/detect-doc-schema.test.ts` (~line 275 regex, new kebab case)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- Owner-gated paths: none (no `contributor-contract.json` in this repo).

## Documentation Impact

The touched files are the documentation; `documentation/` mirrors only via build. None beyond Touch-Paths.

## Task Steps

1. **Test first** (`scripts/detect-doc-schema.test.ts`): widen the stdout-contract regex to
   `schema=(mercure|blackhole|foreign|ambiguous)` and add a foreign fixture to that test's loop; add a
   `test.each` row `['kebab Review-Trigger', '| Path | Summary | Type | Status | Review-Trigger |...', 'blackhole']`
   (the detector normalizes `-` to `_`, sh line ~66). **AC**: `bun test scripts/detect-doc-schema.test.ts`
   passes, and the regex line contains `foreign` (`grep -c 'mercure|blackhole|foreign|ambiguous' scripts/detect-doc-schema.test.ts` = 1).
2. **Design track §4.8** (`04-design-track.md` ~103-105): replace "three-outcome contract" with
   "outcome contract" and add one clause: on `schema=foreign` preserve the consumer's columns (read the
   header cells), no V-INT-01. **AC**: `grep -c 'three-outcome' src/references/planner-tracks/04-design-track.md` = 0 and `foreign` appears in §4.8; `git diff --numstat` net added lines <= 4.
3. **Planner Step 7** (`planner.md` ~115): same clause for the plan-body frontmatter/index handling.
   **AC**: `grep -c 'foreign' src/agents/planner.md` >= 1 within Step 7; net added lines <= 4.
4. **doc-governance.md**: (a) at "Foreign root index (issue #1388)" (~238) add a one-sentence
   cross-reference: this carry-step case emits V-INT-01 and is distinct from detector `schema=foreign`
   (no V-INT-01); name both mechanisms differently ("regenerated-root foreign header" vs
   "`schema=foreign`"). (b) In the outcome contract record D1 and D2 in two short sentences.
   **AC**: `grep -n 'schema=foreign' src/references/doc-governance.md` shows the cross-reference within
   10 lines of "Foreign root index"; D1/D2 text present.
5. **V-ADA-02 / F-DOCS-01 wording** (`SKILL.md:166`, `10-companion-file-audit.md:8`): "mercure or blackhole"
   becomes "mercure, blackhole or foreign (a header carrying every column of one known schema)".
   **AC**: `grep -c 'foreign' ` on each of the two lines >= 1; sweep scope `src/` for the phrase
   "(mercure or blackhole)" near V-ADA-02/F-DOCS-01 returns 0, no exemptions.
6. **Build and verify**: memory floor first (free+inactive+speculative pages x 16384 >= 2.5 GB, else
   wait 60 s up to 30 min). `bun run build` twice (second leaves no diff), then `bun run verify`.
   **AC**: second build `git status --porcelain` unchanged; verify exits 0 (content-gate budgets pass).

## Codebase Conventions

- `scripts/detect-doc-schema.sh` is the SSOT for column lists and normalization; prose cites it, never
  restates lists (doc-governance.md ~line 239).
- Edit `src/` only; dist trees are generated (`scripts/lib/build/targets.ts`), never hand-edited.
- Content-gate budgets: <= 4 net lines for the two agent/track edits (V-CONTENTGATE-01).
- Test style: bun test, `test.each` with `makeFixtureDir`/`writeFixture`/`run` helpers in the same file.
- Source comments: no issue numbers (V-DOC-06); the test name may carry them.
- Local verification only: the one scoped test file, build x2, verify; never the full suite.

## Touch-Paths Completeness Advisory

Changing `src/**` prose triggers dist regeneration (covered by the targets phrase above).
