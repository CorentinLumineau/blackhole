---
type: plan
summary: "[Kaizen] file patterns: decide whether .env.example, .env.sample and .env.template stay blocked"
status: archived
outcome: implemented
review_trigger: "on issue-close #2747"
created: 2026-12-22
last_updated: 2026-12-22
issue: "#2747"
track: quick
supersedes_adr: null
adopted_pr: 2812
---

# Plan - Issue #2747

## Objective
This plan is retroactive: it was written on 2026-12-23, after PR #2812 was implemented, and it describes the diff of that pull request rather than a plan that preceded it.

The `env-suffixed` sensitive-file pattern matched every name after `.env.`, so `.env.example`, `.env.sample` and `.env.template`, which document configuration keys, could not be staged. The pull request excludes exactly those three names from the pattern and pins the near misses as still blocked.

The issue asked for an owner decision and recommended this option. A maintainer comment on the issue dated 2026-12-22 states that the question is outside the owner gate and returns it to the agents; the pull request took the recommended option.

## Touch-Paths
- `templates/hooks/pretooluse/patterns/file-patterns.json`
- `e2e/hook-corpus/records.json`
- `e2e/scenarios/hook-sensitive-files/golden/trace.json`

Generated copies of the pattern file:
- `.agents/build/hooks/patterns/file-patterns.json`
- `.claude/hooks/patterns/file-patterns.json`
- `.cursor/hooks/patterns/file-patterns.json`
- `codex-skills/hooks/patterns/file-patterns.json`
- `plugins/*/hooks/patterns/file-patterns.json`
- `plugins/blackhole-minimal/templates/patterns/file-patterns.json`

## Documentation Impact
None — the pattern entry is the definition of the rule, and the one reference text found that names `.env.example` (`src/references/audits/05-integration-coherence.md`) already tells the reader to follow that file.

## Threat screen
Run on 2026-12-23 against the finished diff, not before implementation.

1. Does the change touch authentication or authorization? No.
2. Does it read or write user data? No. It changes which file names the sensitive-file pattern matches.
3. Does it add or modify an endpoint? No.

Not covered by these three questions: the change loosens a secret-file pattern. A real secret saved in a file with one of the three exact names is no longer refused by its file name. The pull request body states that the review-time content scan (V-SEC-03) still reads these files; that was not verified while writing this plan.

## Issue acceptance criteria
The issue lists no acceptance criteria; its fix direction is covered by step 1 and step 2 below.

## Task Steps
1. In `templates/hooks/pretooluse/patterns/file-patterns.json`, add a lookahead to `env-suffixed` that excludes `example`, `sample` and `template` when they are the whole suffix, and regenerate the copies. **AC**: the pattern matches `.env.local`, `.env.examples`, `.env.example.local` and `.env.production.example`, and does not match `.env.example`, `.env.sample` or `.env.template`.
2. In `e2e/hook-corpus/records.json`, add three `deny` records for near misses and three `allow` records for the excluded names. **AC**: `bun test scripts/e2e-hook-replay.test.ts` passes, and the three `allow` records fail against the previous pattern.
3. Update `e2e/scenarios/hook-sensitive-files/golden/trace.json` for the new record counts. **AC**: the golden output reports 52 records, with 5 deny and 4 allow for `env-suffixed`.

The pull request body reports the replay against `origin/main` showing only the three verdict changes, and `bun run verify` passing; the full suite and e2e are left to CI. Those runs were not repeated while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: all 12 paths of the pull request diff match an entry above)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
- ADVISORY: plan exceeds max_domains
