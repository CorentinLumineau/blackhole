---
issue: 472
plan_base_commit: 8de7f7f
track: design
task_type: null
ui_gate: null
rulings_checked_at: 4
---

# Design — Issue #472

## Executive Summary (R-003)

**What**: `bun run build` ships the PreToolUse safety gate (#447/PR #470) to three roots —
`plugins/blackhole/hooks/`, `plugins/blackhole-claude/hooks/`, `.agents/build/hooks/` — via
`copyHooksDir()` called from `compileGeminiTree()`. It does **not** ship to `.claude/`
(`compileClaudeNativeTarget()`, `scripts/lib/build/targets.ts:103-136`), which is untouched by
`copyHooksDir` and has no call to it anywhere in the build pipeline. `.claude/` is exactly the
tree this repository's own campaign runs from. Result: blackhole's implementer/reviewer/hunter
workers, holding unattended `Bash` and `Write`/`Edit` inside git worktrees with nobody watching,
executed with **zero interception** the moment #470 merged — on the one repo where the campaign
runs the most hours per week.

**Why this gate fired**: `needs_design` computed **FALSE at confidence 60**, below the 70
threshold — the orchestrator escalated it to TRUE by a **threshold rule**, not by concluding
design work is definitely warranted. Treat "design was required" as an artifact of a confidence
band, not a verdict on the issue's difficulty.

**Evidence** (this session, `plan_base_commit` origin/main@`8de7f7f`):
- `scripts/lib/build/trees.ts:22-32` (`copyHooksDir`) is called from exactly one place —
  `compileGeminiTree` (line ~66) — which `compileClaudeNativeTarget` never invokes.
- `scripts/lib/build/targets.ts:103-136` — `compileClaudeNativeTarget` compiles `agents/`,
  `rules/`, `SKILL.md`, `references/` only. No hooks call, confirmed unchanged by #470's diff.
- This repo's own `.claude/` currently has **no `settings.json` at all** (`ls .claude/` — only
  `agent-memory/`, `agents/`, `initiatives/`, `progress.md`, `rules/`, `skills/`).
- Corroboration gathered independently this turn: a PreToolUse hook **did** fire on the
  orchestrator's own `Bash` call, but from the user's globally-installed **mercure** plugin, and
  it **errored** rather than allowing or denying — its `${CLAUDE_PLUGIN_ROOT}` did not expand.
  Direct confirmation of the mechanism: the user's own `~/.claude/settings.json` (read this
  session) wires a project/user-level `PreToolUse` hook with `"command":
  "/home/.../.claude/hooks/rtk-rewrite.sh"` — an **absolute path**, never `${CLAUDE_PLUGIN_ROOT}`.
  `${CLAUDE_PLUGIN_ROOT}` is a plugin-install-context variable; it does not resolve for a
  native/project-level hook entry. This is a real, observed-on-this-machine failure mode, not a
  hypothetical: a naive copy of `templates/hooks/pretooluse/hooks.json`'s `command` string into
  `.claude/settings.json` verbatim would reproduce exactly this error.

**Per-option consequence** (detail in the matrix below): the cheap fix — add `copyHooksDir` to
`compileClaudeNativeTarget` — copies the *scripts* into `.claude/hooks/` but activates **nothing**,
because Claude Code's native/project hook surface is the `hooks` key inside `settings.json`, not a
freestanding `hooks/hooks.json` file (that convention is plugin-bundle-specific). Shipping the
scripts without wiring `settings.json` looks like a fix and is not one — the closer risk than
"we did nothing" is "we shipped something that looks done, and the gap persists silently, now
harder to notice because a `hooks/` directory exists." The recommended option (below) accepts a
real risk: a hook that fails closed in the orchestrator's own session **can stall the campaign**
with no human watching, which is a strictly worse local failure mode than the *current* state of
zero interception (an unblocked but observable Bash call vs. a wedged worker). The steelmanned
case for #447's original exclusion (below) is real and grounded in this repo's own architecture —
it is not a strawman being knocked down for effect.

## 1. Requirements Framing

