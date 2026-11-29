---
type: plan
summary: "Migrate the Gitea forge backend from the archived tea CLI to gt 2.0: gt-cli.ts as sole spawn site, adapter, doctor, stack-repair and docs ported, with an offline stub-gt proof"
status: current
review_trigger: "on issue-close #1519"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1519

## Objective
Replace the archived `tea` CLI with Gitea's `gt` 2.0 CLI as the only spawn site of the Gitea forge backend. `tea-cli.ts` becomes `gt-cli.ts` (`runGt`, `runGtJson`, `runGtText`, `runGtApi`, `runGtApiJson`); `gitea.ts`, `forge-doctor.ts`, `stack-repair.ts`, `merge-settings.ts`, `pr-landing.ts` and the V-FORGE-01 routing check follow; every doc and test that names `tea` is updated. No fallback and no second spawn site (owner decision in the issue body; it overturns the "stay on tea" verdict of `documentation/investigations/research-gitea-gt-2-cli-for-forge-adapter.md`, which was written before the 2026-11-25 verification run against Gitea 1.28.0+dev).

Constraints from the issue: the capability table is the contract; `gt` keeps its own login in `~/.config/gitea-cli/` (never reads tea's); Graphite also ships a binary named `gt`, so detection accepts it only when `gt --version` prints `gitea.com/gitea/cli`; `gt api` exits 1 on any non-2xx and refuses non-`/api/v1` URLs.

Pareto: gain 7, effort 6, priority 7 x (11 - 6) = 35 (>= 30, proceed).

Rulings ledger (`documentation/reference/product-principles.md`, `rulings_revision: 7`): no `active` ruling concerns the Gitea CLI; `documentation-integration-floor` is honoured by the Documentation Impact section below. `rulings_checked_at: 7`, `ruling_conflicts: []`.

[NEEDS CLARIFICATION: scope item 2 and the last acceptance box name a `forge_cli: "tea" | "gt"` config key and a validator that rejects `"tea"`. `git grep forge_cli origin/main` finds nothing: this repo has no such key (only `forge`, and `REQUIRED_CONFIG_KEYS` in `scripts/doctor.ts`), and the key is not in `references/config-template.md`. Chosen: do not add one (YAGNI, V-YAGNI-01); `gt` is the single hard-wired Gitea CLI. The "AI/mercure `config.template.json` can switch `forge_cli`" box is an external-consumer note, out of this repo's reach. If the owner wants the key introduced, that is a separate issue.]

[NEEDS CLARIFICATION: the acceptance line `git grep -w tea finds nothing outside the CHANGELOG` cannot hold literally. Historical records legitimately say `tea`: `.github/releases/v*.md`, `documentation/{investigations,plans,audits,milestones}/**`, ADR bodies, `.blackhole/**`. Chosen: the sweep covers live code, tests, config templates, rules, references, README, `.claude/CLAUDE.md`; the exemption clause is "CHANGELOG.md, `.github/releases/**`, `.blackhole/**`, and every `documentation/**` file except the live ADR-027 and the research note, which get a dated amendment instead of a rewrite". Scope path and exemptions are stated in the sweep AC (T9).]

## Touch-Paths
Build sources are listed as sources; every one that sits under `src/**` also recompiles into the generated dist trees per `scripts/lib/build/targets.ts` (do not hand-edit them). `plugins/blackhole-claude/scripts/**`, `references/**`, `rules/*.mdc`, `skills/**`, `codex-*`, `plugins/**` are such outputs (`bun run build` regenerates them, twice-run diff must be empty).

Code (source of truth under `scripts/`, plus the generated copies per `scripts/lib/build/targets.ts`):
- `scripts/lib/forge-adapter/gt-cli.ts` (new; replaces `tea-cli.ts`)
- `scripts/lib/forge-adapter/gt-cli.test.ts` (new; replaces `tea-cli.test.ts`)
- `scripts/lib/forge-adapter/tea-cli.ts` (deleted)
- `scripts/lib/forge-adapter/tea-cli.test.ts` (deleted)
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/gitea.test.ts`
- `scripts/lib/forge-adapter/dependencies.test.ts` (spy target and wording only)
- `scripts/lib/forge-adapter/merge-settings.ts`
- `scripts/lib/forge-adapter/pr-landing.ts`
- `scripts/lib/forge-adapter/index.ts`
- `scripts/lib/forge-adapter/spawn.ts` (doc comment names `tea`)
- `scripts/lib/forge-doctor.ts`
- `scripts/lib/forge-doctor.test.ts`
- `scripts/stack-repair.ts`
- `scripts/stack-repair.test.ts`
- `scripts/checks/forge-adapter-routing.check.ts`
- `scripts/verify.forge-adapter-routing.test.ts`
- `fixtures/gt/` (new; recorded or hand-written `gt` JSON payloads used by `gt-cli.test.ts` and `gitea.test.ts`)

Docs and templates (build sources; plus all generated dist trees per `scripts/lib/build/targets.ts`):
- `src/references/config-template.md` (line 37 backend list)
- `src/references/forge-sync.md` (line 448, label create)
- `src/references/merge-gate.md` (line 414, retarget channel)
- `src/references/opportunistic-fix.md` (line 25)
- `src/references/status-page.md` (line 27, CI via REST)
- `README.md` (forge table row: CLI and login command)
- `.claude/CLAUDE.md` (line 20; hand-maintained, not generated)
- `documentation/decisions/ADR-027-forge-adapter-interface.md` (amendment: Gitea CLI is `gt`; backend table and capability table rows)
- `documentation/investigations/research-gitea-gt-2-cli-for-forge-adapter.md` (frontmatter `status: superseded`, one-line pointer to this issue; body kept as record)
- `documentation/INDEX.md` and `documentation/decisions/INDEX.md` (rows mirror the edited frontmatter verbatim)

Owner-gated paths: none. This repo has no `contributor-contract.json`; no workflow, secret or deploy file is touched (`.github/workflows/**` is not in scope).

## Documentation Impact
- Consumer docs listed above are the whole set: `README.md` forge table (tool name + login step), the four `src/references/*.md` lines, `.claude/CLAUDE.md` line 20, ADR-027 (amendment), the research note (superseded), both INDEX files.
- `ARCHITECTURE.md`, `DESIGN.md`: None - neither names `tea` (`git grep -w tea` finds no hit).
- No new `documentation/` file is created (search-before-write: ADR-027 already owns the forge adapter decision, so the change is an amendment there, not a new ADR).
- CHANGELOG.md is cliff-generated from the commit subject; the implementer uses a `feat(forge)!:` style subject so the `gt auth login` migration step is the changelog entry. Not hand-edited.
- Story/user-facing note for the PR body: each Gitea workstation and CI runner runs `gt auth login --host URL` once; `tea` login is no longer read.

## Critical Files
- `scripts/lib/forge-adapter/tea-cli.ts`
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/spawn.ts`
- `scripts/lib/forge-adapter/dependencies.ts`
- `scripts/lib/forge-doctor.ts`
- `scripts/stack-repair.ts`
- `scripts/checks/forge-adapter-routing.check.ts`

## Codebase Conventions
- Sole-spawn-site rule (V-FORGE-01, `scripts/checks/forge-adapter-routing.check.ts`): one `*-cli.ts` per forge CLI owns `spawnSync`; everything else imports its wrappers. `gt-cli.ts` is that file for Gitea; the check's `CLI_ALLOWLIST` and `CliName` swap `tea` for `gt`.
- Spawn result shape: `spawnSync(tool, args, { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER })` then `toForgeSpawnResult(tool, args, result)` from `spawn.ts` (ENOBUFS is thrown there). Existing tests pin the exact options object with `toHaveBeenCalledWith`; `gt-cli.ts` adds `input` to that options object only when a stdin body is passed, so no-body calls keep the same pinned shape.
- Wrapper triad per CLI: `runX` (raw result), `runXJson`, `runXText`, plus an API helper that returns `{ data, headers }` (`gitea.ts` reads `X-Total-Count` from the headers string via `totalCount`; keep that contract by returning the `-i` header block, which `gt api -i` prints to stderr).
- Tests spy on the CLI module namespace (`spyOn(teaCli, 'runTea')`, `spyOn(teaCli, 'runTeaApiJson')`, `bun:test`); rename the spy targets, keep the argv-pinning style (`toHaveBeenLastCalledWith([...])`).
- Auth probe duplication today: `gitea.ts` `authStatus()` and `forge-doctor.ts` both run the CLI and hand-build the same three messages (missing / non-zero / not logged in). Add ONE probe in `gt-cli.ts` (`probeGt()`), consumed by both (V-DRY-01, V-INT-02); do not copy the logic into a second place.
- Gitea REST slug: `giteaApiSlug(repo)` strips the host prefix; `gt` repo commands take `-R OWNER/REPO` (issue statement), so pass `-R ${giteaApiSlug(this.repo)}`, replacing the `--repo host/owner/repo` flag `tea` took. `gt api` endpoints stay `repos/{owner}/{repo}/...` (no leading slash, no host).
- Dependencies' `isUnavailable` (`dependencies.ts:124`, `/\bHTTP\s*(?:404|410)\b/`) matches on the thrown message text. `runGtApi` therefore must put `HTTP <code>` into its failure message (the one place status text is still derived; see T1).
- Doc/governance: INDEX rows mirror frontmatter verbatim; `documentation/INDEX.md` is sorted per repo convention; new files none.
- Release note convention: `.github/releases/` is append-only history; no edit.

## Database/API Schema Changes
None (no DB). The adapter's TypeScript contract (`ForgeAdapter` in `types.ts`) is unchanged: every method keeps its signature, `forge` stays `'gitea'`. The only contract change is internal to the CLI wrapper module (`runTea*` exports removed, `runGt*` added; `index.ts` re-exports). Config schema: no change (see the `forge_cli` clarification above).

Call-by-call port (the issue's verified table, nothing else added):

| Adapter call | After (gt) |
|---|---|
| `authStatus`, `forge-doctor` | `probeGt()`: `gt --version` must contain `gitea.com/gitea/cli` (else missing / Graphite message), then `gt auth status` exit 0 and, when a host is known, its output names that host |
| `issueList` | `gt issue list -R OWNER/REPO --json FIELDS [--state S] --limit N --page P`, paged until an empty page (the clamp logic of `listTeaPages` is kept, renamed `listGtPages`) |
| `prList` with a state | unchanged REST via `runGtApiJson` |
| `prList` without a state | REST open list (`listPrsRest('open', limit)`), deleting the `tea pulls list` path, `PR_LIST_FIELDS`, `TeaPrRow` and `mapPr` (tea's default state is open, so behaviour is preserved and one `gt` JSON shape fewer is depended on) |
| `issueCreate`, `prCreate`, `prView`, `prFiles`, `prChecks`, `viewerLogin`, claim ops, dependencies, `prChangeBase`, merge-settings, pr-landing | `gt api -i -X M ENDPOINT [--input -]` with the JSON body on stdin |
| `issueEdit` | `gt issue edit N -R SLUG [--title T] [--body B]` |
| `issueComment` | `gt issue comment N -R SLUG --body B` |
| `prComment` | `gt pr comment N -R SLUG --body B` |
| `labelAdd` / `labelRemove` | `gt issue\|pr edit N -R SLUG --add-label a --add-label b` / `--remove-label ...` (one flag per label) |
| `ensureLabel` | `gt label create L -R SLUG --color 1d76db`, "already exists" still tolerated |
| `stack-repair` retarget | `gt api -X PATCH repos/SLUG/pulls/N --input -` and read-back `gt api repos/SLUG/pulls/N` |

Deliberately NOT added (YAGNI, V-YAGNI-01): `failedStepLogs` over `gt run logs`, `gt pr checks --watch`. The table lists them as new capabilities with no consumer in this repo; `prChecks` keeps the verified combined-commit-status REST read.

## Threat Model
Trigger: `route.security_review_required: true`. The change swaps the subprocess and credential surface of the forge backend; no auth/authz logic of this repo changes.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | Graphite's `gt` (or any other `gt` on PATH) is taken for Gitea's CLI and receives forge arguments and issue bodies | High | `probeGt()` accepts only a `gt --version` that prints `gitea.com/gitea/cli`; `forge-doctor` and `authStatus` fail with a Graphite-specific message otherwise; the check runs in `doctor` before a campaign | Mitigated |
| Spoofing | Adapter call runs a non-Gitea `gt` because only doctor/authStatus probe, not every call | Medium | Every campaign preflights through `doctor`; per-call probing rejected (one extra spawn per call); a mismatch fails loudly at the first call because Graphite's `gt api` does not exist | Accepted Risk |
| Tampering | Issue/PR text or labels (untrusted forge data) injected into the command line | High | argv-array `spawnSync` with no shell; body travels on stdin (`--input -`), never interpolated; `-R` slug derived from config, labels passed as discrete argv items | Mitigated |
| Repudiation | Actions taken under a different identity than the one the operator expects after switching CLIs | Low | `viewerLogin()` still reads `GET user` through `gt api`; claim leases keep recording that login | Mitigated |
| Information Disclosure | Token leaks through argv (`ps`), logs or committed fixtures | High | No token is ever read or passed by this repo: `gt` owns `~/.config/gitea-cli/` and the keyring; request bodies go over stdin, not argv; `fixtures/gt/` holds sanitized payloads only (AC in T2 greps for `token`/`Authorization`); error messages carry stderr text, never env | Mitigated |
| Denial of Service | A huge listing or a hung `gt` blocks the campaign | Medium | `FORGE_CLI_MAX_BUFFER` ENOBUFS guard kept; page loops keep their bounded `MAX_*_PAGES`; no new unbounded loop | Mitigated |
| Elevation of Privilege | `gt` login holds broader scopes than `tea`'s token, so the adapter could act beyond need | Low | The adapter issues the same REST calls as before; scopes are the operator's `gt auth login` choice; documented in README row (login command only) | Accepted Risk |

## Execution Strategy & Stop Conditions
- `gt` is not installed on the planning host (`which gt` is empty), so field names and flag spellings the issue table does not spell out (`--json` field names of `gt issue list`, `--limit`/`--page`, `gt issue edit --body`, `gt label create --color`, whether `gt api -i` prints the status line to stderr on a 4xx) are unverified here. If `gt` 2.0 is on the implementer's PATH, run `gt schema`, `gt issue list --help`, `gt issue edit --help`, `gt label create --help`, and a failing `gt api -i repos/x/y/nope` and commit what they print as `fixtures/gt/*` before coding against them. If `gt` is NOT available, STOP before coding the unverified flag: stage the task as blocked and return `status: blocked` naming "install gt 2.0 and capture fixtures" as the owner step; do not guess a flag.
- If `gt api -i` does not print an `HTTP <code>` status line on a non-2xx exit, then keep `isUnavailable` working by reading the status from the JSON error body or reduce to `HTTP <code>` only when present; do not widen `isUnavailable` to match a bare number (its comment forbids it). If neither source carries the code, abort and return blocked so `dependencies.ts` 404/410 detection is not silently lost.
- If `gt issue list --json` requires a field the mappers (`mapIssue`) do not accept, then extend `mapIssue` to read the real field name, never rename the fixture to fit the mapper.
- If the build's second run leaves a diff in a dist tree (`bun run build` twice), then revert hand edits in generated trees and fix the source; never commit a hand-edited dist file.
- If any file outside Touch-Paths needs editing for `git grep -w tea` (scoped per T9) to reach zero, then record a Scope Amendment line instead of editing it silently.
- If free memory is below 2.5 GB before a test or build (vm_stat free + inactive + speculative pages x 16384), then wait 60 s and re-check, up to 30 min, and abort as blocked naming the memory floor.
- If `scripts/lib/build/facts.ts` counters (check counts) move, then re-derive the live value with its parser at implement time; never freeze a literal in the PR.

## Task Breakdown
- [ ] **T0 TDD Baseline Verification**: run the scoped baseline `bun test scripts/lib/forge-adapter/ scripts/lib/forge-doctor.test.ts scripts/stack-repair.test.ts scripts/verify.forge-adapter-routing.test.ts` (never the full suite). — **AC**: pass/fail counts quoted in the completion evidence; the same files run green on origin/main before any edit.
- [ ] **T1 gt-cli.ts + tests (write tests first)**: create `scripts/lib/forge-adapter/gt-cli.ts` and `gt-cli.test.ts` exporting `runGt(args, input?)`, `runGtJson<T>(args, fields: string[])` (appends `--json fields.join(',')`, throws on non-zero, JSON-parses), `runGtText`, `runGtApi(method, endpoint, body?)` (argv `['api','-i','-X',method,endpoint]` plus `['--input','-']` and spawn option `input: JSON.stringify(body)` only when a body is given; returns `{ body, headers }` where `headers` is stderr; on non-zero exit throws a message containing the stderr text and, when stderr holds a status line, `HTTP <code>`; NO 2xx status parsing and no "exit 0 on 4xx" check, because `gt api` exits 1 on non-2xx), `runGtApiJson`, and `probeGt(repoHost?)` (see T3). Delete `tea-cli.ts` and `tea-cli.test.ts`. — **AC**: `bun test scripts/lib/forge-adapter/gt-cli.test.ts` passes and asserts (a) the exact spawn argv and `{ encoding, maxBuffer: FORGE_CLI_MAX_BUFFER }` options for `runGt(['auth','status'])`, (b) `runGtApi('POST', ep, {a:1})` passes `--input -` and `input === '{"a":1}'`, never `-d`, (c) non-zero exit throws and a stderr `HTTP/1.1 404 Not Found` yields a message matching `/\bHTTP\s*404\b/` (so `isUnavailable` is true), (d) ENOBUFS still throws the overflow message, (e) `grep -n "spawnSync('tea'" scripts` returns nothing; the tests fail before the module exists (red first).
- [ ] **T2 Fixtures**: add `fixtures/gt/` payloads (issue list rows, `gt auth status` output, `gt --version` for Gitea and for Graphite, one `gt api -i` 404 stderr). Source: real `gt` output when available (see Execution Strategy), otherwise stop per the stop condition. — **AC**: each file is JSON or captured text referenced by at least one test; `grep -ril -E "token|authorization|bearer" fixtures/gt` returns nothing; the file list is named in the PR body with "captured from gt 2.0.x".
- [ ] **T3 probeGt + forge-doctor + authStatus**: `probeGt(host?)` returns `{ ok: true } | { ok: false, detail }` for four cases: binary missing (ENOENT), `gt --version` output lacking `gitea.com/gitea/cli` (Graphite or unknown `gt`: detail tells to install Gitea's CLI and names the Graphite clash), `gt auth status` non-zero, and a known `host` absent from the `gt auth status` output (detail: `gt auth login --host URL`). `forge-doctor.ts` (gitea branch) and `GiteaForgeAdapter.authStatus()` both call it; their private message text is deleted. — **AC**: `bun test scripts/lib/forge-doctor.test.ts scripts/lib/forge-adapter/gitea.test.ts` covers missing, Graphite, logged-out and logged-in for BOTH call sites; `grep -n "logins" scripts/lib/forge-doctor.ts scripts/lib/forge-adapter/gitea.ts` returns nothing; the probe logic exists once (`grep -c "gitea.com/gitea/cli" scripts/lib/*.ts scripts/lib/forge-adapter/*.ts` counts only `gt-cli.ts` outside tests).
- [ ] **T4 gitea.ts port (tests first)**: replace every `runTea*` use per the call-by-call table; rename `listTeaPages`/`TeaIssueRow` to gt names; swap `--repo host/owner/repo` for `-R OWNER/REPO` (`giteaApiSlug`); labels use one `--add-label`/`--remove-label` flag per label; comments use `--body`; delete `PR_LIST_FIELDS`, `TeaPrRow`, `mapPr` and the no-state `tea pulls list` branch (no-state `prList` reads open PRs through `listPrsRest`); update the comments that cite `tea` limitations (`prChecks` comment becomes "gt pr checks exists but the combined-commit-status read is kept, verified"). — **AC**: `bun test scripts/lib/forge-adapter/gitea.test.ts scripts/lib/forge-adapter/dependencies.test.ts scripts/lib/forge-adapter/claim.test.ts` passes, with argv-pinned tests for `issueEdit`, `issueComment`, `prComment`, `labelAdd` (PR and issue; create-before-add order kept), `labelRemove`, `issueList --json` field list (contains number/index, title, body, state, labels, milestone, updated, assignees under the names `fixtures/gt` proves) and paging; `grep -n -w -i "tea" scripts/lib/forge-adapter/gitea.ts` returns nothing.
- [ ] **T5 merge-settings, pr-landing, index, spawn**: swap imports to `runGtApiJson`; `index.ts` re-exports `runGt`, `runGtJson`, `runGtText`; fix the `spawn.ts` comment. — **AC**: `bun test scripts/lib/forge-adapter/pr-landing.test.ts` passes unchanged except the spy target; `grep -n -w tea scripts/lib/forge-adapter/{merge-settings,pr-landing,index,spawn}.ts` returns nothing.
- [ ] **T6 stack-repair**: Gitea `retargetCommands` strings become `gt api -X PATCH repos/<slug>/pulls/<n> --input -` (body shown in the plan line as `{"base":"<b>"}`) and `gt api repos/<slug>/pulls/<n> (compare .base.ref)`; `changeGiteaPrBase` (in `gitea.ts`) already uses the API helper. Update the doc comment in `changeGiteaPrBase`. — **AC**: `bun test scripts/stack-repair.test.ts` passes with the Gitea parity block asserting the new argv (`['api','-i','-X','PATCH','repos/owner/repo/pulls/2403','--input','-']`, stdin `{"base":"main"}`) and the 422 failure still reporting `HTTP 422`; `grep -n -w tea scripts/stack-repair.ts` returns nothing.
- [ ] **T7 V-FORGE-01 routing check**: `scripts/checks/forge-adapter-routing.check.ts` `CliName` is `'gh' | 'gt' | 'glab'`, allowlist points at `gt-cli.ts`; `scripts/verify.forge-adapter-routing.test.ts` flags a bare `spawnSync('gt', ...)` outside `gt-cli.ts` with `(gt)` in the result. — **AC**: `bun test scripts/verify.forge-adapter-routing.test.ts` passes (bare gt flagged, gt-cli.ts allowed, gh and glab cases unchanged); `bun run scripts/verify.ts` reports V-FORGE-01 ok.
- [ ] **T8 Docs**: update the files listed under Touch-Paths "Docs and templates": README row (`gt`, `gt auth login --host URL`, gitea.com/gitea/cli link, one-line Graphite warning), the four `src/references` lines, `.claude/CLAUDE.md`, ADR-027 amendment (dated, names #1519, replaces the `tea` cells), research note `status: superseded` plus pointer, INDEX rows verbatim from frontmatter. Run `bun run build` twice. — **AC**: second `bun run build` leaves `git status --porcelain` identical to the first run's; `bun run verify` exits 0; each edited `documentation/` file's INDEX row equals its frontmatter `type`/`status`/`review_trigger` character for character.
- [ ] **T9 Sweep to zero**: scope = `git grep -n -w tea -- . ':!CHANGELOG.md' ':!.github/releases' ':!.blackhole' ':!documentation'` plus, inside `documentation/`, only `ADR-027-forge-adapter-interface.md` and the research note (which may keep `tea` only in explicitly historical sentences inside the amendment). Exemptions: CHANGELOG.md, `.github/releases/**`, `.blackhole/**`, all other `documentation/**` (historical plans, audits, investigations, milestones, other ADRs). — **AC**: the scoped command returns no line; the ADR-027 live tables (backend table, capability table) contain no `tea` cell; `git grep -n -w -i tea -- scripts src references rules README.md .claude` returns nothing (this also covers the generated copies after build).
- [ ] **T10 Offline end-to-end proof for "only gt on PATH"**: a test builds a temp PATH containing only a stub `gt` script (prints Gitea's `--version`, canned `auth status`, canned `api` JSON from `fixtures/gt/`), runs `createForgeAdapter({ forge: 'gitea', repo: 'host/owner/repo' })` and executes `prCreate` and `prComment`, asserting the stub received the expected argv and stdin and that no `tea` is spawned. — **AC**: `bun test <that test file>` passes with PATH restricted to the stub dir; the test fails if `tea` is invoked (stub dir has no `tea`).
- [ ] **T11 Verify Integrity**: run the scoped tests from T1-T7 plus T10, then `bun run build` twice and `bun run verify`. Never the full `bun test`. — **AC**: every command's exit status and pass counts quoted in the completion evidence; second build produces no diff; memory floor (2.5 GB) read before each test/build.

Never freeze a `scripts/lib/build/facts.ts` or `content-gate-facts.ts` value as a literal number pair (issue #769): if the V-FORGE check or doc counts move, re-derive the live value with its parser at implement time and declare `count + delta`.

## Sprint Contract
Per-task acceptance criteria above are binding; the sprint is done when:
1. `scripts/lib/forge-adapter/gt-cli.ts` is the only `spawnSync('gt'` site and `tea-cli.ts` is gone (T1, T7).
2. Adapter, doctor and stack-repair tests pass on `gt` argv, with the doctor rejecting a missing, Graphite or logged-out `gt` (T3).
3. A stub-`gt`-only PATH opens a PR and comments on it (T10).
4. The scoped `git grep -w tea` sweep is empty (T9), docs and ADR-027 amendment landed (T8).
5. `bun run build` twice leaves no diff and `bun run verify` exits 0 (T11).
Blanket "all tests pass" applies only to tasks with no narrower AC (none here).

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
