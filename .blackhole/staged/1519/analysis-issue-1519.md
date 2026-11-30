---
type: analysis
summary: "Pre-plan analysis for issue 1519: maps every tea call site in the Gitea adapter, doctor, stack-repair and the V-FORGE-01 check against gt 2.0.0 behaviour observed read-only (version text, api error shape, auth status json), and shows the porcelain rows that REST can replace"
status: current
review_trigger: "on gt minor release or forge adapter change"
created: 2026-11-30
last_updated: 2026-11-30
issue: 1519
confidence: 80
computed_at_revision: 1
---

# Analysis: Issue #1519, Gitea backend from tea to gt 2.0

Base commit 891bfeaaa (origin/main, 2026-11-30). Evidence only; the design decision is ADR-066. Authored by the planner from the live tree and a read-only probe of an installed gt 2.0.0, because no investigator analysis note existed for this issue. Nothing was written to a forge.

## Conventions Catalog

| Pattern | Source | Usage |
|---|---|---|
| One `*-cli.ts` per forge CLI owns `spawnSync`; V-FORGE-01 forbids a bare spawn elsewhere and silently skips a CLI whose allowlist file is missing | `scripts/checks/forge-adapter-routing.check.ts` (`CLI_ALLOWLIST`, the `existsSync` continue) | 3 CLIs |
| Spawn result normalized and ENOBUFS thrown in one helper | `scripts/lib/forge-adapter/spawn.ts` `toForgeSpawnResult` | all three CLI files |
| REST row types and mappers already exist for pulls and issues | `scripts/lib/forge-adapter/gitea.ts` `GiteaApiPrRow`, `mapGiteaApiPr`, `mapIssue` (reads `updated_at`, `assignees[].login`) | issue create, PR list, PR view, claims |
| `X-Total-Count` read from the stderr header block of `tea api -i` | `gitea.ts` `totalCount`, `listPrsRest` | 1 paging loop, reusable for issues |
| Tests spy on the CLI module namespace and pin argv | `gitea.test.ts`, `dependencies.test.ts`, `forge-doctor.test.ts`, `stack-repair.test.ts` | 4 test files |
| Root and decisions INDEX rows mirror frontmatter; root INDEX is generated | `scripts/generate-doc-index.ts`, ADR-031 | every doc write |

## Findings

1. **tea call sites.** Spawn site `scripts/lib/forge-adapter/tea-cli.ts` (`runTea`, `runTeaJson`, `runTeaText`, `runTeaApi`, `runTeaApiJson`). Importers: `gitea.ts`, `merge-settings.ts`, `pr-landing.ts`, `index.ts` (re-export), `forge-doctor.ts` (`tea logins`), `stack-repair.ts` (command strings only, `changeGiteaPrBase` does the call). Tests that spy on it: `gitea.test.ts`, `dependencies.test.ts`, `forge-doctor.test.ts`, `stack-repair.test.ts`, `tea-cli.test.ts`.
2. **Already REST.** PR list with a state, PR create, view, files, checks, viewer login, issue create, claim reads, dependencies, base change. Still porcelain: issue list (`--fields`, `--page`, all-strings mappers), issue edit, issue and PR comment, label create, add, remove, and the auth probe.
3. **Duplicate probe.** `GiteaForgeAdapter.authStatus()` and the gitea branch of `forge-doctor.ts` both run `tea logins` and build the same missing, non-zero and not-logged-in messages.
4. **Generated trees.** `scripts/**` compiles into `plugins/blackhole-claude/scripts/**` and `src/references/**` into the root `references/`, `skills/`, `.claude`, `.cursor`, `codex-skills`, `.agents/build` and `plugins/*` trees; a `git grep -w tea` over the live tree finds each doc sentence once per tree plus the source.
5. **Live docs naming tea.** `README.md` forge row, `src/references/{config-template,forge-sync,merge-gate,opportunistic-fix,status-page}.md` (one sentence each), `.claude/CLAUDE.md`, ADR-027 (nine hits including the backend and capability tables), the research note (status current, verdict "stay on tea"). Historical hits (plans, milestones, ADR-053, `.github/releases`, CHANGELOG) are record, not live behaviour.
6. **forge_cli does not exist.** `git grep forge_cli` finds no match in this repo; config has no unknown-key validation, so a consumer's key is ignored.

## gt 2.0.0 observed behaviour (read-only probe, no forge write)

| Probe | Observation |
|---|---|
| `gt --version` | `gt version 2.0.0 (2026-11-18)` then `https://gitea.com/gitea/cli/releases/tag/v2.0.0`, so the identity string `gitea.com/gitea/cli` is present |
| `gt api -i <missing repo>` | exit 1; stderr holds `HTTP/1.1 404 Not Found`, the response headers, then `Error: not found (HTTP 404 GET /api/v1/...)`; the JSON error body is on stdout |
| `gt auth status --json host,user,active,credential_available,verified` | exit 0, an array of entries; `host` is a full URL with scheme |
| `gt auth status` (plain, help text) | exit 4 when there is no account or a credential is missing; `--json` exits 0 either way |
| `gt api` flags | `-i` status and headers to stderr, `--input -` reads the body from stdin, `-X` method, `--dry-run` |
| Instance selection | cwd git remote, `--host`, `GITEA_CLI_HOST`, `default_host`, or the only account |

Not observed: a label DELETE by id and a label POST of an existing name (both writes), and `auth status` with no account.

## Architecture Coherence

- The adapter seam (`ForgeAdapter`) is unchanged by the migration; the contract tests in `gitea.test.ts` stay the arbiter.
- V-FORGE-01's silent skip of a missing allowlist file would leave both `tea` and `gt` spawns unpoliced the moment `tea-cli.ts` is deleted without editing the check; the plan removes the skip.
- A doctor-only Graphite check cannot protect later calls; the identity gate belongs at the spawn site.
- Cross-Cutting Heuristic (ADR-012 E3): Breadth no (one spawn site), Enforcement stakes yes (a wrong binary receives request paths and bodies), Foreclosure no. Score 1 of 3, so no Active Constraints bullet is staged.

## Risks

- ADR-066 is also reserved by the staged plan of issue 1392; whichever PR lands second renumbers.
- Label removal by id and the already-exists tolerance for label create are unverified against a live server.