No `route` object exists in `queue.json` for this issue in the spawn context provided — routing
came through R-00011 (`needs_design` resolved TRUE by threshold, `needs_analysis` TRUE as the
cautious default when design is true, `plan_mode: full` at 78, `security_review_required: TRUE`
at 92). Requirements are framed from the issue body plus this session's own corroborating
evidence, per Design Track subsection 1's no-route fallback.

Acceptance criteria, from the issue body, restated as design constraints:

1. `compileClaudeNativeTarget` receives the `templates/hooks/pretooluse/` tree.
2. `.claude/settings.json` native hook wiring is **merged**, never overwritten; a rebuild is
   idempotent and preserves unrelated user keys.
3. A test asserts an existing unrelated key in `.claude/settings.json` survives a rebuild.
4. Interception is verified **live on this repo** — a BLOCK-tier pattern is actually intercepted
   from a campaign worker, not merely wired.

Security dimension is first-class per `security_review_required: TRUE @ 92`: this closes the gap
between "workers on consumer repos are gated" and "workers on the repo running the gating
machinery itself are not" — see § Security Framing below.

## 2. Options + Trade-off Matrix

Columns: Complexity, Risk, Effort, Consistency-with-existing-pattern (4 of the 6 available —
Maintainability and Reversibility collapse into Risk/Complexity for a build-pipeline change this
narrow; forcing all six would pad the matrix without adding a distinct axis, V-KISS-02).

