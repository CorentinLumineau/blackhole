---
type: plan
summary: "Migrate the Gitea forge backend from the archived tea CLI to gt 2.0 used as a transport over REST v1: gt-cli.ts is the sole spawn site with a Graphite identity gate, every adapter call goes through gt api with stdin bodies, doctor, stack-repair, the V-FORGE-01 check and docs follow, with ADR-066 amending ADR-027"
status: archived
outcome: implemented
review_trigger: "on issue-close #1519"
created: 2026-11-29
last_updated: 2026-11-30
---

# Plan - Issue #1519

## Objective
Replace the archived `tea` CLI with Gitea's `gt` 2.0 CLI as the only spawn site of the Gitea forge backend, using `gt` as a **transport over the Gitea REST v1 API** (owner decision, issue #1519 comment of 2026-11-29: "gt 2.0 as transport over REST v1, Graphite gt refused, ADR-066 amends ADR-027"). `tea-cli.ts` becomes `gt-cli.ts` (`runGt`, `runGtText`, `runGtApi`, `runGtApiJson`, `probeGt`); every Gitea read and write the adapter makes goes through `gt api` (JSON body on stdin), the only non-REST call is `gt --version` plus `gt auth status --json` for identity and login. `gitea.ts`, `forge-doctor.ts`, `stack-repair.ts`, `merge-settings.ts`, `pr-landing.ts` and the V-FORGE-01 routing check follow; ADR-066 records the decision and amends ADR-027; every live doc and test that names `tea` is updated. No fallback, no second spawn site (issue body).

Plan revision note: the previous plan (base `9ddde441`) implemented the design's Option A (a literal port of the issue's porcelain table: `gt issue list --json`, `gt issue comment --body`, `--add-label`). The owner comment approves Option B (REST transport; `.blackhole/designs/issue-1519.md`), so tasks T1 to T8 are rewritten. Changes on `origin/main` since `9ddde441` touch this scope only in `scripts/stack-repair.ts` (a dash-leading-branch refusal in `gitFetch`, unrelated to the Gitea retarget lines) and `src/references/config-template.md` (+24 lines, `wave_scheduling.pr_sizing`; line references below are by content, not number).

Pareto: gain 7, effort 6, priority 7 x (11 - 6) = 35 (>= 30, proceed).

Rulings ledger (`documentation/reference/product-principles.md`, `rulings_revision: 7`): no `active` ruling concerns the Gitea CLI or forge transport. `rulings_checked_at: 7`, `ruling_conflicts: []`.

