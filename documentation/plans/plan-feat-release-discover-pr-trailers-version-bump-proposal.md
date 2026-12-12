---
type: plan
summary: "Plan for issue #2289: discover PR trailers from the last 50 first-parent commits and propose a version bump, as a pure function plus a JSON CLI"
status: archived
outcome: implemented
review_trigger: "on issue-close #2289"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2289

## Objective
Add a pure trailer-discovery function and a version-bump proposal function to `scripts/lib/version-bump-model.ts`, plus a CLI that reads the last 50 first-parent commit messages and prints `{trailers, proposal}` as JSON. Input to the release-contract launch card (#2183 sibling, out of scope). Pareto: Gain 5, Effort 3, Priority 5 x 8 = 40 (>= 30).

## Touch-Paths
- `scripts/lib/version-bump-model.ts` (add `discoverTrailers`, `proposeVersionBump`)
- `scripts/lib/version-bump-model.test.ts` (new tests, red first)
- `scripts/release-trailers.ts` (new CLI, `--repo-root`, JSON on stdout)
- `scripts/release-trailers.test.ts` (CLI test against a temp git repo)
- `package.json` (one `release-trailers` script entry, next to `release-policy`)
- `src/references/config-template.md` (one sentence under the `release.pr_trailers` entry pointing to the discovery CLI), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/config-template.md` (new CLI named beside `release.pr_trailers`). No ADR change: ADR-063 is unaffected.

## Codebase Conventions
- Reuse, do not reimplement (V-INT-02): bump classification comes from `classifyBatch` / `SemverBump` in `scripts/lib/release-cadence.ts` (`scripts/lib/release-cadence.ts:107-135`), the trailer-name grammar from `TRAILER_NAME` (`version-bump-model.ts:15`), the log read from `FIRST_PARENT_LOG_FORMAT` + `parseFirstParentLog` (`scripts/lib/release-policy.ts:43,80`; consumed at `scripts/release-cadence.ts:198`).
- Data-structure orientation: `parseFirstParentLog` returns `PendingCommit[]` newest first, with the message split into `subject` and `body` (`release-policy.ts:84-91`); the CLI passes `subject`/`body` pairs, the pure functions take plain `string[]` messages.
- CLI shape follows `scripts/release-cadence.ts`: `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts`, `readJsonFile` from `scripts/lib/fs.ts`, `if (import.meta.main)` entry, errors to stderr with exit 1.
- Tests: `bun:test`; the CLI test builds a throwaway git repo via `withTempDir` (`scripts/lib/test-fixtures.ts`).
- No issue numbers in source comments (V-DOC-06); one canonical comment per constant.

## Task Steps
1. `discoverTrailers(messages: string[]): { key: string; count: number }[]` (pure). A trailer is a line in a message's final paragraph (after the last blank line, subject excluded) of the form `Key: value` where `Key` matches `TRAILER_NAME`; lines in any other paragraph, and lines whose key fails `TRAILER_NAME`, are ignored (malformed). A key counts once per message. Result sorted by count descending, then key ascending.
2. `proposeVersionBump(input: { messages: string[]; model: VersionBumpModel }): { bump: 'major' | 'minor' | 'patch' | 'none'; reason: string }` (pure). Rules: model `at-cut` returns `none` (the cut bumps, not PRs, per `config-template.md`); no messages returns `none`; otherwise `major` when any message carries a `BREAKING-CHANGE` or `BREAKING CHANGE` trailer, else the `classifyBatch` result over the subject/body pairs (`feat` gives `minor`, otherwise `patch`). `reason` names the trigger (trailer key or subject).
   [NEEDS CLARIFICATION: the issue does not name which trailer keys imply a bump; proposed choice is `BREAKING-CHANGE`/`BREAKING CHANGE` only (already the repo's major signal at `release-cadence.ts:107`), with every other discovered trailer informational.]
3. `scripts/release-trailers.ts`: reads `git log --first-parent -n 50 --format=FIRST_PARENT_LOG_FORMAT` in `--repo-root` (default cwd), reads `release.version_bump` through `readReleaseContract` on `.blackhole/config.json` (absent file means default), prints `{"commits": N, "trailers": [...], "proposal": {...}}`. Unknown flag exits 1 with a message.
4. Add the `release-trailers` script to `package.json`; add the one-sentence doc pointer; run `bun run build` to regenerate dist trees.

## Touch-Paths Completeness Advisory
- Row-add in `package.json` scripts and the `src/references/config-template.md` sentence are listed above; dist trees come from the build, never hand edits.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/version-bump-model.test.ts` before changes. — **AC**: pass counts quoted in completion evidence.
- [ ] **Write failing tests**: `discoverTrailers` fixtures: no trailers (returns `[]`), mixed (`Release: immediate` x2, `Closes: #1` x1, counts and ordering asserted), malformed (`lowercase: x`, `Bad Key: x`, a trailer-looking line in a mid paragraph, subject-only message), duplicate key in one message counts once; `proposeVersionBump` one test per outcome: `none` (at-cut; empty list), `patch` (fix subject), `minor` (feat subject), `major` (BREAKING-CHANGE trailer; `feat!:` subject); CLI test on a temp repo with 3 commits prints the expected JSON. — **AC**: each new test fails for the expected reason (missing export) before implementation.
- [ ] **Implement minimal logic**: steps 1-3 inside the Touch-Paths. — **AC**: new tests pass; `git diff --name-only` shows no file outside Touch-Paths and the generated trees.
- [ ] **Docs and script entry**: step 4. — **AC**: `bun run release-trailers` prints valid JSON (parsed with `JSON.parse` in the CLI test); `grep -n release-trailers src/references/config-template.md package.json` returns both hits.
- [ ] **Verify integrity**: `bun run verify`. — **AC**: green, output quoted in completion evidence.

## Sprint Contract
Done when: the three issue ACs hold (pure discovery tested on none/mixed/malformed fixtures; proposal tested for major, minor, patch, none; CLI prints JSON and `bun run verify` is green), launch-card UI, doctor check and merge-risk untouched. PR body carries `Closes #2289`.
