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
- Change a value the profile wrote and it is yours from then on.
- Switch the profile and only values it wrote are replaced. Remove the profile, or set `custom`, and they are removed.
- Delete a key the profile sets and it comes back at the next start. Set the value you want instead.

`D-PROFILE-01` (`scripts/doctor.ts`) warns when defaults are not written yet.

## Boundary

```json
{
  "profile": "hybride",
  "boundary": {
    "domain": "pro",
    "forge_hosts": ["forge.work.example"],
    "forge_accounts": ["work-login"],
    "ai_accounts": ["work"]
  }
}
```

| Key | Meaning |
|-----|---------|
| `domain` | `perso` or `pro`. The `perso` and `pro` profiles name it themselves |
| `forge_hosts` | Forge hosts as the origin prints them, fetch and push URLs alike, and the host in `repo`. No port allows every port. A private address (`10.20.30.40:3000`, `[fd00::10]`) or a self-hosted name is as valid as a public one |
| `forge_accounts` | Forge logins that may claim work |
| `ai_accounts` | Labels of `BLACKHOLE_ACCOUNT` that may work on the campaign. Set that variable per account; without it a session cannot be identified and is refused |

A declared list is enforced under every profile, an undeclared one restricts nothing, and `hybride`
requires all four keys. What cannot be read counts as outside.

| Where | What is refused |
|-------|-----------------|
| `doctor.ts` `D-BOUNDARY-01` (BLOCK) | A start from a wrong forge host or AI account |
| Every script that reads or writes the forge for a campaign directory (`guardForge`, `scripts/lib/boundary.ts`) | A forge host off the list, and a second campaign on another host in the same process |
| `forge-scope.ts` | The same, and a wrong AI account |
| `claim.ts` | A claim by a wrong forge login or AI account, read from the forge and not from `--user`. A release stays allowed |
| `wave-plan.ts` | A plan over campaigns of different domains, before anything is read from their queues or written |
| `issues-per-pr.ts` | One table over campaigns of different domains |
| `worker-slots.ts` | Nothing refused: with `--campaign-dir` of a bounded campaign, the shared slot pool holds a hash instead of the repository name |
| `mercure-drift-issue.ts` | An issue on the plugin's own repository when its host is off the list |

`gh` and `glab` do not read the host from the origin for every call, so `guardForge` also sets `GH_HOST`, `GITLAB_HOST` or,
for a Gitea token without a host, `GITEA_CLI_HOST` for the calls of its process. A variable you set yourself wins and must be on
the list. Set it when the origin uses an SSH alias or an SSH-only host name, and list both names.

Each campaign keeps its own `.blackhole/`, so queues, ledgers and logs are separate per checkout. The boundary
covers what the plugin's scripts do; it is no sandbox. A script that takes a repository name and no campaign directory (`pr-update-branch.ts`, `ci-diagnosis.ts`,
`cancel-stale-queued-runs.ts`, `release-cadence.ts`, `release-policy.ts`, `audit-route.ts`, `gh-budget.ts`) calls the host of its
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
