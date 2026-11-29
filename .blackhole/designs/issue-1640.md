---
type: design
status: proposed
issue: 1640
created: 2026-11-29
recommended_disposition: close
---

# Design: #1640, and the stale-plugin blind spot behind it

## Concept card

1. Close #1640: the guards it wants to loosen no longer exist on main (ADR-065). The denials come from a stale 0.34.0 install that still registers them.
2. Every campaign missed this because the drift check compares only local copies, and in one direction. Two install channels disagree (0.39.0 runs the scripts, 0.34.0 owns the hooks), and the check reports `behind: false`.
3. Recommend: ship ADR-063 slice 4 (`plugin-update`) as a check that knows about each channel and the upstream tag. It blocks campaign launch only when an enabled install still registers deny hooks (below 0.38.0). This is an amendment to ADR-063, not a new ADR.

## Problem and owner intent

Issue #1640 asks whether an orchestrator caller in a linked worktree should get a narrower grant (`isOrchestratorCaller`) to edit `.blackhole/config.json` and to run `git restore -- .blackhole/queue.json`.

The owner's latest message (relayed by the harness, the only user voice in this run):

> "more globally, it should be about all campaign, not only this one, that's weird how you miss it, maybe blackhole plugin should be better aware"

I read this as two asks:

- **Scope.** The fix has to protect every campaign in every consumer repo, not only this run's campaign or this issue.
- **Awareness.** The plugin itself should notice when it runs in a degraded install state. Today an agent or the owner has to diagnose that by hand.

## Evidence (origin/main at 9ddde441, and the owner's machine)

### #1640 is moot

