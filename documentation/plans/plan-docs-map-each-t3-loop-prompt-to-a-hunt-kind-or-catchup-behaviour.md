---
type: plan
summary: "Map each of the 10 T3 loop prompts to a plugin hunt kind, phase or script (or no equivalent) in the dev-process-skills reference doc (issue #2306)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2306"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2306

## Objective
Append a section to `documentation/reference/dev-process-skills.md` mapping each of the 10 T3 loop prompts (accessibility, agent-lessons, ci-speed, doc-drift, latency, red-ci, release-prod, security, stuck-prs, workstation) to the plugin hunt kind (`src/references/hunt/*.md`), phase or script that covers it, or "no equivalent". Docs only; the loop sources are read-only.

## Touch-Paths
- `documentation/reference/dev-process-skills.md`

(`src/references/hunt/` is read-only evidence, not modified. If the doc's `related:` or `last_updated` frontmatter changes, that stays inside the same file.)

## Documentation Impact
None beyond the touched file: a reference doc section appended; `documentation/INDEX.md` row is generated from the file's `summary` frontmatter (update `summary` only if it no longer describes the doc, e.g. mention the loop mapping).

## Task Steps
1. Read the 10 files in the loops-work `tools/loops/prompts/` directory, `PROTOCOL.md` and `loops.json` (read-only; path is given in the issue). Do not copy personal paths, usernames or repo owner names into the doc: refer to them as "the loops tool's `prompts/<id>.md`".
2. For each prompt, read the candidate plugin sources and confirm coverage before claiming it: `src/references/hunt/{ci,docs,deps,perf,retrospective,ux-coherence,best-practices}.md`, `src/references/phase-catchup.md`, and scripts such as `scripts/ci-verdict.ts`, `scripts/ci-capacity-read.ts`, `scripts/doc-health-signal.ts`, `scripts/plugin-update-signal.ts`, `scripts/release-cadence.ts`. Expected starting hypotheses (verify each, correct if wrong): red-ci -> `ci` hunt kind; ci-speed -> `ci` kind (capacity read); doc-drift -> `docs` kind; agent-lessons -> `retrospective` kind; stuck-prs -> catchup/merge-risk behaviour; latency -> `perf` kind for code-level only; security -> `deps` kind for advisories only; accessibility, release-prod, workstation -> likely "no equivalent".
3. Append `## T3 loop prompt mapping` with a table: `loop prompt | plugin coverage (hunt kind / phase / script, or "no equivalent") | gap or owner decision`. Every "no equivalent" row (and any partial row's uncovered part) names the owner decision it needs (e.g. "add a deployed-URL Lighthouse hunt kind, or keep the loop outside the plugin").
4. Add a short note: the Pareto knee mismatch, `loops.json` uses priority >= 50 while the plugin's `V-PARETO-03` uses >= 30; name the owner decision (align the loops to 30, or document 50 as a stricter loop-only knee).
5. Run the checks below and fix findings.

## Task Breakdown
- [ ] Draft the mapping table with one row per prompt (10 rows). — **AC**: `grep -c` of the 10 prompt ids in the new section is >= 10 and each id appears in a table row.
- [ ] Every "no equivalent" row carries an owner decision. — **AC**: no "no equivalent" row has an empty decision cell (manual check quoted in completion evidence).
- [ ] Add the Pareto knee note (50 vs 30). — **AC**: section contains both numbers and `V-PARETO-03`.
- [ ] Privacy and link checks. — **AC**: `grep -iE 'corentin|lumineau|morphism' documentation/reference/dev-process-skills.md` returns nothing; `bun run verify` passes including link checks; every cited `src/references/hunt/*.md` path exists. Scope of the grep sweep is that one file; no exemptions.

## Execution Strategy & Stop Conditions
- If a candidate hunt kind does not actually cover the loop's audit when read, then mark it "no equivalent" or "partial" rather than claiming coverage.
- If `bun run verify` fails on a file outside the Touch-Paths, then stop, file an issue for it and do not edit that file in this PR.

## Sprint Contract
One PR closing #2306 (`Closes #2306`), single file changed, docs only.
