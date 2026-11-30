---
type: plan
summary: "Plan for issue 1511: per-repo doctor and bootstrap for a multi-repo campaign; a failing repo is parked with its reason while the others start; library, CLI and launch-gate paragraph"
status: current
review_trigger: "on issue-close #1511"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: per-repo doctor and bootstrap, park a failing repo

## Objective
For a multi-repo campaign, run `doctor` (and an optional bootstrap step) once per repo, and park any repo that fails with its failure reason while the other repos start. Acceptance: with one failing repo of 3, the other two are reported `started` and the third is reported `parked` with its reason. Delivered as a pure library, a one-command CLI that emits the outcome as JSON, and a protocol paragraph in `launch-gate.md`. The `campaign.repos[]` config key that will feed the CLI belongs to #1509 and is not touched here.

**Dependency (orchestrator gate)**: #1511 "Depends on the campaign.repos[] slice" (#1509, open, not on `origin/main`). Same stance as the sibling plan #1512: the library takes plain `{repo, path}` entries, so it is implementable and testable now and #1509 only has to pass its entries through. Not a blocker for planning; dispatch after #1509 only if the owner wants the wiring proof in the same wave.

## Touch-Paths
- `scripts/lib/repo-bootstrap.ts` (new: `doctorFailure`, `bootstrapRepos`)
- `scripts/lib/repo-bootstrap.test.ts` (new)
- `scripts/repo-bootstrap.ts` (new CLI)
- `scripts/repo-bootstrap.test.ts` (new: usage, exit codes, one real failing repo)
- `src/references/launch-gate.md` (one short subsection, see Documentation Impact)
- Generated from `src/references/launch-gate.md` by `bun run build`, plus all generated dist trees per `scripts/lib/build/targets.ts`: never hand-edited.
- Not touched: `scripts/doctor.ts` (reused as is through `runDoctorChecks`), `src/references/config-template.md` and `scripts/checks/config-registration.check.ts` (no config key is added; `campaign.repos[]` is #1509), `scripts/lib/repo-state-kind.ts` (#1512). `contributor-contract.json` is absent in this repo; no owner-gated path is touched.

## Documentation Impact
`src/references/launch-gate.md` gains a subsection "Per-repo doctor and parking (multi-repo)": the command, the JSON outcome shape, the rule that a parked repo is excluded from scope for the run and recorded with its reason in the checkpoint, and that the campaign stops only when no repo started. Generated trees follow from the build. No ADR and no `documentation/decisions/INDEX.md` change: this is a slice of the multi-repo model that the design issue or #1509 records.

## Codebase Conventions
- Reuse `runDoctorChecks(repoRoot)` and `DoctorCheck` from `scripts/doctor.ts:288` as the only doctor; a repo "fails doctor" when any check with `severity: 'BLOCK'` has `ok: false`, the same rule as `exitCodeFromChecks` (`scripts/doctor.ts:174`). Import `exitCodeFromChecks`'s logic by calling it (`exitCodeFromChecks(checks) !== 0`) rather than re-deriving it (V-INT-02). `doctor.ts` runs `main()` only under `import.meta.main`, so importing it has no side effect.
- A parked reason is the failing BLOCK checks rendered `<id>: <detail>` joined by `; `. A doctor that throws (for example `readJsonFile` on a corrupt config) parks the repo with `doctor threw: <message>`; a throw must never abort the other repos.
- The bootstrap step is an injected `bootstrap(entry)` callback (default: none). The library does not invent a sync or heartbeat implementation; the CLI wires none yet because #1509 owns what per-repo state exists to sync. A bootstrap throw parks that repo with `bootstrap failed: <message>`.
- Take `doctor` as an injectable parameter defaulting to `runDoctorChecks`: the 1-of-3 acceptance is unit-tested with a stub because the real doctor also reads machine-global state (`checkStaleGlobalSkill`, `checkPluginVersionDrift` read `os.homedir()`), which would make a "passing" repo environment-dependent. The CLI test uses the real doctor only for the deterministic failing case (a temp dir without `.blackhole/config.json` fails the BLOCK config-exists check).
- CLI shape: `parseFlags` / `unknownFlagKeys` from `scripts/lib/argv-flags.ts`, a `USAGE` constant, `main(): number` returning 0 (at least one repo started), 1 (every repo parked), 2 (usage), as `scripts/state-branch.ts`. Input: `--repos-file <path>` to a JSON array of `{ "repo": "<owner/name>", "path": "<dir>" }`; `parseFlags` takes one value per flag, so a repeated flag is not used. Output: one JSON line on stdout.
- Use `readJsonFile` from `scripts/lib/fs.ts`, `withTempDir` from `scripts/lib/test-fixtures.ts`; no mocking of internals (V-TEST rules).
- Comments: one canonical rationale at `bootstrapRepos` ("a failing repo is parked, never fatal to the others"); no issue numbers in source comments (V-DOC-05/06).

## Task Steps
1. Write `repo-bootstrap.test.ts` first (red), then the library, then the CLI and its test, then the doc paragraph.
2. `repo-bootstrap.ts` exports: `type RepoEntry = { repo: string; path: string }`, `type RepoOutcome = { repo: string; path: string; status: 'started' } | { repo: string; path: string; status: 'parked'; reason: string }`, `doctorFailure(checks: DoctorCheck[]): string | null` (null when no BLOCK check failed), `bootstrapRepos(repos: RepoEntry[], deps?: { doctor?: (path: string) => DoctorCheck[]; bootstrap?: (entry: RepoEntry) => void }): { started: RepoEntry[]; parked: { repo: string; path: string; reason: string }[] }`. Input order is preserved in both lists.
3. CLI: `bun run scripts/repo-bootstrap.ts --repos-file <path>`. Prints `{"started":[...],"parked":[...]}` to stdout; a one-line `Parked <repo>: <reason>` per parked repo to stderr. Exit 0 if `started` is non-empty, 1 if every repo is parked, 2 on usage error (missing flag, unreadable file, not an array, an entry missing `repo` or `path`, unknown flag).
4. Doc subsection in `src/references/launch-gate.md`, then `bun run build` twice, then `bun run verify`.

## Task Breakdown
- [ ] **Write failing tests (lib)**: `scripts/lib/repo-bootstrap.test.ts` with stub doctors: (a) 3 repos, the doctor stub fails the middle one with a BLOCK check `D-CONFIG-01`/`missing config`: `started` holds the other two in input order, `parked` holds exactly the middle repo with a reason containing `D-CONFIG-01` and `missing config`; (b) a WARN-only failing check does not park; (c) a doctor stub that throws parks that repo with a reason starting `doctor threw:` and the rest still start; (d) a `bootstrap` stub that throws for one repo parks it with `bootstrap failed:` and is not called for a doctor-parked repo; (e) all repos failing gives empty `started`; (f) an empty input gives two empty lists; (g) `doctorFailure` returns null for all-ok checks. — **AC**: `bun test scripts/lib/repo-bootstrap.test.ts` fails before the library exists (module not found), then passes with all seven cases.
- [ ] **Implement the library**: `scripts/lib/repo-bootstrap.ts` per Task Steps 2, calling `runDoctorChecks` and `exitCodeFromChecks` from `scripts/doctor.ts`. — **AC**: the lib test passes; `grep -n "execSync\|shell: true" scripts/lib/repo-bootstrap.ts` returns nothing; `grep -c "exitCodeFromChecks" scripts/lib/repo-bootstrap.ts` is at least 1 (no second BLOCK-severity rule); the typecheck inside `bun run verify` reports no error in the file.
- [ ] **CLI and its test**: `scripts/repo-bootstrap.ts` and `scripts/repo-bootstrap.test.ts` spawning `bun run scripts/repo-bootstrap.ts` with a repos file in a temp dir. — **AC**: a file with one entry whose path has no `.blackhole/config.json` exits 1 with stdout JSON whose `parked[0].repo` equals the entry and whose `reason` contains the config check id, and stderr contains `Parked <repo>:`; a missing `--repos-file`, an unknown flag, a non-array file and an entry without `path` each exit 2 with USAGE; `bun test scripts/repo-bootstrap.test.ts` exits 0.
- [ ] **Document**: the `launch-gate.md` subsection of Documentation Impact. — **AC**: `grep -c "repo-bootstrap.ts" src/references/launch-gate.md` is at least 1 and the subsection names the exit codes and the parked-reason rule; `bun run build` run twice leaves the second run with no diff (`git status --short` identical after both runs); the generated copies under `plugins/`, `skills/`, `references/` carry the same paragraph.
- [ ] **Verify integrity**: `bun run verify`. Never the full `bun test` suite; check free memory is at least 2.5 GB before each test or build. — **AC**: exit 0, output quoted in the completion evidence; no file outside Touch-Paths and the generated trees is modified.

## Story Impact
None: blackhole has no user-story catalog; this slice adds an internal launch-time guard and a reference paragraph.