| Fact | Where |
|---|---|
| ADR-064 (the source of the `config.json` / `git restore` carve-out) is `status: superseded`, `superseded_by: ADR-065` | `documentation/decisions/ADR-064-orchestrator-scoped-campaign-state-write-trust.md`, `documentation/decisions/INDEX.md:67` |
| ADR-065 Decision 1: no PreToolUse hook that can deny ships in any built tree | `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md` § Decision |
| The built Claude hooks file registers only SessionStart (the `BLACKHOLE_PLUGIN_ROOT` export) | `plugins/blackhole-claude/hooks/hooks.json` |
| `isOrchestratorCaller`, `git-main-clone-guard.js` and `campaign-scope.js` are in no tracked code file | `git grep` on origin/main |
| The guards were removed in 3c6dad82 (#1647); the first tag that contains it is `v0.38.0` | `git tag --contains 3c6dad82` |
| ADR-065 already names the residual risk: "Installed plugin copies keep the old hooks until the plugin is updated or reinstalled" | ADR-065 § Residual risk accepted |

### Why every campaign missed it (root cause)

| Observation (2026-11-29) | Source |
|---|---|
| CLI channel: `~/.claude/plugins/cache/blackhole-marketplace/blackhole/` holds only `0.34.0`, dated Nov 25 19:42. Its `hooks/hooks.json` still registers `PreToolUse` | `ls`, `grep -c PreToolUse` |
| The CLI marketplace clone `~/.claude/plugins/marketplaces/blackhole-marketplace` is at `f784abe` (2026-11-25), and its `marketplace.json` / `plugin.json` say `0.34.0`. The repo is at `0.39.0`, five tags later | `known_marketplaces.json` `lastUpdated: 2026-11-25T18:42:18Z` |
| `known_marketplaces.json` has no `autoUpdate` key for `blackhole-marketplace`. ADR-063 Context 6 records it as `autoUpdate: true`, so that claim is stale on this machine | `ADR-063-zero-token-automatic-release-pipeline.md:76-77` |
| `installed_plugins.json` has `plugins: []`, with no `blackhole@blackhole-marketplace` row. The monorepo still enables `blackhole@blackhole-marketplace` at project scope | monorepo `.claude/settings.json:58-60` |
| Desktop channel: this session's `BLACKHOLE_PLUGIN_ROOT` is a Claude-desktop `rpm/plugin_01P9…` copy at `0.39.0` (SessionStart only), updated 2026-11-29 | its `.claude-plugin/plugin.json`, rpm `manifest.json` |
| Monorepo `.blackhole/run-context.json`: `plugin: {running: "0.39.0", newest: "0.34.0", behind: false}` | written by `scripts/run-context.ts:106-119` |

The check is silent by construction, for two reasons:

1. **Local only.** `readPluginVersionCheck` (`scripts/lib/plugin-drift.ts:96-104`) takes its candidates from `installed_plugins.json` rows and cache directory names only. If every local copy is stale, nothing is newer, so nothing warns. That is the case on the CLI channel: cache and marketplace clone are both 0.34.0.
2. **One direction.** `checkPluginVersion` (`plugin-drift.ts:59-64`) flags only `running < newest installed`. In the observed case the scripts run from the fresh desktop copy (0.39.0), and the stale copy (0.34.0) is the one whose hooks Claude Code may register. `running > installed` reads as healthy, which is exactly backwards for hook safety. Which copy runs the scripts says nothing about which copy's hooks are live.

There is also a bootstrap limit. A stale copy runs its own old drift code, so no fix can reach a machine until that machine refreshes once. The owner's machine needs one manual refresh either way (Open question 3).

ADR-063 already designed half of the fix and did not ship it. M10 and slice 4 specify an advisory `plugin-update` signal that compares the installed version with the newest `v*` tag from `git ls-remote --tags` (5 s timeout, fail-open), plus a status line (`ADR-063…md:208-215`, `:423`). `ls-remote` appears nowhere in `scripts/lib/plugin-drift.ts`, `scripts/run-context.ts` or `scripts/campaign-status.ts`. The epic #1535 is still open.

## Constraints

- ADR-065 Decision 1 and its review trigger: the fix must not add a hook that can deny a tool call. Any such hook needs a new ADR.
- ADR-063 M10: consumers pull and the publisher never pushes into a consumer. The update signal is advisory and never applied mid-wave. Escalating it to a launch block changes M10, so it needs an ADR-063 amendment.
- `scripts/ci-fleet.sh`-style hermeticity does not apply here. `run-context.ts` must still fail open offline (ADR-063 M10: 5 s timeout, offline prints nothing).
- Single reader: `readInstalledPluginRows` is "the one reader of those rows" (`plugin-drift.ts:15-19`). Channel enumeration extends that module and does not fork it (V-INT-02).
- Repo rule: a `src/` change (the `blackhole-protocol.md` § Installed plugin cache refresh text at `src/references/blackhole-protocol.md:85-97`) needs `bun run build` twice, with no diff on the second run.

## Options

### Option A: close #1640, change nothing else ("do nothing")

- **Consequences.** No code. The stale-install class stays invisible, so the next release that changes hook registration repeats this incident on every campaign. It does not answer the owner's "plugin should be better aware".
- **Strongest case for it.** ADR-063 says user-scope installs auto-update within about a minute of a release. Hook-registration changes are rare (ADR-065 was a one-off removal), and this may be a machine-local accident that one `/plugin marketplace update` fixes for good. YAGNI says not to build a detector for a one-time event.
- **Why not.** The premise is false on this machine. autoUpdate is absent and the CLI channel has been frozen for four days and five tags. The machine also runs two install channels (CLI and desktop) that drift apart independently. The detector the repo already ships failed silently in exactly the incident it exists for. That is a defect in existing code, not a speculative feature.

### Option B (recommended): channel-aware `plugin-update` check, blocking only below a hook floor

This delivers ADR-063 slice 4 with the two blind spots fixed. All changes stay in the existing module and its two consumers.

1. **Enumerate channels.** List every local copy of the plugin: CLI cache directories and the marketplace clone's `marketplace.json` version, `installed_plugins.json` rows, and the running copy (`readPluginVersion(PLUGIN_ROOT)`). Check whether the current project enables the CLI copy (`enabledPlugins` in the project's `.claude/settings.json`).
2. **Add upstream truth.** Read the newest `v*` tag via `git ls-remote --tags` (5 s, fail-open), as ADR-063 M10 specifies.
3. **Compare against the newest known version, not the running one.** Report every channel older than `max(running, local copies, upstream)`. This makes the check work in both directions: a fresh runner and a stale hook owner is now a finding.
4. **Escalate by consequence, not by distance.** Add a constant `HOOK_SAFE_FLOOR = '0.38.0'`, the first release with no deny hook. Its definition site carries the one-line invariant: bump it when a release changes which hooks are registered.
   - An enabled channel below the floor is a **blocking launch item**. `run-context` routes to a refusal, and `campaign-status` shows a blocking row with the exact refresh steps (ADR-030 path: `/plugin marketplace update blackhole-marketplace`, reinstall `blackhole`, restart; fallback `rm -rf ~/.claude/plugins/cache`).
   - Any other drift is the advisory ADR-063 line: `update available: X -> Y`.
5. **Record it.** The record goes in `run-context.json` (`plugin.channels[]`, `plugin.blocking`). The protocol text at `blackhole-protocol.md:85-97` is updated to say what the check reads.