| # | Option | Complexity | Risk | Effort | Consistency |
|---|--------|-----------|------|--------|-------------|
| A | Copy-only — add `copyHooksDir` to `compileClaudeNativeTarget`, stop there | Low | **High (silent no-op)** | XS | Low — mimics the plugin-bundle pattern in a context where that pattern doesn't activate anything |
| B | Hoist — remove `copyHooksDir` from being `compileGeminiTree`-scoped; call it from every `compile*Target` unconditionally | Medium | Medium — widens an intentionally isolated surface | S | **Low — contradicts #447 Design Decision 1's isolation rationale** |
| C | Ship + Wire — `copyHooksDir` into `.claude/hooks/` **plus** an idempotent settings.json merge step that registers `PreToolUse` there | Medium-High | Medium — new merge code, but scoped and testable | M | High — reuses `copyHooksDir` verbatim (V-INT-02) and the existing tmp+rename atomic-write idiom (`campaign-resume-signal.ts:219-221`) for the new merge |
| D | Do nothing for `.claude/`; document why (status quo, #447 Design Decision 1 stands) | None | **High (unbounded — the actual gap this issue exists to close)** | None | High — zero new surface |

**Recommended: C.** Full analysis, including the steelman for D and the failure cost of B and C
below.

### Why not A alone (looks like a fix, isn't)

`compileClaudeNativeTarget` writing `.claude/hooks/{hooks.json,validate-*.js,patterns/*.json}`
to disk changes nothing observable, because Claude Code's project-native install surface reads
hook registrations from the `hooks` key of `.claude/settings.json` — confirmed directly this
session against `~/.claude/settings.json`'s own `hooks.PreToolUse` block, not inferred. A
freestanding `.claude/hooks/hooks.json` is a convention specific to *plugin* bundles (resolved via
`${CLAUDE_PLUGIN_ROOT}` at plugin-install time); the native/project surface has no equivalent
auto-discovery. Shipping A alone produces a `.claude/hooks/` directory that looks like progress on
this issue and is inert — worse than the current state for exactly the reason described in the
Executive Summary: it converts a *visible* gap (no hooks/ tree at all) into an *invisible* one (a
hooks/ tree exists, .claude/settings.json still doesn't reference it, nobody notices at a glance).
A is not presented as a real candidate for that reason — it is Task 1 of option C, not an option
on its own.

### Why not B (hoist)

Hoisting `copyHooksDir` out of `compileGeminiTree` so every `compile*Target` gets it "by
construction" sounds like it closes the gap for free, but it re-opens exactly the isolation
boundary #447's Design Decision 1 spent its Codebase Conventions row establishing: Cursor and
Codex vendor blackhole's **full source tree**, so `templates/hooks/pretooluse/` is already
reachable at a stable repo-relative path for them with zero extra plumbing (this is the existing,
documented rationale for why `copyTemplatesDir` never touches those targets either). Force-copying
`hooks/` into `.cursor/` or `codex-skills/` would either duplicate content those targets don't
need or require target-specific destination logic that doesn't exist today — and even after
copying, Cursor's own hook convention (`templates/hooks/README.md`) is a **hand-merged install
fragment**, not an auto-wired `hooks.json` — so hoisting the copy still leaves the *wiring*
problem for Cursor unsolved, the same trap as option A. B also doesn't solve `.claude/`'s specific
problem (the settings.json merge) any better than a targeted fix would — it just spends more
surface area to arrive at the same missing piece. Rejected: solves nothing C doesn't, at higher
blast radius.

### Why not D alone (steelman #447 first, then the counter-argument)

**The strongest case for D**, reconstructed from #447's own Design Decision 1 and
`manifests.ts`'s `buildClaudeMarketplace` comment: `.claude/` is this repo's **maintainer-only**
surface, deliberately kept out of every consumer-facing install path — `marketplace.json`'s
`source` field points at `plugins/blackhole-claude` specifically so that repo-root `.claude/`
content never reaches a consumer's install. Extending `compileClaudeNativeTarget` is the one
genuine trade-off #447 flagged and consciously deferred, not an oversight: "`.claude/settings.json`
is often partially user-owned" is a real risk category (config clobbering) that #447's author
correctly judged was a **different, riskier kind of change** than a mechanical `fs.cpSync` into an
isolated plugin bundle nobody hand-edits. Bundling a settings.json-merge feature into a
`size:s`-labeled issue whose own AC never mentioned `.claude/` would have been scope creep against
that issue's own boundaries (V-SCOPE-01/02) — deferring it to a follow-up issue was the
*correct* call under Standard-track discipline, not a defect. #472 existing as a separate,
Design-tracked issue is that call working as intended, not a bug being fixed after the fact.

**Why D is not the final answer.** The steelman above argues #447 was *right to defer*, not that
deferral should be permanent. The cost of D — zero interception on the repo running the
autonomous workers most hours per week, holding the same `Bash`/`Write`/`Edit` capability every
consumer repo's workers now have gated — is the issue's own stated "why it matters," and nothing
in the steelman above disputes that cost; it only explains why closing it wasn't #447's job. D
remains available as a fallback (see Assumption Audit item 4) if C's settings.json merge proves
materially harder than scoped here, but is not the recommendation.

## 3. Adversarial Evaluation

**Process deviation, stated plainly**: `planner.md` § Design Track subsection 3 specifies spawning
2 additional blind-critic `planner` invocations via the `Agent` tool. This session's tool surface
does not include an `Agent`/`Task` spawn primitive — only `SendMessage` to already-listed peers
(`main`, `research-agent-plugins-org`), neither of which is a fresh blind critic for this design.
Spawning either would not satisfy the blind-scoring contract (they are not `planner`-typed, not
blind to context they may already hold). Rather than fabricate a multi-agent process that did not
happen, this subsection is a single-author adversarial pass, held to the same fixed-rubric
discipline the blind-critic contract would apply, and flagged here so the human reader of this
artifact does not mistake it for the full ADR-010 D4 protocol. Report this constraint back to the
orchestrator if a genuine second opinion is wanted before approval.

### Option C — what breaks, what it costs when it misfires

| Failure mode | Trigger | Cost | Mitigation designed in |
|---|---|---|---|
| **Merge step overwrites/clobbers `.claude/settings.json`** | Merge script bug (e.g. naive `JSON.stringify` of a freshly-built object instead of a read-modify-write) | HIGH — the exact risk the issue calls out explicitly; loses maintainer-set permissions/env/skillOverrides silently on next `bun run build` | Reuse the existing tmp+rename atomic-write idiom (`campaign-resume-signal.ts:219-221`) plus a **read-existing-file-first, deep-merge-only-the-`hooks.PreToolUse` key** contract — every other top-level key (`env`, `permissions`, `attribution`, `skillOverrides`, other hook event types) passes through untouched. AC item 3 (test asserting an unrelated key survives) is the mechanical proof this holds |
| **Non-idempotent merge — duplicate hook entries accumulate across rebuilds** | Merge appends instead of find-or-replace | MEDIUM — inert (Claude Code tolerates duplicate matcher entries by running the hook command twice, wasting the 5s timeout budget twice) but a real correctness smell and eventually a performance/noise problem | Fingerprint blackhole's own entries by a stable marker in the `command` string (e.g. `validate-bash-command.js` substring) and replace-in-place rather than append. Idempotency itself is directly testable: run the merge twice, assert file is byte-identical after the second run |
| **`${CLAUDE_PLUGIN_ROOT}`-style path failure reproduced in `.claude/settings.json`** | Copying `hooks.json`'s `command` field verbatim instead of rewriting the path for the native context | HIGH — reproduces the exact corroborating failure gathered this session (mercure's own hook errored this way); a hook that **errors** rather than allow/deny is a third outcome the harness may treat as a hard stop, not a soft pass | Command must reference the copied `.claude/hooks/validate-*.js` scripts by a path resolvable **without** `${CLAUDE_PLUGIN_ROOT}` — see Assumption Audit item 1 for the specific mechanism, flagged unresolved pending an implementation-time confirmation |
| **A BLOCK-tier hook fails closed inside the orchestrator's own live session** | A false-positive pattern match, or the pattern-load-failure fail-closed default (Execution Strategy of #447's plan), firing on the orchestrator's *own* tool call rather than a worker's | HIGH, but bounded — stalls the *current* Bash/Write call for a human to notice and unblock; does not corrupt state or silently drop work, since fail-closed by design refuses rather than proceeds incorrectly | Explicitly weighed against the status quo (zero interception) in AC item 4's live-verification requirement — the live test should include at least one benign call inside the orchestrator's own session to confirm normal operation is not degraded before merge, not only a BLOCK-tier demonstration |
| **Live verification (AC item 4) is skipped or faked** | Time pressure / treating "wired" as good enough | HIGH for this issue specifically — the entire point is that #470 shipped "wired but untested-on-this-repo" once already | Task Breakdown (owned by the follow-on `standard`-track plan, not this design) must make live interception on *this* repo's own worktree a hard gate, not an assumption — quote real hook stdout/stderr + exit code, per this session's own Verification Evidence Gate |

