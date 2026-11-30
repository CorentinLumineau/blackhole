---
type: design
status: proposed
issue: 1357
created: 2026-11-29
base_commit: 9ddde441
---

# Design: kernel-level protection of campaign state, for every campaign (#1357)

## Concept card

1. Protect the state files only the orchestrator may write (queue, ledger, config, decisions) in **every** campaign the plugin drives, on every host. Today's draft protects one repo's main clone. The plugin works out the path set from all campaign roots and owns the check.
2. The primary control is Claude Code's built-in sandbox: a kernel `denyWrite` plus matching Edit/Write deny rules, set through a user-settings fragment the plugin generates. One validated writer entrypoint is exempt, for the orchestrator. A one-day spike gates switching it on.
3. Plugin awareness ships first and works on every host: doctor `D-SANDBOX-01` and a launch-gate row label each campaign `kernel-protected`, `detect-only` or `unavailable`. Hosts without a sandbox keep ADR-065's detect and recover. New ADR, number 068 or higher is free (067 is only named by this issue's plan).

## Problem and owner intent

The owner's issue text:

> Three security-review loops on the PreToolUse Bash guard (#1346, #1349, #1347) keep finding writers and spellings that the parser does not model. A process-level control would close the whole class at once instead of one parser case at a time.

> Scope: research only. Which mechanisms are available on Linux, macOS and Windows hosts and in the Claude Code harness? Do any work without root? What happens to the cross-repo campaign layout? What would the hook-based guard become afterwards? Deliver a recommendation and an ADR draft.

His research comment of 2026-11-19 is the latest substantive ruling input:

> **Claude Code's built-in sandbox closes the shell-writer class for Bash.** [...] The sandbox config is per session, not per agent. The orchestrator, which writes .blackhole/ itself, therefore needs its own session or process.
> **Recommendation:** 1. Enable the sandbox and denyWrite through managed or launch settings, which are tamper-resistant [...] 2. Run a one-day spike on the real layout [...] 3. Freeze the Bash parser [...] 4. Use a thin bwrap/Landlock wrapper only if Claude Code cannot split the orchestrator from the workers.
> Owner decisions needed: the sandbox direction, the root AppArmor fix, and whether to stop expanding the parser.

His later comments add residual risks to this direction. One is F-00728: a glued redirect such as `cp x STATE/config.json> ./log` is allowed. The other is #1609: no harness project dir. Both are "covered by the sandbox direction of this issue".

The request that triggered this run, relayed by the harness, is binding and widens the scope:

> more globally, it should be about all campaign, not only this one, that's weird how you miss it, maybe blackhole plugin should be better aware

The owner first said this on #1397, about a feature that was gated behind kaizen. The monorepo campaign runs with `kaizen.enabled: false`, so an opt-in feature, or one that exists only as a markdown turn step, never reaches it. Applied here, that rules out two things: protection that exists only for the repo the issue came from, and awareness that lives only in prose. Awareness must run in a channel that runs mechanically in every campaign: Phase 0 doctor and the `campaign-status.ts` launch summary.

My reading is stated so it can be corrected. Today's plan (`.blackhole/plans/issue-1357.md`, Decision 1) names "the main clone's `.blackhole/queue.json`", which is one repo. A campaign session here already drives several repos: this run's orchestrator sits in the monorepo worktree and its workers write into the blackhole repo. Every campaign's state must therefore be covered: every repo in the session, plus peer campaigns on the same host. The plugin, not a hand-typed settings path, must know which files those are and say whether they are covered.

## What changed since the issue was filed

ADR-065 (accepted 2026-11-26) deleted every blocking PreToolUse guard and its Bash parser. That answers "what does the hook guard become": it is already gone, and the parser-freeze decision is moot. The issue is **not moot**, though. ADR-065 keeps the threat open on the record:

> Tampering with campaign state is Accepted (detect + recover), not Mitigated. A worker (prompt-injected or buggy) can overwrite or truncate `queue.json` or `findings-ledger.json` and no hook denies it (`ADR-065:46`).

The question is now: should a kernel-level control turn that Accepted residual into Mitigated, and for which campaigns?

## Constraints from the repo and the harness

| # | Fact | Where |
|---|------|-------|
| C1 | State tampering by a worker is Accepted (detect + recover). Detection happens only on the orchestrator's next install | `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md:46` |
| C2 | ADR-065 rejected "a harness-neutral denylist in a settings file": "still a blocking control with the same false-positive surface, and not portable". A new ADR must explain why a kernel path deny is different | `ADR-065:56`, `:61` ("A future guard needs a new ADR") |
| C3 | Single writer: only the orchestrator writes `queue.json` and `findings-ledger.json`. Workers return JSON | `src/references/blackhole-state.md:137-148` |
| C4 | The other state files already have one writer each. `owner-decisions.json`, `pending-decisions.json` and `decide-baseline.json` are written only by `scripts/campaign-record.ts`. Queue and ledger installs go through `scripts/lib/state-write-guard.ts` (`installStateFile`, line 109). The set of commands to exempt is therefore small and already exists | `blackhole-state.md:46-49`, `:87-96`; `scripts/lib/state-write-guard.ts:109` |
| C5 | Workers legitimately write inside `.blackhole/`: plans, `staged/`, `designs/` (this file). A read-only `.blackhole/` directory, as the issue title puts it, would break planners and investigators. The deny must name **files**, not the directory | `blackhole-state.md:155`, `:295`; `src/agents/planner.md:7` (planner has Write) |
| C6 | Plugins cannot ship `sandbox` or `permissions` settings. The owner has to install them (user or managed settings) | `documentation/audits/harness-alignment-and-rule-enforcement.md:58`, `:74` (G24) |
| C7 | `sandbox.excludedCommands` is honoured only from user settings, managed settings or a `--settings` file. Project `.claude/settings*.json` entries are ignored under strict mode, so a worker cannot add its own exemption through the repo | Claude Code 2.1.330 build strings ("excludedCommands restricted to trusted settings tiers"; "an entry in a project's .claude/settings.json ... does not count under strict mode") |
| C8 | `denyWrite` "takes precedence over allowWrite". That settles the owner's assumption about precedence for the sandbox's own grant. Precedence over `permissions.additionalDirectories` is still a spike item | Claude Code 2.1.330 sandbox schema strings |
| C9 | Sandbox paths must be concrete. On Linux a glob needs a literal root directory and is expanded once, at sandbox start, and a path with `* ? [ ] ( ) { } \| +` is not covered. A single `**/.blackhole/queue.json` rule cannot protect "all campaigns". The plugin must list each campaign's real paths | Claude Code 2.1.330 strings ("Glob pattern has no literal directory below the root", "The sandbox does not cover a path with ...") |
| C10 | Two options must stay off, because each gives up the write denies: `allowNestedUserns`-style nested user namespaces ("gives up the write denies against a hostile command") and disabling filesystem enforcement | Claude Code 2.1.330 sandbox schema strings |
| C11 | Claude desktop's "read-only folder" mode does **not** stop Bash in local Code sessions ("Bash does **not** yet enforce it"). It is not a substitute on the owner's desktop Pattern C runs | Claude Code 2.1.330 strings |
| C12 | Native Windows: the 2.1.330 build ships an `srt-win` backend that needs `srt-win install` (a dedicated sandbox user, admin). That contradicts the 2026-11-19 claim "does not run on native Windows". Unverified at runtime; spike item | Claude Code 2.1.330 strings |
| C13 | This session runs unsandboxed: `CLAUDE_CODE_SANDBOXED` is unset and `~/.claude/settings.json` has no `sandbox` key. The env var name exists in the build, so a plugin script could detect whether it is running sandboxed (spike: confirm that sandboxed commands set it) | `echo $CLAUDE_CODE_SANDBOXED` → unset |
| C14 | The live state directory is not always the main clone. In the monorepo, `.blackhole/` is tracked, and the live queue is the orchestrator worktree's copy. In the monorepo checkout's `git status`, `.blackhole/queue.json` is modified in `blackhole-run-2ff5bb`. The path set must come from the orchestrator's resolved state root for each campaign | the monorepo worktree's `git status`; `blackhole-state.md:68` (durable, tracked when a consumer tracks `.blackhole/`) |
| C15 | Campaigns that span repos are coming as `campaign.repos[]` (#1509, open), and peers on one clone are found through the git-common-dir registry (ADR-057). Neither lists campaigns on the host across clones | `documentation/decisions/ADR-057-peer-campaign-detection-registry.md` § Decision; #1509 |
| C16 | Doctor checks are `D-<AREA>-NN` objects with a BLOCK or WARN severity. The launch summary has a fixed 15-key row list under ADR-058 coverage | `scripts/doctor.ts:44-263`; `scripts/lib/campaign-status/launch-summary.test.ts:427` |
| C17 | Owner-only steps no agent may take: the root AppArmor profile for bwrap on the Linux host, and writing managed or user sandbox settings (tamper resistance depends on the owner installing them) | owner comment 2026-11-19; C6 |

## Options

### Option A (recommended): a plugin-generated sandbox profile for every campaign, in one session, with one exempt validated writer

- **Path set.** A pure lib plus a thin CLI (ADR-003 shape) resolves the state root of every campaign the session drives: the anchored campaign, each `campaign.repos[]` entry once #1509 lands, and every live peer in the ADR-057 registries of those clones. It emits the concrete absolute paths of the files that have a single writer: `queue.json`, `findings-ledger.json`, `config.json`, `owner-decisions.json`, `pending-decisions.json` and `decide-baseline.json`, plus `archive/` (where recovery snapshots live).
- **Fragment.** The CLI prints a user-settings fragment:
  - `sandbox.enabled: true` and `allowUnsandboxedCommands: false`;
  - `sandbox.filesystem.allowWrite` for each campaign repo root and its git common dir, so cross-repo worktrees keep working;
  - `sandbox.filesystem.denyWrite` for the path set;
  - `permissions.deny` rules `Edit(...)` and `Write(...)` for the same paths, because the sandbox does not cover the file tools;
  - `sandbox.excludedCommands` naming only the two existing writer entrypoints (C4), spelled by plugin path.

  The owner installs the fragment (C6, C17). `--apply` may write it behind the native permission prompt, and the owner taps once.
- **Workers.** A shell write to protected state is refused by the kernel whatever the spelling: python, cp, dd, a glued redirect (F-00728), a nested repo (#1609). An Edit or Write is refused by the permission rule. The only path that still works is the exempt entrypoint, which validates before installing (no zero-byte, shrunken or key-less write; snapshot first).
- **Awareness, which ships first and needs no sandbox.** Doctor `D-SANDBOX-01` (WARN) compares the live path set with the active settings and reports each campaign as `kernel-protected`, `detect-only` (no sandbox, or a path missing from `denyWrite`) or `unavailable` (the sandbox cannot start). The launch gate shows the same line. A campaign added later surfaces as `detect-only` until the fragment is regenerated, so it is never silently unprotected.
- **Consequences, positive.** The residual risk closes on sandbox-capable hosts for all campaigns at once, with no parser. The deny is a literal path enforced by the kernel. ADR-065's false positives came from parser misreads and an unverified trust rule (C2), and a path-literal deny cannot misread. The awareness layer works on every harness and host, including the ones that never get a sandbox. Reversal is easy: delete the fragment.
- **Consequences, negative.** The whole session's Bash runs sandboxed, the orchestrator's included, so the network and some tools are affected: `gh` and `git push` need allowed domains, macOS keychain or XPC lookups may need entries, and docker, `ssh seedbox` and `pass-cli` probably need narrow exemptions. Every exemption is a hole, and the spike has to count them. A prompt-injected worker can still call the exempt entrypoint with content that passes validation, so tampering shrinks from "any bytes" to "a valid shape, not shrinking", but it is not removed. Settings are static and campaigns come and go, so the fragment has to be regenerated: the doctor WARN catches drift, but nothing fixes it automatically.
- **Risks.**
  - A `git checkout`, `pull` or `rebase` in an orchestrator worktree that tracks `.blackhole/` (C14) is denied → Mitigation: spike item. The fallback is to state-store tracked files on the state branch (ADR-049) rather than in the working tree.
  - `excludedCommands` prefix matching may let `writer && rm queue.json` through → Mitigation: spike item. Refuse direction A if a compound command escapes.
  - `denyWrite` on a file that does not exist yet (a new campaign before bootstrap) → Mitigation: spike item. The generator emits only existing files and doctor flags the rest.
  - A worker rewrites `~/.claude/settings.json` to switch the sandbox off for the next session → Mitigation: the claimed automatic protection of settings files in cwd parents. Verify in the spike, and add `denyWrite` on the user settings file if it is not covered.

### Option B: split processes, with the orchestrator unsandboxed and each worker a separately launched sandboxed `claude -p`

- Each worker runs with a generated `--settings` file (the `denyWrite` set, no exemptions), and the orchestrator session has no sandbox.
- **Consequences, positive.** This is the cleanest isolation: no exempt writer, so a prompt-injected worker cannot touch state at all. The orchestrator keeps unrestricted network and tools. It is what the owner's research named as necessary ("needs its own session or process").
- **Consequences, negative.** It rewrites the spawn model. Workers are `Agent` and `Workflow` `agent()` calls today. They would become processes, losing in-session result schemas, background notifications, the usage accounting the pacing reads (ADR-054), and the Workflow journal this run depends on. It also costs roughly one more startup and context load per worker. This is several milestones of work for a P4 residual.

### Option C: no sandbox; make detection and recovery cover every campaign, and make the plugin aware

- After each orchestrator install, the plugin fingerprints every single-writer file of every campaign (sha256, size). It checks them at each turn start and after each worker barrier. A mismatch restores the last archive snapshot automatically and records a ledger finding. Doctor and the launch row report `detect-only` everywhere.
- **Consequences, positive.** It works on every harness (Cursor, Codex, Antigravity), on native Windows, and on the Linux host without the AppArmor fix. It needs no owner settings, no root and no spike. It is fully consistent with ADR-065's "no blocking control".
- **Consequences, negative.** It detects, it does not prevent. A tampered queue is live until the next check, and a worker can rewrite the fingerprint store too, because it sits on the same writable disk. That makes it robust against bugs, not against an adversary.

### Strongest case for C, before dismissing it

ADR-065 is four days old and the owner chose detect and recover deliberately. It even rejected a settings denylist (C2). Nothing in the issue or in ADR-065 records a worker actually tampering with state. The issue's own Pareto score is P4 (priority 24). C reaches 100% of hosts and harnesses, while A reaches only Claude Code on hosts where the sandbox starts, and today the Linux host is not one of them. C also asks nothing of the owner, whereas A needs a settings install, an AppArmor root step, and a spike that may end with "too many exemptions". On the 80/20 test, C delivers most of the value of "the plugin is aware of all campaigns" at a fraction of the cost.

**Why A still wins.** The owner asked for a control that "closes the whole class at once", and C closes nothing: it re-detects what the shrink and shape refusal already catch (C1). An adversarial worker defeats C by writing the fingerprint too. C's real strength, awareness everywhere, is not unique to C. Option A ships the awareness layer first, as its own slice, so hosts that never get a sandbox receive exactly C's reporting value (without auto-restore). The kernel layer is added only where it can start. The dismissal is conditional: if the spike shows the exemption count makes the campaign session unusable, fall back to C's fingerprint plus A's awareness, and record that in the ADR.

### Strongest case for B, before dismissing it

B is the only option with no exempt path, so a hostile worker has zero write access to state. It also leaves the orchestrator's network and tools untouched, which removes A's biggest operational cost. The owner's own research said the orchestrator "needs its own session or process". **Why not now:** the remaining risk in A (a writer that only accepts shape-valid content) is small compared with rewriting the spawn model of a working campaign engine. B stays as the escalation if the spike disproves A's exemption matching (risk 2), the same role the owner's research gave the bwrap/Landlock wrapper.

### Rejected outright

- **Hand-rolled bwrap or Landlock wrapper.** Linux only, with no macOS equivalent on the owner's Mac hosts, and a binary to maintain. It is the same kernel mechanism the built-in sandbox already wraps.
- **Separate OS user for workers.** Needs root on every host and per-host provisioning. Its isolation is what B already gets without root.
- **Restoring the Bash parser.** ADR-065 deleted it and its class was never closed.
- **Desktop read-only folders.** They do not stop Bash in local Code sessions (C11).

## Recommendation

Option A, in three slices, with a spike gate between slice 1 and slice 3. Confidence: **medium**. The mechanism is verified in the 2.1.330 build strings, but how compound commands match the exemption and how git ops behave on a tracked state worktree are only checked at runtime. Reversibility: **easy**, because each slice is additive and the sandbox is a settings fragment the owner can delete.

1. **Slice 1: awareness, on every host, no owner step.**
   - A pure resolver of the protected path set across every campaign: anchored, `campaign.repos[]` once #1509 lands, ADR-057 peers.
   - `D-SANDBOX-01` (WARN, never BLOCK).
   - A launch-gate posture line for each campaign.
   - Both are wired into channels that already run in every campaign (Phase 0 doctor, `campaign-status.ts`). They are gated by no flag, kaizen included.
   - A reference section in `blackhole-state.md` that names the threat, the path set and the three postures.
2. **Spike (one day, owner present for the settings install).** Run on the Mac with the real layout: the monorepo orchestrator worktree plus blackhole workers. Check:
   - git ops on a tracked state worktree;
   - compound-command escape from `excludedCommands`;
   - `gh`, `git push` and `bun` under the network allowlist;
   - `denyWrite` on a file that does not exist yet;
   - protection of the user settings file;
   - `denyWrite` precedence over `additionalDirectories`;
   - `CLAUDE_CODE_SANDBOXED` detection;
   - a count of the exemptions needed.

   Exit criterion: zero compound-command escapes, and the exemptions listed one by one.
3. **Slice 3: the profile generator.** The CLI that prints, or applies behind the permission prompt, the user-settings fragment for all campaigns, including the matching `permissions.deny` Edit/Write rules. Doctor then reports `kernel-protected`.

Hosts or harnesses where the sandbox cannot start keep ADR-065's posture and say so in the launch line (`detect-only`/`unavailable`). They never silently claim protection. No PreToolUse hook comes back, so ADR-065 decision 1 stands.

Security controls (`security_review_required`):

- The exemption list lives only in user or managed settings (C7). Generated entries are exact plugin-path command prefixes, never `*`.
- `allowUnsandboxedCommands: false`, no nested user namespaces, filesystem enforcement never disabled (C10). The generator refuses to emit these, and doctor flags them.
- No secret is read or printed. The generator reads only paths and settings keys, and the fragment carries no token.
- An agent never writes managed settings. Writes to user settings go only through `--apply` behind the native prompt.

## Story Impact

- **Existing stories: none.** The blackhole repo has no user-story catalog: `documentation/` has no `user-stories/` directory.
- **New operator-facing behaviour:** a doctor check and a launch-gate posture line. Both are recorded in the ADR and in `src/references/launch-gate.md` and `blackhole-state.md`, which are this repo's specification for operator-visible behaviour.
- **Consumer repos:** the monorepo's story catalog is not touched. This is plugin behaviour, so it is `Story: none` there.

## ADR needed

**Yes.** It adds a security control that ADR-065 said needs a new ADR (`ADR-065:61`), and the new ADR must explain how it differs from the denylist ADR-065 rejected (C2). It does not supersede ADR-065. It narrows ADR-065's Residual risk on sandbox-capable hosts, so ADR-065 gets a one-line Post-acceptance amendment pointing to it.

Numbering:
- `documentation/decisions/` tops out at ADR-065 on `origin/main`.
- ADR-066 is **reserved twice**: once by #1392's plan and once by #1519's design (`.blackhole/designs/issue-1519.md`, concept card line 3).
- ADR-067 is named by this issue's own plan (`.blackhole/plans/issue-1357.md`) but is not claimed on the issue.
- The free range is **ADR-067 onward if this plan's naming stands, otherwise 068+**. This design claims nothing. The orchestrator posts the claim on #1357 at plan time.

## Open questions for the owner (only ones that change the work)

1. **Direction.** Choose one:
   - A: awareness first, then the kernel sandbox for all campaigns once the spike passes;
   - C only: detect and recover everywhere, no sandbox;
   - close the issue as Accepted under ADR-065.

   A is about three slices plus a spike day. C is one slice. Closing is no work.
2. **A host or session where the sandbox cannot start.** Today that is the Linux host until the root AppArmor profile exists, and native Windows until `srt-win install`. Choose one:
   - the launch gate **refuses** a campaign there (`failIfUnavailable`, which makes the AppArmor step a blocker for that host);
   - it **warns** and runs `detect-only`.

   This decides whether the AppArmor step is in scope now.
3. **Reach of "all campaigns".** Choose one:
   - only the repos this session drives (`campaign.repos[]` plus same-clone peers, which is what the registries can see today);
   - every campaign on the host, including other clones' sessions. That needs a new host-level campaign index, one more slice.

## Plan shape (for the planner, not binding)

- Slice 1 touch paths: a new `scripts/lib/state-protection.ts` (pure resolver, tests first), `scripts/doctor.ts` (`D-SANDBOX-01`), the launch-summary posture line (check the 15-key `LAUNCH_ROW_KEYS` and ADR-058 coverage first, and fold it into an existing row if a new key is not warranted), `src/references/blackhole-state.md`, plus generated trees through `bun run build`.
- The ADR is written `accepted` only after the owner chooses on question 1 (V-ADR-01 has no `proposed`).
- The plan's 12-row claims table carries over, with corrections from C7 to C13. Claim 2 (native Windows) is now contradicted by the build, and claim 12 is half settled by C8.
- `campaign.repos[]` resolution waits on #1509. Slice 1 ships with the anchored campaign plus peers and picks up `repos[]` when that lands.
