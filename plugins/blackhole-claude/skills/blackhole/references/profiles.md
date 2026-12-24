# Campaign profiles and data boundary

`profile` in `.blackhole/config.json` picks a set of defaults for a repository. `boundary` names who may
touch its data. Readers: `readProfile` and `readBoundary` (`scripts/lib/profile.ts`); schema:
`schemas/config-profile.json`. A config with neither key behaves as before.

## Profiles

| Key set | `perso` | `pro` | `hybride` | `custom` or absent |
|---------|---------|-------|-----------|--------------------|
| `parallel_max` | `4` | `2` | `2` | not set |
| `wave_scheduling.max_open_agent_prs` | `6` | `3` | as its domain | not set |
| `orchestrator_session.granularity` | `batch` | `single` | as its domain | not set |
| `autonomy.design_autonomy` | `true` | `false` | as its domain | not set |
| `autonomy.plan_critic` | `true` | `true` | `true` | not set |
| `decisions.resolve` | not set | `ask-user` | as its domain | not set |
| `release.version_bump` | not set | `at-cut` | as its domain | not set |

The launch gate still asks the Release contract question when only a profile set `release.version_bump`.

`hybride` is for a machine that holds personal and work campaigns: it takes the defaults of
`boundary.domain`, runs at most 2 workers per campaign, and requires a complete `boundary`.

A profile never sets `merge_mode`, `repo`, `target_branch` or `forge`, and no profile weakens a gate:
review, security, tests, CI, the merge gate and the owner gates run the same under all of them.

## How defaults reach the config

`scripts/config-migrate.ts` (`launch-gate.md` § Config migration) writes the defaults into `config.json` at
each `run` or `catchup` start, because playbooks and scripts read that file directly.

- A key already in the file always wins. Only an absent key gets the default. The bootstrap template writes
  `parallel_max` and `autonomy.design_autonomy`, so delete them to take the value of the profile. The doctor and the
  status page name every key that keeps another value.
- `profile_applied` records what the profile wrote. Do not edit it.
- Change a value the profile wrote, or answer the Release contract question, and it is yours from then on.
- Switch the profile and only values it wrote are replaced. Remove the profile, or set `custom`, and they are removed.
- Delete a key the profile sets and it comes back at the next start. Set the value you want instead.

`D-PROFILE-01` (`scripts/doctor.ts`) warns when defaults are not written yet.

## Boundary

```json
{
  "profile": "hybride",
  "boundary": {
    "domain": "pro",
    "forge_hosts": ["code.work.example"],
    "forge_accounts": ["work-login"],
    "ai_accounts": ["work"]
  }
}
```

| Key | Meaning |
|-----|---------|
| `domain` | `perso` or `pro`. The `perso` and `pro` profiles name it themselves |
| `forge_hosts` | Every host a script may call for the campaign: that of the origin, fetch and push URLs alike, and the one in `repo`. No port allows every port; an entry with a port does not cover an SSH address of that host, so list the bare name for one. A private address (`10.20.30.40:3000`, `[fd00::10]`) or a self-hosted name is as valid as a public one |
| `forge_accounts` | Forge logins that may claim work. Only `claim.ts` and `profile.ts check` read the login: other writes are held by the host and by the credentials of the session |
| `ai_accounts` | Labels of `BLACKHOLE_ACCOUNT` that may work on the campaign. Set that variable per account; without it a session cannot be identified and is refused. The session states the label itself, so it catches a wrong start and proves no identity |

A declared list is enforced under every profile, an undeclared one restricts nothing, and `hybride`
requires all four keys. What cannot be read counts as outside.

