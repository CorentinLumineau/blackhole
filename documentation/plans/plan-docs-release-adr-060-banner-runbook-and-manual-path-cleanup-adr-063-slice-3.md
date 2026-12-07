---
type: plan
summary: "ADR-063 slice 3: ADR-060 partial-supersession banner, runbook rewrite to the cron/force model, and removal of the manual release prepare path"
status: archived
outcome: implemented
review_trigger: "on issue-close #2023"
created: 2026-12-07
last_updated: 2026-12-07
related: [documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md, documentation/decisions/ADR-060-cadence-primary-release-policy.md, documentation/runbooks/release-cadence.md]
---

# Plan - Issue #2023

## Objective
ADR-063 slice 3: mark ADR-060 as partially superseded, rewrite the release runbook to the live cron/force model, delete the manual `prepare` path (`prepareRelease`, CLI `main`, `TEMPLATE.md`) and every doc/skill/rule reference to it. Pareto: gain 5, effort 3, priority 40 (>= 30, proceed).

## Verified facts (plan_base_commit)
- Live callers of `prepareRelease`/CLI `main`/`TEMPLATE.md`: only `scripts/release.test.ts` (tests + `seedRepo` template fixture) and `scripts/release.ts` itself. `release-cadence.ts` imports only `bumpVersionAndBuild`, `MANIFEST_PATHS`, `pushRelease`, `tagRelease`, `validateRelease`, `ReleaseDeps` (`scripts/release-cadence.ts:35-41`); `release.yml` does not call `release.ts`. Nothing reads `TEMPLATE.md` outside `release.ts:26`/`:167` and its test.
- ADR-063 (`documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md:224-229`) already decides the hotfix-only manual path is replaced by an `immediate` commit plus the `force` dispatch, so no manual path needs keeping: delete, do not retain.
- After `main` is removed, `package.json:13` `"release"` script has no CLI left; remove it (maintainer alias, `V-INVOKE-01` exempt). `validate`/`tag`/`push` stay as the library the cut imports.
- Out of scope (slice 5, #2022): `src/agents/coordinator.md:228-233` and its built trees (`agents/`, `.claude/agents/`, `.cursor/agents/`, `.agents/build/agents/`, `codex-agents/`, `plugins/blackhole-claude/agents/`) still name `bun run release prepare`. They are the stated exemption of the stale-reference sweep and are not edited here.

## Touch-Paths
- `documentation/decisions/ADR-060-cadence-primary-release-policy.md` (partial-supersession banner; `status: accepted` unchanged)
- `documentation/decisions/INDEX.md` (ADR-060 row note; status cell stays `accepted`)
- `documentation/runbooks/release-cadence.md` (live model; drop routine manual path)
- `scripts/release.ts` (delete `prepareRelease`, `main`, `usage`, `templatePath`, the `prepare` hint at `:125`; keep validate/tag/push/bump exports)
- `scripts/release.test.ts` (delete `describe('prepareRelease')`, its import and the `template` seed option)
- `.github/releases/TEMPLATE.md` (delete)
- `package.json` (remove `"release"` script)
- `.github/workflows/verify.yml` (text-only: replace the `echo "Run: bun run release prepare ${TAG}"` hint at `:220`)
- `.claude/skills/prj-create-release/SKILL.md` and `.claude/skills/prj-create-release/references/checklist.md` (shrink to "how to trigger and verify": force dispatch, then `gh release view`)
- `.github/rules/release-milestone-governance.mdc` and `.cursor/rules/release-milestone-governance.mdc` (hotfix workflow and "still uses scripts/release.ts" wording)
- `README.md` (`## Maintainer: Creating a release` block, `:270-292`)
- `AGENTS.md` (`:71` maintainer releases line)
- `ARCHITECTURE.md` (`:147`, `:210` mentions of `release.ts` as a tagging CLI)
- `documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md` only if its `prepareRelease` mention at `:118` needs an amendment entry (ADR history is exempt from the sweep; default: leave untouched)
No `src/**` is touched (coordinator is slice 5), so no build output changes beyond what `bun run build` already yields; run it once to prove idempotency.

## Documentation Impact
This issue is the documentation impact: ADR-060 banner + INDEX row, runbook, skill, rule, README, AGENTS, ARCHITECTURE. Runbook content: 2026-12-03 owner ruling recorded on ADR-063 (cron `17 */2 * * 1-6` plus `workflow_dispatch` force; cut only at `CADENCE_THRESHOLD` or force). Hotfix wording: land an `immediate` commit, then dispatch `gh workflow run release-cadence.yml --ref main -f force=true`.

## Task Steps
1. (Red first) In `scripts/release.test.ts` remove `prepareRelease` import and `describe('prepareRelease')`; run that single file and confirm the rest pass unchanged, then remove the `template` seed option. Run `bun test scripts/release.test.ts` and `bun test scripts/release-cadence.test.ts` only (CI runs the full suite).
2. In `scripts/release.ts` delete `prepareRelease`, `usage`, `main`, the `import.meta.main` block, the `templatePath` entry in `repoPaths`, and change the missing-notes error at `:125` to name the cadence cut instead of `release prepare`. Keep `bumpVersionAndBuild`, `validateRelease`, `tagRelease`, `pushRelease`, `normalizeTag`, `findManifestVersionMismatches`, `MANIFEST_PATHS`.
3. `git rm .github/releases/TEMPLATE.md`; remove `"release"` from `package.json` scripts.
4. ADR-060: add a banner under the frontmatter, "ADR-063 supersedes decision 1 (manual hotfix path), the trigger rule and the notes parts of this ADR; the rest stands. Status stays accepted: partial supersession" (decision numbers per ADR-063 line 33). Update its `documentation/decisions/INDEX.md` row (line 64) with the same note, keeping the leading status token `accepted`. Do not set `superseded_by`/`status: superseded` (`V-ADR-01..04`).
5. Rewrite the runbook sections "Manual / hotfix path" (`:100-113`) and emergency `--force` to the live model; fix `:66` ("TEMPLATE-shaped") and the `release validate` mention if no longer a CLI.
6. Update skill, checklist, both rule copies, README, AGENTS, ARCHITECTURE, verify.yml hint so none name `release prepare`, `releases/TEMPLATE` or `bun run release validate|tag|push` as a user command.
7. Run `bun run build` and confirm `git status` shows no drift.

## Acceptance Criteria
- AC1: `rg -n 'status: accepted' documentation/decisions/ADR-060-*.md` matches and the file contains the text `ADR-063 supersedes`; `documentation/decisions/INDEX.md` ADR-060 row contains `ADR-063` and its leading status token is `accepted`; `bun run scripts/checks/adr-status.check.ts` (or the `verify` adr-status step) reports no `V-ADR-01..04`.
- AC2: `rg -n '17 \*/2 \* \* 1-6|workflow_dispatch|force' documentation/runbooks/release-cadence.md` matches, and `rg -n 'release prepare' documentation/runbooks/release-cadence.md` is empty.
- AC3: `rg -n 'prepareRelease|release prepare|releases/TEMPLATE|TEMPLATE\.md' scripts .github package.json` is empty (scope: `scripts/`, `.github/`, `package.json`; exemption: `.github/releases/v*.md` historical notes only); `test -e .github/releases/TEMPLATE.md` fails; `bun test scripts/release.test.ts scripts/release-cadence.test.ts` passes.
- AC4: `rg -n 'release prepare|releases/TEMPLATE'` over tracked files is empty outside `documentation/plans/`, `documentation/investigations/`, ADR history under `documentation/decisions/`, `.github/releases/v*.md`, and the slice-5 coordinator exemption (`src/agents/coordinator.md` plus its built copies); scope stated, no other exemptions.
- AC5: `bun run build` leaves `git status --porcelain` unchanged (idempotent); Verify green on CI.

## Execution Strategy
- Docs-only plus one library trim; one PR. If `rg` finds a live caller of a deleted symbol outside the files above, stop and keep that symbol (record why here) rather than delete it.
- Scout Check: one improvement inside the diff; document, do not fix, issues in untouched files (e.g. the coordinator, slice 5).
