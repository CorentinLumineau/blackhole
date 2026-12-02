---
type: research
summary: "Research on mercure 9.17.0-9.18.0 V-code delta against blackhole's reviewed 9.16.1 (issue 1702)"
status: current
created: 2026-12-01
last_updated: 2026-12-01
review_trigger: "on file change"
---

# Research - Issue #1702: mercure 9.17.0-9.18.0 against blackhole's reviewed 9.16.1

Source: investigator-1702 (research sub-mode, 2026-12-01, confidence 82). Mercure checkout ~/Documents/Git/ai/mercure at v9.18.0-36.

## Executive Summary
mercure 9.17.0 and 9.18.0 change one severity-table row that matters to blackhole: a new **V-STACK-01 (HIGH)**, "merge onto a consumed stack base". The V-TEST-08 description is rewritten, with severity unchanged at MEDIUM. No shared V-code changed severity. The issue's suggested link to V-INT-01 ambiguous fallbacks is unsupported: the doc-schema and frontend detector scripts show no diff between the tags.

## Findings
- F1: tags v9.16.1, v9.17.0 and v9.18.0 exist locally.
- F2: V-STACK-01 HIGH is new (v-codes-architecture.md and enforcement-contract.md on v9.18.0). It is absent from documentation/audits/mercure-vcode-snapshot.json (9.16.1). It does not collide with blackhole IDs, which are V-STACK-02/03.
- F3: the V-TEST-08 description is now "E2E-dominated suite"; the unit-share clause was dropped (9.17.0, ADR-132). Its severity is unchanged and blackhole has no row for it. The snapshot description at mercure-vcode-snapshot.json:408-410 is stale.
- F4: ID and severity diff of all mercure rule tables: 115 rows at 9.16.1 vs 116 rows at 9.18.0. The only difference is V-STACK-01.
- F5: the rules were restructured: the enforcement contract moved to rules/references/, hard-choice-protocol was moved, and error-handling and scout-protocol were deleted. Blackhole rules cite none of these paths.
- F6: 4 agent files changed. No agent or skill was deleted or renamed. The cross-reference search in blackhole was not exhaustive.
- F7: the V-INT-01 causal claim is unsupported; any ambiguous fallback is likelier a consumer-header issue on the blackhole side.
- F8: prj-mercure-sync is a skill: .claude/skills/prj-mercure-sync/SKILL.md, Release mode at lines 109-134. The watermark is in scripts/lib/mercure-compat.ts:7 and the run log is documentation/audits/mercure-sync.md.
- F9: the 9.17.0 changelog entry is dated 2026-11-12 and 9.18.0 is 2026-11-19, both present locally.

## Recommended next step
Run prj-mercure-sync in Release mode:
1. Resync the snapshot: add V-STACK-01 HIGH, refresh V-TEST-08, set mercure_version to 9.18.0.
2. Bump REVIEWED_MERCURE to 9.18.0.
3. Append the run to mercure-sync.md.

No blackhole severity change is needed.