Decisions taken from the owner-approved design (no open clarification; the previous plan's two markers are settled):
- **No `forge_cli` key.** The key exists nowhere in this repo (`git grep forge_cli origin/main` is empty); the CLI follows from `forge: gitea`, and unknown config keys are ignored, so AI/mercure's template can set `"forge_cli": "gt"` today with no effect and no error. The "validator rejects `tea`" clause has no validator to change; this is stated in the PR body and in `config-template.md` (V-YAGNI-01).
- **`git grep -w tea` gate scope.** Clean in `scripts/`, `src/`, generated trees, `README.md`, `.claude/`, rules, and the live tables of ADR-027. Exempt as history: `CHANGELOG.md`, `.github/releases/**`, `.blackhole/**`, and every `documentation/**` file except ADR-027, ADR-066 and the research note (the exemption is spelled in T9).
- **PR size.** `wave_scheduling.pr_sizing` is absent from `.blackhole/config.json`, so the declared mode is `issue` (one issue, one PR; the `max_loc`/`max_files` caps only bound grouped PRs). The change cannot be split safely at the code seam (deleting `tea-cli.ts` while `gitea.ts` still imports it breaks the build), and the docs and ADR travel with the code. Estimate: about 800 changed lines of which roughly half are test rewrites and a third are generated-tree copies. One PR.
- **ADR number.** The owner comment names ADR-066. The staged plan of issue #1392 also reserves ADR-066 (staged, not landed). The single-slot rule applies: the implementer lists `documentation/decisions/` and open PRs at implement time, posts a claim comment on #1519, and takes ADR-066 unless it exists; if #1392's ADR landed first, the next free number is used and the number is renamed in the four places it appears (ADR file name and title, decisions INDEX row, ADR-027 amendment pointer, `config-template.md` note).

## Touch-Paths
Build sources are listed as sources. Every file under `src/**` also recompiles into the generated dist trees per `scripts/lib/build/targets.ts`; `scripts/**` also compiles into `plugins/blackhole-claude/scripts/**`. Do not hand-edit generated files; `bun run build` regenerates them and a second run must leave no diff.

Code:
- `scripts/lib/forge-adapter/gt-cli.ts` (new; replaces `tea-cli.ts`)
- `scripts/lib/forge-adapter/gt-cli.test.ts` (new; replaces `tea-cli.test.ts`)
- `scripts/lib/forge-adapter/gt-stub-path.test.ts` (new; the offline "only gt on PATH" proof, T10)
- `scripts/lib/forge-adapter/tea-cli.ts` (deleted, with its generated copy)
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
- `fixtures/gt/` (new; sanitized `gt` outputs, T2)

Docs and templates:
- `documentation/decisions/ADR-066-gitea-backend-on-gt-as-rest-transport.md` (new; carried from the staged ADR at `.blackhole/staged/1519/`, not hand-written)
- `documentation/decisions/INDEX.md` (ADR-066 row via the staged `append_row`; ADR-027 row text mirrors its edited frontmatter)
- `documentation/decisions/ADR-027-forge-adapter-interface.md` (dated amendment: Gitea CLI is `gt` as REST transport, backend-table and capability-table cells, `summary` frontmatter, pointer to ADR-066)
- `documentation/investigations/research-gitea-gt-2-cli-for-forge-adapter.md` (`status: superseded` plus a one-line pointer to ADR-066; body kept as record)
- `documentation/audits/analysis-issue-1519.md` (new; carried from the staged analysis)
- `documentation/plans/plan-feat-forge-migrate-the-gitea-backend-from-tea-to-the-gt-2-0-cli.md` (new; carried from the staged plan)
- `documentation/INDEX.md` (regenerated with `bun run scripts/generate-doc-index.ts --write`; never hand-appended, ADR-031)
- `src/references/config-template.md` (Gitea backend line; add the `forge_cli`-is-ignored note)
- `src/references/forge-sync.md` (Gitea label-create sentence)
- `src/references/merge-gate.md` (retarget channel sentence)
- `src/references/opportunistic-fix.md` (forge CLI list)
- `src/references/status-page.md` (Gitea CI-read sentence)
- `README.md` (forge table row: CLI and login command, Graphite warning)
- `.claude/CLAUDE.md` (the Gitea sentence; hand-maintained, not generated)

Owner-gated paths: none. This repo has no `contributor-contract.json`; no workflow, secret or deploy file is touched (`.github/workflows/**` is out of scope; `scripts/checks/forge-adapter-routing.check.ts` is a verify check, not a gate file).

## Documentation Impact
- Consumer docs: the README forge row (tool name, login step, Graphite warning), the five `src/references/*.md` sentences, `.claude/CLAUDE.md`, ADR-027 (amendment), the research note (superseded), ADR-066 (new, staged), the analysis note (new, staged), both INDEX files.
- `ARCHITECTURE.md`, `DESIGN.md`: None. Neither names `tea` (`git grep -w tea` finds no hit in either).
- Search-before-write: ADR-027 owns the adapter contract and is amended; ADR-066 owns only the transport decision it was approved for (owner comment). No other `documentation/` file is created.
- CHANGELOG.md is cliff-generated from the commit subject; the implementer uses a `feat(forge)!:` subject so the migration step (`gt auth login --host URL` once per workstation and CI runner) is the changelog entry. Not hand-edited.
- ARCHITECTURE.md Active Constraints seeding (Step 4): none. No `plans/issue-1519-analysis.md` investigator note existed; the staged analysis passes the Cross-Cutting Heuristic at 1 of 3 (the identity gate governs one spawn site), so no bullet is staged.

## Critical Files
- `scripts/lib/forge-adapter/tea-cli.ts`
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/spawn.ts`
- `scripts/lib/forge-adapter/dependencies.ts`
- `scripts/lib/forge-doctor.ts`
- `scripts/stack-repair.ts`
- `scripts/checks/forge-adapter-routing.check.ts`
- `documentation/decisions/ADR-027-forge-adapter-interface.md`

## Codebase Conventions
- Sole-spawn-site rule (V-FORGE-01, `scripts/checks/forge-adapter-routing.check.ts`): one `*-cli.ts` per forge CLI owns `spawnSync`; everything else imports its wrappers. `gt-cli.ts` is that file for Gitea. The check's `CliName` becomes `'gh' | 'gt' | 'glab'` and it currently does `if (!fs.existsSync(allow)) continue;`, which silently skips a CLI whose allowlist file is missing: that skip is removed (a missing allowlist file is itself a violation) and `tea` is banned outright with no allowlist.
- Spawn result shape: `spawnSync(tool, args, { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER })` then `toForgeSpawnResult(tool, args, result)` from `spawn.ts` (ENOBUFS is thrown there). Existing tests pin the options object with `toHaveBeenCalledWith`; `gt-cli.ts` adds `input` to that object only when a stdin body is passed, so no-body calls keep the pinned shape.
- Wrapper pair per CLI: raw result (`runGt`), text (`runGtText`), plus an API helper returning `{ body, headers }` and a JSON variant returning `{ data, headers }`. `gitea.ts` reads `X-Total-Count` out of the `headers` string (`totalCount`): `gt api -i` prints the status line and headers to stderr, so `headers` is stderr, exactly as `tea api -i` did. There is no `runGtJson` (porcelain `--json`): nothing consumes it under the REST design (V-YAGNI-01).
- Tests spy on the CLI module namespace (`spyOn(teaCli, 'runTea')`, `bun:test`); rename the spy targets to `gtCli`/`runGt`/`runGtApiJson`, keep the argv-pinning style (`toHaveBeenLastCalledWith([...])`). Spying on a module export bypasses the identity gate (it lives inside `runGt`), so only `gt-cli.test.ts` exercises the gate.
- One probe, one identity check: `gitea.ts` `authStatus()` and `forge-doctor.ts` hand-build the same three messages today. `probeGt(host?)` in `gt-cli.ts` is the single implementation both call (V-DRY-01, V-INT-02); the Graphite identity string `gitea.com/gitea/cli` appears once in non-test source.
- Gitea REST slug: `giteaApiSlug(repo)` strips the host prefix; `gt api` endpoints stay `repos/{owner}/{repo}/...` (no leading slash, no host, no `-R`). `gt` selects the instance from the cwd git remote, `--host`, `default_host`, or the only logged-in instance; the adapter passes no `--host`, which is exactly what `tea api` did, so a multi-instance workstation behaves as before. The probe compares hosts (T3) so a wrong instance is reported rather than silent.
- `dependencies.ts` `isUnavailable` (`/\bHTTP\s*(?:404|410)\b/`) matches on the thrown message text. Observed with gt 2.0.0 on a real 404: stderr is the `HTTP/1.1 404 Not Found` status line, the headers, then `Error: not found (HTTP 404 GET /api/v1/...)`, exit status 1, the server JSON body on stdout. The thrown message is `stderr.trim()` followed by `stdout.trim()` (the label-create "already exists" text arrives in the body), so `isUnavailable` keeps matching with no status parsing in `gt-cli.ts`.
- Request bodies travel on stdin (`--input -`), never in argv; endpoint strings take only `giteaApiSlug` output and integers.
- Doc governance: INDEX rows mirror frontmatter verbatim; the root `documentation/INDEX.md` is generated (`scripts/generate-doc-index.ts --write`), never hand-appended; the decisions INDEX takes the staged `append_row`. Release notes under `.github/releases/` are append-only history, no edit.

## Database/API Schema Changes
None (no DB). The `ForgeAdapter` contract in `types.ts` is unchanged: every method keeps its signature and `forge` stays `'gitea'`. The only contract change is internal to the CLI wrapper module (`runTea*` exports removed, `runGt*` added, re-exported from `index.ts`). Config schema: no change (see the `forge_cli` decision above).

Call-by-call port (Option B; every row becomes a `gt api` REST call whose JSON the adapter already maps):

| Adapter call | Before (tea) | After (gt, REST v1) |
|---|---|---|
| `authStatus`, `forge-doctor` | `tea logins` | `probeGt(host)`: `gt --version` must contain `gitea.com/gitea/cli`, then `gt auth status --json host,user,active,credential_available,verified` |
| `issueList` | `tea issues list --fields ... --page` | `GET repos/{slug}/issues?type=issues&state=S&page=P&limit=N`, paged on `X-Total-Count` through one shared `listRest` helper that `listPrsRest` also uses |
| `prList` without a state | `tea pulls list` | `listPrsRest('open', limit)` (tea's default state was open, so behaviour is preserved) |
| `issueEdit` | `tea issue edit --title --description` | `PATCH repos/{slug}/issues/N` with `{title, body}` |
| `issueComment`, `prComment` | `tea issue\|pull comment --content` | `POST repos/{slug}/issues/N/comments` with `{body}` (PRs share the issue index) |
| `ensureLabel` | `tea labels create` | `POST repos/{slug}/labels` with `{name, color}`; an "already exists" failure is tolerated |
| `labelAdd` | `tea issue\|pull edit --add-labels` | ensure each label, resolve names to ids through the existing `labelIds()`, then `POST repos/{slug}/issues/N/labels` with `{labels: [ids]}` |
| `labelRemove` | `tea issue\|pull edit --remove-labels` | resolve ids through `labelIds()`, then `DELETE repos/{slug}/issues/N/labels/{id}` per label |
| everything already REST (`prList` with state, `prCreate`, `prView`, `prFiles`, `prChecks`, `viewerLogin`, `issueCreate`, claim ops, dependencies, `prChangeBase`, merge-settings, pr-landing) | `tea api -i -X M EP -d JSON` | `gt api -i -X M EP --input -` with the JSON body on stdin |
| `stack-repair` retarget strings | `tea api -X PATCH ... -d` | `gt api -X PATCH repos/<slug>/pulls/N --input -` and the read-back `gt api repos/<slug>/pulls/N` |

Deleted rather than renamed (the whole point of Option B): `ISSUE_LIST_FIELDS`, `PR_LIST_FIELDS`, `listTeaPages`, `TeaPrRow`, `mapPr`, the `index`/CSV-string tolerance in `issueNumber`/`normalizeLabels`/`normalizeMilestone`/`claimFields`, and the `tea issue create` limitation comments. `mapIssue` keeps reading the REST row (it already maps `issueCreate`'s REST reply).

Deliberately NOT added (V-YAGNI-01): `gt run logs` failed-step reads and `gt pr checks --watch` (new capabilities with no consumer here); `prChecks` keeps the combined-commit-status REST read.

## Threat Model
Trigger: `route.security_review_required: true`. The change swaps the subprocess and credential surface of the forge backend; no auth or authz logic of this repo changes.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | Graphite's `gt` (or any other `gt` on PATH) is taken for Gitea's CLI and receives forge arguments, issue bodies and the request path | High | Identity gate inside `runGt`/`runGtApi` (the only spawn path): the first non-version call in a process runs `gt --version` and throws a Graphite-specific error unless the output contains `gitea.com/gitea/cli`; success is memoized per process, failure is never cached; `probeGt` reuses the same check for doctor and `authStatus` | Mitigated |
| Spoofing | A `gt` that is Gitea's but logged in to a different instance than the repo's | Medium | `probeGt(host)` compares the repo host against each `gt auth status --json` entry host (scheme and trailing slash stripped, case-insensitive) and fails with the `gt auth login --host URL` hint; ADR-027's host guard is kept | Mitigated |
| Tampering | Issue or PR text, labels or branch names (untrusted forge data) injected into the command line | High | argv-array `spawnSync`, no shell; bodies on stdin (`--input -`); endpoint strings built only from `giteaApiSlug` output and integers; labels resolved to integer ids before any request | Mitigated |
| Repudiation | Actions taken under a different identity after switching CLIs | Low | `viewerLogin()` still reads `GET user` through `gt api`; claim leases keep recording that login | Mitigated |
| Information Disclosure | A token leaks through argv (`ps`), logs or committed fixtures | High | No token is read or passed by this repo (`gt` owns its config dir and keyring); bodies go over stdin; `fixtures/gt/` holds sanitized output with placeholder host and user only, and T2's AC greps it for `token`, `authorization`, `bearer` and the real instance host; errors carry stderr and the response body, never the environment | Mitigated |
| Denial of Service | A huge listing or a hung `gt` blocks the campaign | Medium | `FORGE_CLI_MAX_BUFFER` ENOBUFS guard kept; `listRest` keeps bounded `MAX_*_PAGES`; no new unbounded loop | Mitigated |
| Elevation of Privilege | The `gt` login holds broader scopes than `tea`'s token | Low | The adapter issues the same REST calls as before; scopes are the operator's `gt auth login` choice | Accepted Risk |

## Execution Strategy & Stop Conditions
- `gt` 2.0.0 is installed on the planning host and was probed read-only: `gt --version` prints `gt version 2.0.0 (...)` then `https://gitea.com/gitea/cli/releases/tag/v2.0.0`; `gt api -i` on a missing resource exits 1 and prints the status block and `Error: ... (HTTP 404 GET ...)` on stderr; `gt auth status --json host,user,active,credential_available,verified` prints an array whose `host` is a full URL (`https://host`) while the repo string carries a bare host. Not observed (no forge writes, no logged-out account on the host): a label `DELETE` by id, a label `POST` of an existing name, and `gt auth status` with no account.
- If a probe of the not-observed behaviours (the implementer's read-only `gt api` GETs plus the stub-PATH test) shows the label-create "already exists" failure carries neither the text `already exists` nor an `HTTP 409`/`HTTP 422` in the thrown message, then stop and record the observed failure in the PR instead of widening the tolerance regex to a bare status number.
- If `DELETE repos/{slug}/issues/N/labels/{id}` cannot be verified (no write access on the implementer's host), then ship it as REST by id, state in the PR body that the call is unverified against a live server, and keep the fixture-pinned argv test; never fall back to a `gt issue edit --remove-label` porcelain call unless the owner approves (design: that exception exists only if the server rejects the REST form).
- If `gt auth status --json` on a logged-out host does not exit 0 with an empty array or a `credential_available: false` entry (the help says `--json` exits 0 either way and the plain form exits 4), then `probeGt` treats a non-zero exit, an unparseable stdout and a missing host entry identically as "not logged in" and stop adding branches.
- If `gt api -i` ever omits the `HTTP <code>` text from a failure, then abort and return blocked: `dependencies.ts` 404/410 detection (`isUnavailable`) would silently stop matching; do not widen `isUnavailable` to a bare number (its comment forbids it).
- If the build's second run leaves a diff in a dist tree, then revert hand edits in generated trees and fix the source; never commit a hand-edited dist file.
- If any file outside Touch-Paths must change for the scoped `git grep -w tea` (T9) to reach zero, then stop and record a Scope Amendment line instead of editing it silently.
- If ADR-066 exists on `origin/main` or in an open PR when the implementer starts, then take the next free number and rename it in the four places listed in the ADR-number decision, rather than reusing 066.
- If free memory is below 2.5 GB or the 1-minute load divided by `nproc` is above 2.0 before a test or build, then wait 60 s and re-check, up to 30 min, and abort as blocked naming the floor.
- If `scripts/lib/build/facts.ts` counters (check counts) move, then re-derive the live value with its parser at implement time; never freeze a literal in the PR.

## Task Breakdown
- [ ] **T0 TDD Baseline Verification**: run the scoped baseline `bun test scripts/lib/forge-adapter/ scripts/lib/forge-doctor.test.ts scripts/stack-repair.test.ts scripts/verify.forge-adapter-routing.test.ts` through `with-test-lock` (never the full suite). — **AC**: pass and fail counts are quoted in the completion evidence and the same files run green on `origin/main` before any edit.
- [ ] **T1 gt-cli.ts and its tests (tests first)**: create `scripts/lib/forge-adapter/gt-cli.ts` and `gt-cli.test.ts` exporting `runGt(args)`, `runGtText(args)`, `runGtApi(method, endpoint, body?)` (argv `['api','-i','-X',method,endpoint]` plus `['--input','-']` and spawn option `input: JSON.stringify(body)` only when a body is given; returns `{ body, headers }` with `headers` = stderr), `runGtApiJson`, `probeGt(host?)`, and `resetGtIdentityCache()` (test seam). One internal `spawnGt` holds the single `spawnSync('gt'`; `runGt` and `runGtApi` call an identity gate that runs `gt --version` once per process and throws a message naming Graphite unless the output contains `gitea.com/gitea/cli`; only a pass is memoized. A non-zero exit throws `stderr.trim()` plus `stdout.trim()`; no 2xx status parsing and no "exit 0 on 4xx" check (`gt api` exits 1 on non-2xx). Delete `tea-cli.ts` and `tea-cli.test.ts`. — **AC**: `bun test scripts/lib/forge-adapter/gt-cli.test.ts` passes and asserts (a) the exact spawn argv and `{ encoding, maxBuffer: FORGE_CLI_MAX_BUFFER }` options for a no-body call, (b) `runGtApi('POST', ep, {a:1})` passes `--input -` with `input === '{"a":1}'` and never `-d`, (c) the fixture 404 stderr (`fixtures/gt/api-404.stderr.txt`) yields a message matching `/\bHTTP\s*404\b/`, so `isUnavailable` is true, (d) ENOBUFS still throws the overflow message, (e) a `gt --version` without `gitea.com/gitea/cli` makes the next `runGtApi` throw before any request is spawned (spawn mock saw only the version call), (f) a passing identity check is memoized (one `--version` spawn across two calls) and a failing one is not; the tests fail before the module exists (red first); `grep -rn "spawnSync('gt'" scripts --include=*.ts` lists only `gt-cli.ts`.
- [ ] **T2 Fixtures**: add `fixtures/gt/` files `version-gitea.txt` (the two lines observed from gt 2.0.0), `version-graphite.synthetic.txt` (hand-written, the name says so), `auth-status.json` (one entry, placeholder host `https://forge.example.test`, user `ci-user`), `auth-status-empty.json` (`[]`), `api-404.stderr.txt` (the observed status block and `Error:` line with a placeholder host). — **AC**: each file is referenced by at least one test; `grep -ril -E "token|authorization|bearer" fixtures/gt` prints nothing and the implementer confirms no file names the real instance host used for capture (that host is deliberately not written here); the PR body lists the files and says which were captured from gt 2.0.0 and which are synthetic.
- [ ] **T3 probeGt, forge-doctor and authStatus**: `probeGt(host?)` returns `{ ok: true } | { ok: false, detail }` for: binary missing (ENOENT, detail says to install Gitea's CLI from gitea.com/gitea/cli), `gt --version` lacking `gitea.com/gitea/cli` (detail names the Graphite clash), `gt auth status --json ...` non-zero, unparseable or holding no active entry with `credential_available: true`, and a known `host` absent from the entries (detail: `gt auth login --host URL`). Host comparison normalizes the repo's bare host and each entry's `https://host` URL (strip scheme and trailing slash, lower-case). `forge-doctor.ts` (gitea branch) and `GiteaForgeAdapter.authStatus()` both call it and their private message text is deleted. — **AC**: `bun test scripts/lib/forge-doctor.test.ts scripts/lib/forge-adapter/gt-cli.test.ts scripts/lib/forge-adapter/gitea.test.ts` covers missing, Graphite, logged-out, wrong-host and logged-in for BOTH call sites, including a bare repo host against a `https://` entry host; `grep -n "logins" scripts/lib/forge-doctor.ts scripts/lib/forge-adapter/gitea.ts` prints nothing; `grep -rn "gitea.com/gitea/cli" scripts --include=*.ts` outside `*.test.ts` lists only `gt-cli.ts`.
- [ ] **T4 gitea.ts port to REST (tests first)**: replace every `runTea*` use per the call-by-call table; extract one `listRest<T>` paging helper (X-Total-Count, empty-page-before-total is an error, bounded pages) used by `issueList` and `listPrsRest`; `issueEdit` PATCHes `{title, body}`; comments POST `{body}`; `ensureLabel` POSTs `{name, color: '#1d76db'}`; `labelAdd` ensures, resolves ids with `labelIds()` and POSTs `{labels: ids}`, keeping create-before-add order; `labelRemove` resolves ids and DELETEs each; no-state `prList` reads open PRs through `listPrsRest`; delete the symbols listed under "Deleted rather than renamed"; rewrite the comments that cite `tea` limitations. — **AC**: `bun test scripts/lib/forge-adapter/gitea.test.ts scripts/lib/forge-adapter/dependencies.test.ts scripts/lib/forge-adapter/claim.test.ts` passes, with argv-and-body-pinned tests for `issueList` (endpoint `type=issues`, state, page and limit; paging until `X-Total-Count`), `issueEdit`, `issueComment`, `prComment`, `labelAdd` for an issue and a PR (ensure, then ids, then POST, in that order), `labelRemove` (ids, one DELETE per label), the already-exists tolerance, and a missing-label error from `labelIds`; `grep -n -w -i "tea" scripts/lib/forge-adapter/gitea.ts` prints nothing and `grep -n -E "listTeaPages|PR_LIST_FIELDS|ISSUE_LIST_FIELDS|TeaPrRow|TeaIssueRow|mapPr\b" scripts/lib/forge-adapter/gitea.ts` prints nothing.
- [ ] **T5 merge-settings, pr-landing, index, spawn**: swap imports to `runGtApiJson`; `index.ts` re-exports `runGt` and `runGtText` (drop `runTeaJson`); fix the `spawn.ts` comment; update the `dependencies.test.ts` spy target and wording. — **AC**: `bun test scripts/lib/forge-adapter/pr-landing.test.ts scripts/lib/forge-adapter/dependencies.test.ts` passes unchanged except the spy target; `grep -n -w -i tea scripts/lib/forge-adapter/merge-settings.ts scripts/lib/forge-adapter/pr-landing.ts scripts/lib/forge-adapter/index.ts scripts/lib/forge-adapter/spawn.ts scripts/lib/forge-adapter/dependencies.test.ts` prints nothing.
- [ ] **T6 stack-repair**: the Gitea `retargetCommands` strings become `gt api -X PATCH repos/<slug>/pulls/<n> --input -` (body shown as `{"base":"<b>"}`) and `gt api repos/<slug>/pulls/<n> (compare .base.ref)`; update the `changeGiteaPrBase` doc comment; leave the unrelated `gitFetch` dash guard untouched. — **AC**: `bun test scripts/stack-repair.test.ts` passes with the Gitea parity block asserting the new argv (`['api','-i','-X','PATCH','repos/owner/repo/pulls/2403','--input','-']`, stdin `{"base":"main"}`) and a 422 failure still reporting `HTTP 422`; `grep -n -w -i tea scripts/stack-repair.ts scripts/stack-repair.test.ts` prints nothing.
- [ ] **T7 V-FORGE-01 routing check**: `CliName` is `'gh' | 'gt' | 'glab'` with the allowlist pointing at `gt-cli.ts`; the `existsSync` skip is removed so a missing allowlist file is a violation; a bare `spawnSync('tea'` anywhere is always a violation (no allowlist). `scripts/verify.forge-adapter-routing.test.ts` covers each. — **AC**: `bun test scripts/verify.forge-adapter-routing.test.ts` passes with cases for a bare gt spawn flagged with `(gt)`, `gt-cli.ts` allowed, a bare `tea` spawn flagged with `(tea)` even inside a file named `tea-cli.ts`, a missing allowlist file reported, and gh and glab cases unchanged; `bun run scripts/verify.ts` reports V-FORGE-01 ok.
- [ ] **T8 Docs and ADR carry**: edit the files under Touch-Paths "Docs and templates": README row (`gt`, `gt auth login --host URL`, https://gitea.com/gitea/cli link, one-line Graphite warning), the five `src/references` sentences (config-template also states `forge_cli` is not a config key and is ignored), `.claude/CLAUDE.md`, ADR-027 dated amendment (names #1519 and ADR-066; backend and capability tables show `gt`; frontmatter `summary` and `last_updated` updated), the research note `status: superseded` with a pointer, then run the implementer carry-step for `.blackhole/staged/1519/` (ADR-066, decisions INDEX row, analysis note, plan) and `bun run scripts/generate-doc-index.ts --write`. Run `bun run build` twice. — **AC**: the second `bun run build` leaves `git status --porcelain` identical to the first run's; `bun run verify` exits 0; `bun run scripts/generate-doc-index.ts --check` exits 0; each edited or new INDEX row equals its file's `type`/`status`/`review_trigger` and `summary` character for character; `ls documentation/decisions | grep -c "^ADR-066-"` is 1 (or the renumbered ADR when 066 was taken).
- [ ] **T9 Sweep to zero**: scope `git grep -n -w tea -- . ':!CHANGELOG.md' ':!.github/releases' ':!.blackhole' ':!documentation'`, plus inside `documentation/` only `decisions/ADR-027-forge-adapter-interface.md`, `decisions/ADR-066-*`, `investigations/research-gitea-gt-2-cli-for-forge-adapter.md`. Exemptions: `CHANGELOG.md`, `.github/releases/**`, `.blackhole/**`, and all other `documentation/**` (historical plans, audits, investigations, milestones, other ADRs such as ADR-053, and the INDEX rows that summarize them). — **AC**: the scoped command prints no line; ADR-027's backend table and capability table contain no `tea` cell and the amendment/ADR-066 mention `tea` only in sentences that say it was replaced; `git ls-files | grep -E "(^|/)tea-cli"` prints nothing (generated copies included); `ls scripts/lib/forge-adapter | grep -c tea` is 0.
- [ ] **T10 Offline proof for "only gt on PATH"**: `scripts/lib/forge-adapter/gt-stub-path.test.ts` builds a temp directory holding only a stub `gt` script (prints the Gitea `--version` fixture, the `auth status --json` fixture, and canned `api` JSON), points PATH at it alone, resets the identity cache, runs `createForgeAdapter({ forge: 'gitea', repo: 'forge.example.test/owner/repo' })` and executes `prCreate` and `prComment`. — **AC**: `bun test scripts/lib/forge-adapter/gt-stub-path.test.ts` passes; the stub records its argv and stdin and the test asserts `POST repos/owner/repo/pulls` with the JSON body on stdin and `POST repos/owner/repo/issues/N/comments`; a second case with the Graphite stub makes `prCreate` throw before any `api` call; the PATH has no `tea`, so a `tea` spawn would fail the test.
- [ ] **T11 Verify Integrity**: run the scoped tests from T1 to T7 and T10 one command at a time through `with-test-lock`, then `bun run build` twice and `bun run verify`. Never the full `bun test`. — **AC**: every command's exit status and pass counts are quoted in the completion evidence; the second build produces no diff; MemAvailable and load were read before each command.

Never freeze a `scripts/lib/build/facts.ts` or `content-gate-facts.ts` value as a literal number pair (issue #769): if check or doc counts move, re-derive the live value with its parser at implement time and declare `count + delta`.

## Sprint Contract
Per-task acceptance criteria above are binding; the sprint is done when:
1. `scripts/lib/forge-adapter/gt-cli.ts` is the only `spawnSync('gt'` site, `tea-cli.ts` is gone from source and generated trees, and V-FORGE-01 bans `tea` and no longer skips a missing allowlist (T1, T7).
2. Every Gitea adapter call goes through `gt api` REST with bodies on stdin; the tea quirk mappers are deleted (T4).
3. Doctor and `authStatus` reject a missing, Graphite, logged-out or wrong-host `gt` from one shared probe, and the spawn site itself refuses a Graphite `gt` before any request (T1, T3).
4. A stub-`gt`-only PATH opens a PR and comments on it (T10).
5. The scoped `git grep -w tea` sweep is empty (T9); ADR-066 and the ADR-027 amendment landed (T8).
6. `bun run build` twice leaves no diff and `bun run verify` exits 0 (T11).
Blanket "all tests pass" applies only to tasks with no narrower AC (none here).

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS (`plan-quality-gate.ts --repo-root`) |
| `critical_files_exist` | PASS (`plan-quality-gate.ts --repo-root`) |
| `mitigation_concrete` | PASS (`plan-quality-gate.ts --repo-root`) |
| `touch_paths_ssot_gap` | PASS (`findTouchPathSsotGaps` returned no gap) |
| `ac_sweep_conflict` | PASS (T9's sweep and ADR-027/ADR-066's historical `tea` mentions are carved out by the stated exemption) |
| `ac_sweep_scope` | PASS (T9 states scope path and exemption clause) |