### Option D — what breaks, what it costs when it misfires (for comparison)

| Failure mode | Trigger | Cost |
|---|---|---|
| Nothing breaks — D is inert by construction | N/A | The cost is not a misfire, it is the **status quo continuing**: every future PR merged autonomously by this campaign, on this repo, up to and including a future edit to the hook patterns themselves, ships with no safety net on the machine authoring it. Compounds over time — the longer D stands, the more autonomous merges accumulate unaudited |

## 4. Component Decomposition

Multi-component: this design introduces a new boundary (a `.claude/settings.json` merge step)
distinct from the existing `copyHooksDir` file-copy boundary, plus a new consumer of both
(`compileClaudeNativeTarget`).

```mermaid
flowchart TD
    A["templates/hooks/pretooluse/<br/>(SSOT, unchanged)"] -->|copyHooksDir, existing fn, new call site| B[".claude/hooks/<br/>(new)"]
    A -->|copyHooksDir, existing call site| C1["plugins/blackhole/hooks/"]
    A -->|copyHooksDir, existing call site| C2["plugins/blackhole-claude/hooks/"]
    A -->|copyHooksDir, existing call site| C3[".agents/build/hooks/"]
    B --> D["mergeClaudeSettingsHooks()<br/>(new)"]
    E[".claude/settings.json<br/>(read-modify-write, tmp+rename)"] --> D
    D --> E
    F["compileClaudeNativeTarget()"] -->|calls| B
    F -->|calls| D
```

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | `copyHooksDir` stays a pure file-copy; the new settings-merge logic is a separate function (`mergeClaudeSettingsHooks` or similarly named) with its own single responsibility — reading, merging one key, atomically writing |
| DIP (N/A — no interface boundary here) | — | Not applicable; this is a build script, not a runtime dependency graph |
| DRY | ✓ | `copyHooksDir` is called, not reimplemented (V-INT-02); the atomic tmp+rename write idiom is reused from `campaign-resume-signal.ts`, not reinvented |
| KISS | ✓ | Merge logic scoped to exactly one key (`hooks.PreToolUse`) — no general-purpose deep-merge library pulled in for a single-key concern (matches: `package.json` has no `deepmerge`/`lodash` dependency to reuse, and adding one for a one-key merge would be premature) |
| YAGNI | ✓ | No project/env pattern-override extension point added here either, consistent with #447 Design Decision 3 — this design only closes the shipping gap, not a new configurability surface nobody asked for |
| Pattern check (idempotent-merge-on-rebuild) | ~ | Contestable until implementation proves the find-or-replace fingerprinting is robust against a maintainer hand-editing the merged block (e.g., reordering matchers) — flagged in Assumption Audit |

