---
type: adr
summary: "Gitea backend moves from the archived tea CLI to gt 2.0 used only as a transport over REST v1: gt-cli.ts is the sole spawn site, a per-process identity gate refuses the Graphite gt, bodies travel on stdin, tea is banned by V-FORGE-01; amends the Gitea rows of ADR-027"
status: accepted
review_trigger: "on gt major release, on a Gitea REST v1 break, or on adding a fourth forge backend"
created: 2026-11-29
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-027-forge-adapter-interface.md
  - documentation/investigations/research-gitea-gt-2-cli-for-forge-adapter.md
---

# ADR-066: Gitea backend on gt as a REST transport

## Status

Accepted - 2026-11-29, owner decision on issue #1519 (/blackhole decide round): concept approved, gt 2.0 as transport over REST v1, Graphite gt refused, this ADR amends ADR-027. ADR-027 stays accepted; its Gitea rows are amended, not superseded.

## Context

Gitea archived `tea` on 2026-10-29 in favour of `gt` (https://gitea.com/gitea/cli). The research in #1379 recommended staying on `tea` because `gt` 2.0 was six days old and its JSON shape was documented from manuals only; the 2026-11-25 verification in #1519 against Gitea 1.28.0+dev overturned that, and the owner chose to migrate with no fallback and no second spawn site.

Half of the adapter had already left porcelain for REST because `tea` output lacked fields (pull list, PR create, base change, claim reads, viewer login, CI status). What remained porcelain was the issue list with its all-strings quirk mappers, comments, label add, remove and create, and the auth probe. Graphite also ships a binary named `gt`, so a bare `gt` on PATH can be the wrong tool.

## Decision

1. `scripts/lib/forge-adapter/gt-cli.ts` is the only place that spawns `gt`. It exports `runGt`, `runGtText`, `runGtApi`, `runGtApiJson` and `probeGt`. `tea` is not spawned anywhere.
2. `gt` is a transport: every Gitea read and write the adapter makes is a call to the Gitea v1 REST endpoint through `gt api`, with the JSON body on stdin (`--input -`). `gt api` exits 1 on any non-2xx, so no HTTP-code parsing remains in the wrapper. Issue list, comments, label create, label add and label remove move from porcelain to their REST endpoints; label names are resolved to ids through the existing label listing.
3. Identity gate at the spawn site: the first call in a process runs `gt --version` and refuses to continue unless the output contains `gitea.com/gitea/cli`; only a pass is memoized. `probeGt(target)` reuses that check and then reads `gt auth status --json` for a login on the instance of point 7, and is the single probe behind forge-doctor and `GiteaForgeAdapter.authStatus`.
4. V-FORGE-01 allows `gh`, `gt` and `glab` spawns only in their `*-cli.ts` file, bans a `tea` spawn everywhere, and no longer skips a CLI whose allowlist file is missing.
5. No `forge_cli` config key is added: the CLI follows from `forge: gitea`, and unknown config keys are ignored.
6. Each workstation and CI runner logs in once with `gt auth login --host URL`; `gt` keeps its own config and never reads `tea`'s.
7. Every call for a repository tells `gt` which instance to use, through `GITEA_CLI_HOST` in the child's environment. The instance is the host in `config.repo` (`host/owner/name`), which also completes a `--repo-slug` without a host, else the host of the campaign checkout's `origin`, matched against the logins of `gt auth status`; an SSH origin matches on its hostname, because its port is not the web port, and only when one login has that hostname. `GITEA_CLI_HOST` or `GITEA_INSTANCE_URL` picks among several logins an SSH origin fits, or names the login when it fits none (an alias, or a host of its own for SSH). A named instance with no login is refused before the request: left to choose, `gt` takes its default host or its only login, which may hold another repository of the same name. With no host to go by (a local origin, or one on GitHub or GitLab) the choice stays with `gt`. A `GITEA_TOKEN` is only ever sent to the instance the environment names for it.

## Alternatives Considered

| Option | Why not |
|---|---|
| Literal port of the issue's porcelain table (`gt issue list --json`, `--body`, repeated `--add-label`) | Adds a second output contract (gt porcelain JSON) beside the REST JSON the adapter already maps, depends on flag and field names of a six-week-old CLI, and keeps comment bodies in argv. Its one advantage, label names resolved by the CLI, costs one listing call in the REST design |
| Keep `tea` with a `gt` fallback | Two spawn sites and two auth stories; contradicts the owner's no-fallback decision and leaves the adapter on an archived CLI |
| Doctor-only Graphite check | A later call could still send a request path and body to the wrong binary; the gate sits at the spawn site instead |

## Consequences

- One output contract (Gitea REST) for the whole Gitea backend; the `tea` quirk mappers, field lists and page walker are deleted, and the `gt` surface the tests mock is three commands.
- Bodies leave argv, so they are neither visible in `ps` nor bounded by ARG_MAX.
- Label removal needs one extra listing call per remove (name to id). This call is not exercised against a live server by the migration's own tests; the PR says so.
- `gt` is a hard prerequisite on every Gitea workstation and runner; doctor reports a missing, Graphite or logged-out `gt` before a campaign starts.
- `gt run logs` and `gt pr checks` stay unused until a consumer needs them.
