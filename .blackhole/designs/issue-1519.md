---
type: design
status: proposed
issue: 1519
created: 2026-11-29
---

# Design: Gitea backend from `tea` to `gt` 2.0 (#1519)

## Concept card

1. Replace `tea` with `gt` behind the one spawn site. `gt` is used only as a transport (`gt --version`, `gt auth status`, `gt api`), and every Gitea read and write goes through the REST v1 API, whose JSON the adapter already maps.
2. A Graphite `gt` is refused at the spawn site before any call that carries a token or a body. Bodies travel on stdin, never in argv. V-FORGE-01 bans `tea` outright.
3. New ADR-066, which amends ADR-027's Gitea rows. `forge_cli` does not exist in blackhole, so nothing changes there. The `git grep -w tea` gate excludes history (CHANGELOG, releases, plans, investigations).

## Problem and owner intent

`tea` was archived by Gitea on 2026-10-29 in favour of `gt`. The owner's issue text, which is binding (no comments exist):

> **Decision: migrate to `gt` and drop `tea`.** No fallback, no second spawn site: `gt` replaces `tea` everywhere in the adapter.

> **Detection:** Graphite also ships a binary named `gt`. Accept it only when `gt --version` prints `gitea.com/gitea/cli`.

> `gt api` exits 1 on any non-2xx, so the HTTP-code parsing in `runTeaApi` becomes unnecessary.

Acceptance: adapter tests pass on `gt`; forge-doctor rejects a missing, Graphite or logged-out `gt`; a Gitea campaign with only `gt` on PATH opens and comments on a PR; `git grep -w tea` is clean outside the CHANGELOG; AI/mercure's config template can switch `forge_cli` to `"gt"`.

## Constraints from the repo