## 6. Refactoring Impact Analysis

Interfaces changed: `compileClaudeNativeTarget()`'s output (new files under `.claude/hooks/`, new
key in `.claude/settings.json`); no existing function signature changes.

| Consumer (file:line) | Classification | Note |
|---|---|---|
| `scripts/build.ts` (or equivalent build entrypoint calling `compileClaudeNativeTarget()`) | TRANSPARENT | Call signature unchanged; new side effect only |
| `scripts/checks/ground-truth.check.ts` / `verify.ts` drift-detection constants (`EXPECTED_CHECK_COUNT`, `VCODE_TABLE_ROW_COUNT`) | TRANSPARENT unless this design's follow-on plan adds a new check file — then DEPRECATION-adjacent (a plain count bump, not a behavior break) | A new `scripts/checks/claude-settings-hooks.check.ts` (if the follow-on plan adds one, mirroring `hooks.check.ts`'s precedent) bumps `EXPECTED_CHECK_COUNT` the same way #447 did |
| Any maintainer's local `.claude/settings.json` (this repo only — not a consumer surface) | BREAKING if the merge is wrong, TRANSPARENT if correct | This is the entire point of AC items 2-3; the blast radius is a **single file on a single maintainer machine per checkout**, not a multi-consumer surface, since `.claude/` is git-ignored/maintainer-local by this repo's own convention (`blackhole-protocol.md` § Campaign state vs. agent handoff dirs implies `.claude/agents`, `.claude/rules` etc. are build output, but `settings.json` specifically is Claude Code's own config file, conventionally *not* committed) |
| `templates/hooks/README.md`'s documented Cursor merge convention | TRANSPARENT | Untouched — this design only adds a `.claude/`-specific merge, does not alter the existing hand-merge instructions for Cursor |

Below 3 affected consumers with real behavior change (only one: `.claude/settings.json` itself) —
no `## Dependency Blast-Radius` section required at Standard-track promotion per that section's
own 3-consumer threshold; noted here instead since Design Track's Refactoring Impact Analysis is
unconditional.

## 7. Assumption Audit

| # | Assumption | Mark | Note |
|---|---|---|---|
| 1 | Claude Code's project-native `hooks` key resolves a `command` path without `${CLAUDE_PLUGIN_ROOT}`, and either resolves relative to the project root or exposes an equivalent project-scoped variable (e.g. `$CLAUDE_PROJECT_DIR`) | ~ Contestable | Grounded by direct evidence (`~/.claude/settings.json`'s own `PreToolUse` entry uses a literal absolute path, not `${CLAUDE_PLUGIN_ROOT}`) but this session did not execute a native hook end-to-end to confirm the exact resolution rule for a **project-level** (not user-level) `settings.json`, nor confirm whether `$CLAUDE_PROJECT_DIR` exists as a supported variable in this Claude Code version. The follow-on implementation plan's Task 1 must confirm this by a live test before writing the merge logic — do not assume the mercure hook's error mode was necessarily the same root cause without checking |
| 2 | `.claude/settings.json` is not currently tracked by git in this repo (maintainer-local) | ✓ Validated | `.claude/` currently has no `settings.json` on disk at all in this checkout; git status of the repo shows the working tree as `nothing to commit, working tree clean` with no `.claude/settings.json` staged or tracked. A follow-on plan should re-confirm `git check-ignore .claude/settings.json` before writing to it, so the merge script never accidentally creates a file that then gets committed and diverges per-maintainer |
| 3 | A single fixed-key merge (only `hooks.PreToolUse`) is sufficient — no other hook event type needs blackhole-owned entries in `.claude/settings.json` | ✓ Validated | #447's plan and this issue's AC scope PreToolUse only; no evidence elsewhere in the campaign of a native SubagentStop/Stop hook needed on `.claude/` specifically (those are handled via the Cursor-style hand-merge convention for `.cursor/hooks.json`, a different target) |
| 4 | Option C's effort (Medium-High) is proportionate given #447's Design Decision 1 explicitly deferred this as "a different, riskier change" | ◐ Blind spot | This design asserts C is tractable but has not yet had implementation attempt the merge logic; if Assumption 1 resolves unfavorably (e.g. native hooks turn out to need an install step this build pipeline cannot perform, such as a Claude Code CLI command rather than a file write), Option D becomes the fallback and this issue should be re-scoped rather than forced through C. The follow-on plan should treat Assumption 1's confirmation as a go/no-go checkpoint, not a detail to discover mid-implementation |
| 5 | Live verification (AC item 4) can be performed safely inside this session's own worktree without disrupting the current campaign | ~ Contestable | A BLOCK-tier live test necessarily attempts a destructive-looking command; the follow-on plan must scope this test to a harmless worktree/sandbox invocation of the validator script directly (as #447's own `scripts/hooks-validate-bash.test.ts` does via `Bun.spawn`), not a live destructive command against the orchestrator's actual session, to avoid the exact stall risk named in the Adversarial Evaluation table |

