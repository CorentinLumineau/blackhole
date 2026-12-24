---
type: adr
summary: "A profile key (perso, pro, hybride or custom) writes a set of defaults into config.json at the start migration, never over an owner value and never weaker than the default of a gate; a boundary block lists the forge hosts, forge logins and AI accounts of a campaign, and commands refuse to cover two domains; a central config loader and a profile that lists other domains are rejected"
status: accepted
review_trigger: "on a change to the profile tables, a new key a profile sets, a new command that takes several campaign directories, or a new file shared by campaigns"
created: 2026-12-24
last_updated: 2026-12-24
related:
  - documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md
  - documentation/decisions/ADR-140-computed-parallelism.md
  - documentation/decisions/ADR-145-orchestrator-session-granularity.md
---

# ADR-147: Campaign profiles and data boundary

## Status

accepted. Decided under `autonomy.mode: full` for issue #3153.

## Context

A repository is set up one key at a time, and a personal and a work repository want different values for
the same keys. On a machine that holds both, nothing states which forge host, login or AI account belongs to
which campaign, and `wave-plan.ts` accepts any set of campaign directories.

There is no single config loader: playbooks and scripts read `config.json` themselves.

## Decision

1. **Defaults are written, not resolved.** `config-migrate.ts`, which every start runs, writes the profile's
   defaults for absent keys and records them in `profile_applied`. An owner value always wins. A switch or a removal
   touches only values that still equal the record.
2. **Gates only tighten.** A profile may set a gate key only to a value at least as strict as the one in
   force without a profile. A test lists every key a profile sets with its allowed values.
3. **The boundary names the campaign's own values.** `boundary` is an allowlist of hosts, logins and AI
   account labels plus a domain. It is enforced fail-closed, and no message or shared file names the other domain.
4. **`hybride` requires the whole boundary** and takes the defaults of its domain.
5. **The call is checked, not only the campaign.** The guard reads the checkout, remote, repository and CLI arguments a command
   uses, because each of them wins over the host the guard sets. A command that finds no campaign config is not refused: CI and
   users without a campaign run the same scripts, and nothing was declared for them.
6. **No profile, no change.** Without `profile` and `boundary` nothing is written, refused or renamed.

What a profile covers of the dimensions the issue lists:

| Dimension | Profile | Reason when left to the repository |
|---|---|---|
| Forge | no | `forge` is protected and read from the origin |
| CI adapter | no | Runner lanes and CI mode depend on the repository's workflows |
| Hosts and accounts | declared in `boundary` | A default would put a real host or login into the plugin |
| Concurrency caps | `parallel_max`, `max_open_agent_prs`, `granularity` | |
| Review strictness | `autonomy.plan_critic` | The review itself is the same everywhere |
| Owner gates | `design_autonomy`, `decisions.resolve` | Gate labels are repository names; `merge_mode` has no default by ruling R-002 |
| Release cadence | `release.version_bump` for `pro` | ADR-063 forbids imposing a release model, so `perso` sets none |

## Alternatives Considered

| Option | Why not |
|---|---|
| Resolve the profile in one config loader | Dozens of direct readers, prose included, would each need the change, and a missed one silently ignores the profile |
| Print the defaults and let the owner paste them | No profile switch, and new defaults never arrive |
| List the other domain's hosts as forbidden | Puts work identifiers into a personal repository's config |
| Pass the host through every adapter call | Many call sites, and a missed one goes to the default host unseen |
| Refuse a queue path without a config beside it | Copies of the queue are given to scripts on purpose; the campaign of the checkout and of its main worktree is checked instead |
| Identify the AI account by a hash of its config directory | The hash differs per machine, so an allowlist would not travel |

## Consequences

- `config.json` gains keys the owner did not type; `profile.ts show` says who set each one.
- A new command that takes several campaign directories must call `assertBoundary` first.
- `gh` and `glab` pick a default host of their own, so the guard sets their host variable for its process. One command cannot
  work on two campaigns with different hosts.
- Scripts that take only a repository name, and a forge CLI called by hand, are held by the session's environment and credentials.
- The boundary guards against a mistake, not against a hostile session: one that may edit `config.json` may edit the list, and
  `BLACKHOLE_ACCOUNT` is a label the session sets. Separate credentials per domain stay the real barrier.