| # | Fact | Where |
|---|------|-------|
| C1 | The only `tea` spawn is `runTea`. `runTeaApi` passes the body in argv (`-d JSON`) and parses `HTTP/.. NNN` from stderr. | `scripts/lib/forge-adapter/tea-cli.ts:7-10`, `:42-54` |
| C2 | Most of the adapter is already REST. PR list, PR create, PR base change, claim read and assignees, viewer login and CI status all go through `runTeaApiJson` and are mapped by `GiteaApiPrRow`/`mapGiteaApiPr`. | `gitea.ts:123-131`, `:309-330`, `:430-431`, `:476-488`, `:500-512` |
| C3 | Only these remain porcelain: the issue list (`listTeaPages` plus tea's all-strings quirk mappers), issue and PR comments, label add, remove and create, and the auth probe. | `gitea.ts:133-168`, `:203-222`, `:229-256`, `:301`, `:435`, `:438-462` |
| C4 | The auth probe is duplicated between the adapter and doctor. | `gitea.ts:229-256` vs `forge-doctor.ts:29-40` |
| C5 | V-FORGE-01 is a per-CLI allowlist that **silently skips a CLI whose allowlist file is missing** (`if (!fs.existsSync(allow)) continue`). If `tea-cli.ts` is deleted without editing the check, both `tea` and `gt` spawns become unpoliced. | `scripts/checks/forge-adapter-routing.check.ts:23-37` |
| C6 | stack-repair only prints `tea api` command strings. | `scripts/stack-repair.ts:121-128` |
| C7 | `forge_cli` exists nowhere in blackhole. The CLI follows from `forge: 'github' \| 'gitea' \| 'gitlab'`. The config has no unknown-key validation, so a consumer's `forge_cli` key is ignored. | `types.ts:2`, `src/references/config-template.md:37` |
| C8 | Docs that name `tea` as live behaviour: README auth table, config-template, forge-sync, ADR-027 CLI and capability tables. | `README.md:63`, `config-template.md:37`, `forge-sync.md:448`, `ADR-027:56`, `:174-183` |
| C9 | The research note's "stay on tea" verdict (status `current`) is superseded by the issue's 2026-11-25 verification. | `documentation/investigations/research-gitea-gt-2-cli-for-forge-adapter.md:1-8` |
| C10 | `gt` (and `tea`) are absent on this host, so no `gt` output was observed in this design pass. | `command -v gt` empty |
| C11 | Generated skill and reference trees are build output. Edit `src/` and `scripts/` only, then run `bun run build` twice with no diff. | analysis evidence |

## Options

### Option A: literal port, porcelain for porcelain (the issue's capability table)

Each `tea` porcelain call becomes its `gt` row: `--json FIELDS` lists, `--body`, repeated `--add-label`/`--remove-label`, `gt label create` and `-R OWNER/REPO`. `runTeaApi*` becomes `runGtApi*` with stdin.

- Consequences, positive: it follows the issue's table row by row, and each row is "verified" by the issue author. Label add and remove by **name** are handled by `gt`, so there is no ID lookup.
- Consequences, negative: the issue-list mappers must be rewritten against `gt`'s JSON shape, which nobody in the repo has observed (C10). The research note documented it from man pages only. The adapter would then depend on two output contracts (gt porcelain JSON and Gitea REST JSON). Pagination of `gt issue list` (`--page`, clamping) is unknown. Comment bodies stay in argv, so they are visible in `ps` and capped by ARG_MAX.

### Option B (recommended): `gt` as transport, REST for every data operation

`gt-cli.ts` exports `runGt` (the sole spawn), `runGtApi`/`runGtApiJson` (`gt api -i -X M EP [--input -]`, body on stdin via `spawnSync({ input })`, with no HTTP-code regex because `gt api` exits 1 on non-2xx) and `probeGt(host)`. Each porcelain call in C3 moves to the Gitea v1 endpoint it wraps:

| Today (porcelain) | Becomes (REST through `gt api`) |
|---|---|
| `tea issues list` + `listTeaPages` | `GET repos/{o}/{r}/issues?type=issues&state=S&page=P&limit=N`, paged on `X-Total-Count` exactly like `listPrsRest` |
| `tea issue/pull comment --content` | `POST repos/{o}/{r}/issues/N/comments {body}` (PRs share the issue index) |
| `tea labels create` | `POST repos/{o}/{r}/labels {name,color}`, with 409/422 "already exists" tolerated |
| `--add-labels` / `--remove-labels` | `POST repos/{o}/{r}/issues/N/labels {labels:[...]}` / `DELETE .../labels/{id}` |
| `tea logins` | `probeGt`: `gt --version` identity, then `gt auth status` for the repo host |

- Consequences, positive: one output contract, the server's REST schema, which the adapter already maps for PRs (C2). The tea quirk mappers (`gitea.ts:145-168`, `ISSUE_LIST_FIELDS`, `PR_LIST_FIELDS`, `listTeaPages`) are deleted, not rewritten. That removes the main risk of the migration (C10) and the class of bugs behind #1240 and #1292. The adapter stops depending on a 2.0 CLI's porcelain flags and output churn. Every body goes on stdin. The `gt` surface the tests must mock shrinks to three commands.
- Consequences, negative: a larger diff in `gitea.ts` than A for the porcelain rows. Removing a label may need a name-to-ID lookup (`GET repos/{o}/{r}/labels`) if the server's DELETE does not accept names, which is one extra call per remove. The issue's verified porcelain rows (comment, label, list) go unused. `gt run logs` and `gt pr checks` stay out of scope either way.

### Option C: keep `tea` with a `gt` fallback, or do nothing

- Consequences: two spawn sites and two auth stories. It contradicts the owner's "No fallback, no second spawn site" and leaves the adapter on an archived CLI. **Rejected by the owner ruling.** It is listed only for completeness.

### Strongest case for A before dismissing it

The owner wrote and verified A's table himself against Gitea 1.28. Porcelain resolves label **names** natively, so A needs no ID lookup. It touches fewer lines, and it makes `gt`, a maintained first-party client, absorb future REST changes for us. If `gt`'s JSON turns out stable and complete, B adds plumbing that `gt` already provides.

Why B still wins: the adapter's existing bugs came from CLI output shape, not from REST. Half the adapter already left porcelain for REST because `tea pulls list` lacked fields (`gitea.ts:308-313`). B finishes that move instead of making the adapter bet a second time on a six-week-old CLI's JSON. B also still satisfies the owner's decision literally: `gt` replaces `tea` everywhere, through one spawn site, with no fallback. If the label-by-name DELETE turns out to need IDs, the one porcelain call `gt pr/issue edit --remove-label` can stay as a narrow exception without changing the design.

## Recommendation

Option B. Confidence: **medium-high**. Only the REST label endpoints and the exact `gt auth status` output need a check. Reversibility: **easy**. It sits behind the `ForgeAdapter` seam, and the `gitea.test.ts` contract tests stay the arbiter.

Security controls (route `security_review_required`):

1. **Identity gate at the spawn site, not in doctor only.** `runGt` checks once per process (memoized) that `gt --version` contains `gitea.com/gitea/cli` before the first real call, and throws a clear "Graphite gt on PATH" error otherwise. A doctor-only check leaves every later call able to send a token-bearing request to the wrong binary.
2. Bodies only on stdin (`--input -`). `giteaApiSlug` and integer interpolation stay the only inputs to endpoint strings. `gt api` refusing non-`/api/v1` URLs is a second line of defence.
3. V-FORGE-01: `CliName` becomes `gh | gt | glab` with allowlist `gt-cli.ts`, and `tea` is banned with no allowlist. Remove the silent `existsSync` skip (C5) so a missing allowlist file is itself a violation.
4. `probeGt` is the one shared probe. `GiteaForgeAdapter.authStatus` and `checkForgeAuthSync('gitea')` both call it, which removes the C4 duplicate. It keeps ADR-027's host guard: logged in to *a* host is not logged in to *the repo's* host.

Plan shape (for x-planner, not binding):

1. Capture real `gt api` fixtures and `gt --version` / `gt auth status` output from a workstation with `gt` (owner-held, see Q1).
2. Write failing tests in `gt-cli.test.ts`, `forge-doctor.test.ts` (ENOENT, Graphite, logged-out, wrong host) and `gitea.test.ts`.
3. Port.
4. Update the V-FORGE-01 check and its test.
5. Update the docs (C8) and the research note's status.
6. Rebuild twice.

Scoped verification is one test file at a time plus `bun run verify`.

## `forge_cli` and the grep gate (planner rulings proposed here)

- **`forge_cli`:** no key is added (YAGNI). The CLI is implied by `forge: gitea` (C7), and since unknown keys are ignored, AI/mercure's template can set `"forge_cli": "gt"` today with no effect and no error. The fourth acceptance bullet is satisfied by documenting that in config-template. The issue's "validator rejects `tea`" clause has no validator to change, so it is dropped with that note on the PR.
- **`git grep -w tea` scope:** clean in `scripts/`, `src/`, `README.md`, `.claude/`, `.cursor/rules/`, live ADR tables (ADR-027 rows amended with a pointer to ADR-066) and generated trees (via the rebuild). Excluded as history: `CHANGELOG*`, `.github/releases/**`, `documentation/plans/**`, `documentation/investigations/**`, the ADR-053 body, and `documentation/decisions/INDEX.md` summaries of past ADRs. The research note gets `status: superseded` plus a pointer to ADR-066, and its `documentation/INDEX.md` row is mirrored verbatim.

## Story Impact

None. Blackhole has no user-story catalog (`documentation/` has no `user-stories/`). This is a backend transport swap with no change in campaign behaviour. No monorepo `US-*` story is touched.

## ADR needed

Yes. **ADR-066** is the next free number: the highest on `origin/main` is ADR-065, and no open PR adds a new ADR file. ADR-062 is an unexplained gap and should not be reused. It is not claimed here. It covers "Gitea backend on `gt` as a REST transport", amends ADR-027 `:56` and `:178-183`, and supersedes the research note's verdict.

## Open questions for the owner (only ones that change the work)

1. **Fixtures:** can you run `gt --version`, `gt auth status` (logged in and logged out) and one `gt api -i repos/{o}/{r}/issues?limit=1` on a workstation and paste the output? `gt` is on no agent host. Without it, step 1 of the plan is blocked and the tests rest on assumed output. This answer determines whether the plan starts with a capture step or an install step.
2. **Option B over A:** do you accept that most of your verified porcelain rows go unused in favour of REST through `gt api`? The trade is a single output contract against following your table literally.

## Relayed owner request: outside #1519, filed separately

> more globally, it should be about all campaign, not only this one, that's weird how you miss it, maybe blackhole plugin should be better aware

This reads as the 2026-11-29 ruling (monorepo `memory/decisions.md`): no concurrency cap in campaigns, dependencies alone cut waves, and the only machine protection is a 2.5 GB memory floor. Today that ruling reaches workers only through per-run task text. The plugin still contradicts it:

- `scripts/lib/campaign-status/budget.ts:17`: `DEFAULT_PARALLEL_MAX = 4` caps every campaign. The literal `?? 4` is repeated at `dashboard.ts:241` and `overview.ts:115`.
- `scripts/lib/resource-gate.ts:4-6`: the memory gate reads Linux `/proc` only and fails open (`unavailable`) on macOS, which is where the Mac mini runs campaigns. The 2.5 GB default (`:26`) is therefore never enforced there.

This does not change #1519's design. It is returned as a new issue to file.