## 8. Blast Radius

Every surface this design moves, named explicitly:

- `scripts/lib/build/targets.ts` — `compileClaudeNativeTarget()` gains two calls (copy + merge).
- `scripts/lib/build/trees.ts` — no change to `copyHooksDir` itself; it is called from a new site.
- **New**: a settings-merge function (name/location TBD by the follow-on Standard-track plan —
  natural home is `scripts/lib/build/trees.ts` next to `copyHooksDir`, or a new
  `scripts/lib/build/claude-native-settings.ts` if the merge logic grows past a few lines).
- `.claude/hooks/` — new directory in this repo's own working tree (copied, not committed unless
  this repo's `.gitignore` says otherwise for `.claude/hooks/` specifically — follow-on plan must
  check).
- `.claude/settings.json` — new or modified file in this repo's own working tree, maintainer-local.
- `scripts/checks/` — likely a new static check (mirroring `hooks.check.ts`) if the follow-on plan
  wants build-time drift detection for the merge, consistent with #447's precedent; not mandated
  by this design, left to the follow-on plan's own Pareto judgment.
- No change to any of: `plugins/blackhole/`, `plugins/blackhole-claude/`, `.agents/build/`,
  `.cursor/`, `codex-agents/`, `codex-skills/`, root `.claude-plugin/` — Option C is deliberately
  scoped to `.claude/` only, consistent with #447's existing isolation boundary (this design does
  not reopen Option B's rejected hoist).

## Gate

`autonomy.design_autonomy` / `scripts/design-aggregate.ts` were not invoked for this artifact —
this session's tool surface has no path to that script's verdict, and per planner.md § Design
Track subsection 8, absent an independently-computed `"ready"` verdict from
`design-aggregate.ts`, the planner **must not substitute its own judgment**. Returning
`status: "blocked"` unconditionally, as specified.

## References

- Issue: #472.
- Evidence commit: `origin/main@8de7f7f` (`feat(hooks): ship a PreToolUse safety gate in both
  plugin bundles (#470)`, closes #447).
- Steelmanned decision: `.blackhole/plans/issue-447.md` § Design Decisions, item 1.
- Codebase Conventions reused: `scripts/lib/build/trees.ts:copyHooksDir` (existing, called
  verbatim per V-INT-02); `scripts/campaign-resume-signal.ts:219-221` (atomic tmp+rename write
  idiom, reused for the new settings.json merge).
- Direct evidence for the native-hooks/plugin-hooks schema difference:
  `/home/clumineau@e-xpertsolutions.lan/.claude/settings.json` (`hooks.PreToolUse[0].hooks[0].command`
  uses a literal absolute path, not `${CLAUDE_PLUGIN_ROOT}`), read this session.
- Rulings: `documentation/reference/product-principles.md`, `rulings_revision: 4` — R-001, R-002,
  R-003 read; no conflicts (`ruling_conflicts: []`). R-003 governs this artifact's Executive
  Summary shape directly.
