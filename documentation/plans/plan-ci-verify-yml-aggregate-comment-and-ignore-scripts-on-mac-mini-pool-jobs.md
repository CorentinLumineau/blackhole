---
type: plan
summary: "Move claude-plugin-validate to a hosted runner, fix the aggregate comment, and add --ignore-scripts to pool bun installs"
status: archived
outcome: implemented
review_trigger: "on issue-close #1971"
created: 2026-12-04
last_updated: 2026-12-04
related: [documentation/plans/plan-ci-verify-run-verify-matrix-on-ubuntu-macos-and-windows-1756.md]
---
# Plan - Issue #1971

## Objective
Make the Mac mini pool jobs safe against lifecycle-script execution and remove the `claude-plugin-validate` pool dependency (the aggregate still needs the `verify` macOS leg, tracked in #1976). Pareto: Gain 6, Effort 2, Priority 6 x 9 = 54 (>= 30).

Decision (Hard Choice): move `claude-plugin-validate` to a hosted runner rather than reword the `verify.yml` comment.
- Rewording leaves `claude-plugin-validate` queued on the pool (about 35 min observed when the Mac mini is offline), so the comment would document a weakness instead of fixing it. Moving it hosted removes that job's pool dependency only: the aggregate still waits on the `verify` macOS leg, which queues on the pool (#1976).
- The job also runs `npm i -g @anthropic-ai/claude-code@2.1.296` on the pool. That install runs the package's lifecycle scripts on a persistent runner, and `--ignore-scripts` is not a safe fix there: the CLI's postinstall provisions its native binary, so skipping it risks breaking `claude plugin validate`. Moving the job hosted removes the exposure instead of working around it.
- Cost: one 10-minute job loses the Mac mini pool. The job needs only node and npm, no bun and no pool-specific state, and its name is already `Claude Plugin Validate (ubuntu-latest)`.

`--ignore-scripts` is added to the two `bun install` steps that still run on the pool (`verify` macOS leg, `pr-lint`). Findings from reading origin/main:
- `package.json` has no `preinstall`, `postinstall` or `prepare` script and no `trustedDependencies`, and there is no `bunfig.toml`. Bun already skips dependency lifecycle scripts that are not trusted, so the only scripts `bun install` runs today are a same-repo PR's own root-package scripts. `--ignore-scripts` therefore changes nothing for the current tree and closes the injection path.
- Other pool jobs: `secret-scan` has no install step. `agent-claim`, `release`, `release-cadence` and `release-notes-gate` are hosted-only, so out of scope.
- The `verify` install step is shared by the ubuntu, macOS and windows legs, so the flag applies to all three. Harmless: no lifecycle script exists.

## Touch-Paths
- `.github/workflows/verify.yml`
- `.github/workflows/pr-lint.yml`
- `scripts/verify.plugin-validate-ci.test.ts`

No build-source (`src/**`) paths are touched, so no generated dist trees change.

## Documentation Impact
None. Updating the `verify.yml` comments in place is part of the change. A grep for `claude-plugin-validate` and `macmini` in `documentation/` finds only archived plans and reviews, which are not edited.

## Task Steps
1. `.github/workflows/verify.yml`, job `claude-plugin-validate`: set `runs-on: ubuntu-latest` (drop the trust expression). Keep the `if:` tag guard, `timeout-minutes: 10` and all steps unchanged.
2. `verify.yml`: reword the comment above `protocol-conformance` (line 134) to state that the aggregate and `claude-plugin-validate` are both GitHub-hosted, and only the macOS leg of `verify` can queue on the pool. Fix the `verify` job's `runs-on` comment block only if it still claims otherwise.
3. `verify.yml` job `verify`, step `Install dependencies`: `bun install --frozen-lockfile --ignore-scripts`.
4. `.github/workflows/pr-lint.yml` step `Install dependencies`: `bun install --frozen-lockfile --ignore-scripts`.
5. `scripts/verify.plugin-validate-ci.test.ts`:
   - remove `claude-plugin-validate` from the `%s routes to the pool only on a trusted event` list and from the per-job pool `test.each`;
   - assert `runsOn('claude-plugin-validate')` is `ubuntu-latest` (add it to the hosted-only job assertions, with `protocol-conformance`);
   - replace the pool-expression assertion inside `runs on pull_request: not gated to push` with the hosted assertion, keeping the "no `if:` on Setup Claude Code CLI" check;
   - add a test that every `bun install` line in `verify.yml` and `pr-lint.yml` contains `--ignore-scripts`, and that no pool-capable workflow runs a bare `bun install`.
   Red first: write the new assertions, see them fail against the old workflows, then edit the workflows.

## Acceptance Criteria
- **AC1**: `verify.yml` `claude-plugin-validate` has `runs-on: ubuntu-latest` and no `macmini`; verified by the edited `scripts/verify.plugin-validate-ci.test.ts` and `grep -c macmini` on that job block returning 0.
- **AC2**: the comment above `protocol-conformance` states that every job in `needs` except the `verify` macOS leg is hosted, matching the job graph (aggregate `needs: [verify, claude-plugin-validate]` unchanged, still `always()`, still `ubuntu-latest`).
- **AC3**: every `bun install` in `.github/workflows/*.yml` that can land on the pool (`verify.yml:verify`, `pr-lint.yml:pr-lint`) passes `--ignore-scripts`; `git grep -n "bun install" -- .github` shows `--ignore-scripts` on those two lines. Scope: `.github/workflows/`; exemptions: none (hosted-only workflows `release.yml` and `release-cadence.yml` are not changed, and are not asserted either way).
- **AC4**: `scripts/verify.plugin-validate-ci.test.ts` passes, with the new `--ignore-scripts` and hosted-runner assertions present (CI runs it; no local full-suite run).
- **AC5**: CI on the pushed head is green, including the required `Protocol Conformance` check; quote job names and status as evidence.

## Codebase Conventions
- Trust gate: `github.event_name == 'push' || (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository)` selects `["self-hosted","macmini"]`, else hosted. Do not change it on `verify`, `pr-lint` or `secret-scan`.
- `scripts/verify.plugin-validate-ci.test.ts` slices job blocks out of the YAML text by `\n  <job>:\n` with no YAML parser; keep job and `runs-on:` line shapes (4-space indent, single line) so `runsOn()` and `jobRunsOn()` keep matching.
- The test resolves `scripts/` paths via `import.meta.dirname`, not `check-utils` (V-BLASTRADIUS-01); keep it that way.
- Action refs stay pinned by SHA; the Claude Code CLI stays pinned at `2.1.296` (existing test).
- Comment discipline: no issue numbers in YAML comments (V-DOC-06); one canonical comment per concept.
- Verification is CI-first: no local test suite. At most a scoped read of the YAML.

## Threat Model (note)
Applies (`security_review_required: true`). Screen answers: auth/authz no; user data no; new endpoint no. Threat: Elevation of Privilege and Tampering. A same-repo PR can edit `package.json` to add a root `postinstall`, which `bun install` would run on the persistent, self-hosted Mac mini pool with that runner's filesystem and network access (a path to persistence, credential theft and lateral movement). Mitigation: `--ignore-scripts` on pool installs (AC3). The `npm i -g` global install is removed from the pool by moving the job hosted (AC1) instead of relying on `--ignore-scripts`. Residual risk: a same-repo PR can still edit `.github/workflows` or any script the job then runs (e.g. `bun run build`), so the pool still trusts same-repo PR authors. Out of scope here; the trust gate is the boundary for that, and it is unchanged.
Spoofing, Repudiation, Information Disclosure and Denial of Service: no change. The change reduces DoS exposure, since a hosted `claude-plugin-validate` no longer blocks the required check behind pool queueing.

## Execution Strategy & Stop Conditions
- If CI fails because `bun install --ignore-scripts` skips a script the build needs, then revert that flag on the failing job and file a follow-up issue naming the script.
- If `claude plugin validate` fails on the hosted runner but passed on the pool, then halt and report the diff in environment rather than moving the job back.