| Where | What is refused |
|-------|-----------------|
| `doctor.ts` `D-BOUNDARY-01` (BLOCK) | A start from a wrong forge host or AI account. `D-CONFIG-01` blocks a campaign that has a queue and no `config.json`, since its boundary is unknown |
| Every script that calls the forge for a campaign, or sends its claims, state or recovered commits to a git remote (`guardForge`, `scripts/lib/boundary.ts`) | A forge host off the list, and a second campaign on another host in the same process. The checkout, the remote and the repository given on the command line count, not only those of the campaign directory. A host must be on the list of every campaign around the two: that of the main worktree and, for a submodule, that of its superproject |
| The scripts that take `--repo-root` and `--queue` (`guardCheckout`) | The same for every campaign the two belong to, that of the main worktree included, and one domain for all of them |
| `forge-scope.ts` | The same, a wrong AI account, every command but `issue list` and `issue create`, and an argument that names a host off the list (`-R`, `--repo`, `--hostname`, `--host`, an address) in any spelling. Without `forge_hosts` every command runs |
| `claim.ts` | A claim by a wrong forge login or AI account, read from the forge and not from `--user`. Every account may release, on a listed host |
| `wave-plan.ts` | A plan or batch check with a wrong host or AI account, or over campaigns of different domains, before anything is read from their queues or claims or written |
| `issues-per-pr.ts` | One table over campaigns of different domains |
| `worker-slots.ts` | Nothing refused: with `--campaign-dir` of a bounded campaign, the shared slot pool holds a hash instead of the repository name |
| `mercure-drift-issue.ts` | An issue on the plugin's own repository when its host is off the list, or `GH_HOST` or `GH_REPO` names another |

`gh` and `glab` do not read the host from the origin for every call, so `guardForge` also sets `GH_HOST`, `GITLAB_HOST` or,
for a Gitea token without a host or an origin `gt` cannot read, `GITEA_CLI_HOST` for the calls of its process. A variable you set yourself wins and must be on
the list, as must the host in `GH_REPO`, `GITLAB_REPO`, `GITLAB_HEAD_REPO`, `GITLAB_API_HOST`, `GITLAB_URL` and `GITEA_CLI_REPO`. `GITEA_SERVER_URL` needs no entry: `gt` reads it only as the
instance of `GITEA_TOKEN`, and a token of another instance than the campaign's is refused. Set it when the origin uses an SSH alias or an SSH-only host name, and list both names.

Each campaign keeps its own `.blackhole/`, so queues, ledgers and logs are separate per checkout. The boundary
covers what the plugin's scripts do; it is no sandbox, and a session that may edit `config.json` may edit the boundary. A linked worktree of a repository made
with `git init --separate-git-dir`, or whose main `.git` is a link to a directory of another name, finds its main checkout only when `core.worktree` names it: git records no other way back. A checkout whose
`.git` file is damaged, or names a git directory that is gone or shares another repository, is refused even when it declares no boundary, since that of its
main checkout is unknown: run `git worktree repair` in the main checkout. So is a campaign whose `config.json` or directory cannot be read, or whose `config.json` is a
link to nothing. The checkouts are found from the files on disk, so a campaign reached only through `GIT_DIR` or `GIT_COMMON_DIR` is not seen: do not set them for a session.
While `config.json` is unreadable, `run-context.ts` starts no forge CLI. A `git fetch` of the
code from the origin and the read of the plugin's own release tags are not checked. A script that takes a repository name and no campaign directory (such as `pr-update-branch.ts`,
`cancel-stale-queued-runs.ts`, `gh-budget.ts`), and the maintainer's release commands, call the host of their
environment, so set `GH_HOST` for the session when that is not `github.com`. An agent that calls a forge CLI itself, or reads a file by
its path, is held by the credentials and permissions of its session. Give each domain its own login and AI account.

## Commands

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/profile.ts show        # each profile value, the value in force and who set it
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/profile.ts check       # this session against the boundary, the forge login included
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/profile.ts separation --campaign-dir <perso>/.blackhole --campaign-dir <pro>/.blackhole
```

`separation` reports what a perso and a pro campaign of one machine share: a checkout, a worktree root, a
repository, an AI account, or a login on the same host. Exit `0` fine, `1` a problem was found, `2` usage error or
unreadable config.
<!-- GENERATED by scripts/build.ts from src/references/profiles.md — do not hand-edit -->