- **Consequences.** Every campaign in every consumer repo gets it, because it lives in shared bootstrap scripts that all campaigns run. Expected effort is about half a day: one module (about 60 to 90 added lines), fixture tests in `scripts/plugin-drift.test.ts` (stale CLI plus fresh runner gives a block; offline gives no line; newer tag gives the advisory line; floor boundary), two call sites, one doc section, and the ADR-063 amendment.
- **Negative.** One network call per bootstrap, capped at 5 s and fail-open. The floor constant must be bumped by hand when hook registration changes; the invariant comment and the ADR-065 review trigger cover that. It reads Claude Code's undocumented `~/.claude/plugins` layout, which is already true of today's check. A launch block on the owner's machine until the one manual refresh is done is intended.
- **Risk.** A false block, if the enabled-detection misreads an install that Claude Code does not actually load. Mitigation: block only when the copy below the floor is both present and enabled for this project. Otherwise downgrade to advisory.

### Option C: self-heal (bootstrap runs the update itself)

The bootstrap would run `claude plugin marketplace update blackhole-marketplace` and `claude plugin update blackhole@blackhole-marketplace` when drift is found.

- **Strongest case for it.** It is the only option with zero owner steps, and it fixes all campaigns permanently. It matches M10's "consumers pull" literally, with the consumer doing the pulling. Awareness that still needs a human to act is only half of "better aware".
- **Why not now.**
  - It mutates the owner's global `~/.claude` config from a repo-scoped campaign script, which affects every other open session.
  - Claude Code loads hooks at session start, so the session that heals itself still runs the stale hooks until restart. The incident would still happen in that run.
  - The desktop `rpm` channel has no CLI equivalent, so it heals one channel of two.
  - An update that fails silently recreates the same invisible-drift class.
- It stays a cheap follow-up once B makes the drift visible and measurable. B's blocking row can print the exact command C would run.

### Option D (variant, not recommended): put the check in the SessionStart hook

- It would reach non-campaign sessions too. But a stale copy runs its own stale SessionStart, so it helps only when the fresh copy also loads. It adds a Bun process to every session start, and it grows the one hook ADR-065 kept deliberately minimal. B covers every campaign, which is the owner's stated scope.

## Recommendation

**Option B.** Confidence is medium-high: the root cause is observed directly, while how Claude Code loads plugins across two channels is inferred. It is easy to reverse: one module, and the floor block can be lowered to advisory by a constant.

Disposition:

1. Close #1640 with a comment that cites ADR-065 Decision 1, commit 3c6dad82 (first in v0.38.0), and the stale 0.34.0 CLI install as the cause of the denials.
2. File the follow-up below and route it under ADR-063 slice 4 (#1535).

## Story Impact

- The blackhole repo has no `documentation/user-stories/` catalog, so no blackhole story is edited, retired or added.
- Monorepo stories are not affected. This touches only plugin bootstrap scripts that the monorepo consumes through the plugin, not invest/voyage behaviour.

## ADR needed

- **No new ADR.** Option B implements accepted ADR-063 M10 / slice 4. Its one change, a launch block below `HOOK_SAFE_FLOOR` instead of advisory-only, is an **amendment to ADR-063 M10** (Post-acceptance amendments section). The same amendment corrects Context 6's stale `autoUpdate: true` claim.
- No deny hook is added, so ADR-065's review trigger does not fire.
- If the owner prefers a standalone ADR, the first number with no reference anywhere is **ADR-069**:
  - 062 and 066 to 068 are referenced by local plans or by tracked text (`documentation/audits/autonomous-workflow-parity.md` cites ADR-068).
  - 067 is claimed by `.blackhole/plans/issue-1357.md`.
  - Not claimed here.

## Open questions for the owner (only ones that change the work)

1. **Block or warn?** Should an enabled install that still registers deny hooks refuse campaign launch (recommended), or only show a red row and continue? A refusal costs one restart. A warning risks a run of denied turns like the one that produced #1640.
2. **Which channel is canonical on your machines?** You run both the Claude desktop plugin (`rpm`, auto-updated, 0.39.0) and the Claude Code CLI marketplace install (0.34.0, frozen since 2026-11-25, enabled by the monorepo's project `.claude/settings.json`).
   - If the CLI channel is unwanted, the cheapest fix is removing `blackhole@blackhole-marketplace` from monorepo `enabledPlugins` (a monorepo PR). B then needs only the upstream comparison.
   - If both are wanted, B's channel enumeration is needed.
3. **One-time owner step (needed under every option).** Refresh the CLI channel once: `/plugin marketplace update blackhole-marketplace`, reinstall `blackhole`, restart Claude Code. Fallback: `rm -rf ~/.claude/plugins/cache`, restart, reinstall. Optionally re-enable `autoUpdate` for `blackhole-marketplace`. No code can do this for an already-stale copy.

## Uncertainties

- Whether Claude Code CLI loads the 0.34.0 cache copy's hooks when `installed_plugins.json` has no row but project settings enable the plugin was not verified. The denials in #1640 are consistent with it.
- Whether the v0.38.0 / v0.39.0 release notes carry ADR-065's reinstall notice was not checked. `.github/releases/` holds notes only up to v0.9.0.
