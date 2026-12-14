---
type: analysis
summary: "Build-tree install resolution audit for the multi-target build pipeline"
status: current
created: 2026-07-24
last_updated: 2026-10-29
review_trigger: "on release"
related:
  - documentation/decisions/ADR-009-claude-marketplace-bundle-isolation.md
  - documentation/decisions/ADR-025-agent-plugins-skills-only-shell.md
  - documentation/decisions/ADR-038-unknown-build-tree-dispositions.md
  - documentation/architecture/retrospective-blackhole.md
  - documentation/architecture.md
---

# Build Tree → Install-Path Resolution Audit

**Scope**: for every committed build tree in this repo (issue #328), which documented install
path actually resolves it, and what evidence supports that. **This is a measurement task, not a
code change** — no tree is removed, untracked, or has its build step altered here. Any removal
is deferred to an explicit follow-up ADR; this audit exists to give that ADR ground truth instead
of guesswork.

**Base ref**: `git rev-parse HEAD` = `7bc0eb6d5d0b0ce173e472c5316cfaa0af066357` (tag `v0.16.0`,
current `main`) — identical to the plan's `plan_base_commit`; no drift since plan time, so every
row below was re-derived directly against this ref rather than transcribed from the plan.

**Uniform ref answer**: every install path in the table resolves the tracked working tree at
whatever ref the install mechanism itself checks out — `main` HEAD via `/plugin marketplace add`,
`codex plugin marketplace add`, `npx skills add`, `git submodule add`, or the Gemini symlink
target; or a pinned release tag if the consumer pins one. No tree has a separately-generated or
separately-pinned ref at install time — there is no per-tree build step at install (that is the
entire "zero build-step install" premise `documentation/architecture/retrospective-blackhole.md`
steelmans). This column is therefore stated once here, not repeated per row.

**Known staleness this audit surfaces (not fixed here, out of Touch-Paths)**:
`documentation/architecture.md`'s "Committed target trees" table (line 66) still lists
`.claude/` + `.claude-plugin/` (`plugin.json`, `marketplace.json`) as one combined row mapped to
"Claude Code plugin + marketplace manifest". That predates ADR-009 (issue #262), which repointed
`.claude-plugin/marketplace.json`'s `source` from `"."` to `"./plugins/blackhole-claude"` —
`.claude/` is no longer a consumer-facing install path (see row 1c below). The same table also
has no row at all for `plugins/blackhole-claude/`, the bundle `source` actually resolves to
(row 3) — a second, larger staleness gap than the plan anticipated. Both are flagged for a
future `documentation/architecture.md` edit; neither is fixed under this issue.

## Measured baseline (independently derived, this session, at `7bc0eb6`)

Issue #328 asks for the "committed-output model" duplication baseline to be reproduced, not
quoted. Every figure below is **this session's own command against `origin/main` @ `7bc0eb6`**,
run directly on the same 410-file build-output set used throughout this document — no figure is
copied from another document. A caveat up front: `documentation/architecture/retrospective-blackhole.md`
on `main` (the currently-merged revision, dated 2026-07-11 / v0.10.0) reports different, older
numbers (519 tracked / 198 hand-authored / 321 generated, 1.62×) and predates this audit. A
v0.16.0 refresh exists on branch `docs/retrospective-v0.16.0` (PR #329, not yet merged), whose
figures were corrected twice against this audit's independent counts — first to exclude 5
hand-authored, non-generated files living inside the otherwise-generated `.claude/` tree
(`progress.md`, `initiatives/_registry.json`, and the two unrelated `prj-*` skills), then to
include root `SKILL.md` (7,242 bytes) in the byte total. **Both corrections landed the
retrospective on the same numbers this audit derives independently below** — the retrospective was
corrected to match this audit's methodology, not the reverse.

| Metric | Command | Result |
|---|---|---|
| Total tracked files | `git ls-tree -r --name-only origin/main \| wc -l` | **672** |
| `src/` bytes (47 files, the hand-authored SSOT: `src/agents/`, `src/references/`, `src/SKILL.md`) | `git ls-tree -r -l origin/main -- src \| awk '{s+=$4} END {print s}'` | **460,937** |
| Build-output files (repo-wide: every path under `.cursor/`, `.claude/`, `skills/`, `codex-agents/`, `codex-skills/`, `.codex-plugin/`, `codex-marketplace.json`, `.agents/build/`, `plugins/`, root `agents/`, `references/`, `rules/`, `SKILL.md`, `.claude-plugin/`, `.gemini-plugin/`, minus the 5 non-generated `.claude/` maintainer files named above) | grep-classified tree list, then excluded via `^\.claude/(initiatives/\|progress\.md\|skills/prj-)` | **410 / 672 = 61.0%** |
| Build-output bytes (sum of the same 410 build-output files — the whole set, not a mirror-only subset; manifest/marketplace JSON stays in, since it is genuinely tracked build output even though it isn't a byte-for-byte copy of a `src/` file) | `git ls-tree -r -l origin/main` summed over the 410-file set from the row above | **3,502,507** |
| Duplication ratio | `3,502,507 / 460,937` | **7.60×** |
| Share of tracked (`src` + build-output) content that is derived | `3,502,507 / (460,937 + 3,502,507)` | **88.4%** |
| Change amplification (last 40 non-merge commits on `main`, restricted to the 15 that touched `src/`) | `git log --no-merges -40 --name-only`, counted per-commit `src/` vs. build-output path hits, summed | **44 `src/` file-changes, 279 build-output file-changes, ratio 6.34×** |

The earlier draft of this table scoped the byte figure to a "generated-mirror bytes" subset that
excluded manifest/marketplace `*.json` files (reasoning they aren't literal copies of a `src/`
file) and, transiently, root `SKILL.md`. That narrower scope doesn't match the file-count row's
own boundary — it silently used a different, undocumented definition of "build output" for bytes
than for file count. Summing bytes over the *same* 410-file set the file-count row already
establishes closes that inconsistency and reproduces the settled figures exactly: 3,502,507
bytes, 7.60× duplication, 88.4% derived — all three verified with the commands above, not taken on
trust from any other document. The change-amplification figure (44 src / 279 build-output / 6.34×)
remains this audit's own independent git-log measurement, unrelated to the retrospective's file/byte
correction.

## Evidence table

| # | Tree | Resolving install path(s) | Evidence (file:line / command) | Classification |
|---|------|---------------------------|--------------------------------|-----------------|
| 1a | `.claude-plugin/marketplace.json` | Claude Code marketplace: `/plugin marketplace add <repo>` reads this file at repo root | `.claude-plugin/marketplace.json`: `plugins[0].source == "./plugins/blackhole-claude"` (re-read at HEAD); `README.md:112-113` install block; ADR-009 "Decision" (L82-91) | **Load-bearing** |
| 1b | `.claude-plugin/plugin.json` (repo root) | None confirmed — `marketplace.json`'s single plugin entry carries its metadata inline via `source`; it does not path-reference root `plugin.json` | `scripts/build.ts:685-701` (`generateClaudePluginManifests`) writes the identical `pluginMeta` payload to both `root/.claude-plugin/plugin.json` (detached, L690) and `claudeDistRoot/.claude-plugin/plugin.json` (co-located, L694, "Claude plugin schema requires the manifest co-located with the plugin"); structurally the same detached/co-located split as the confirmed-detached `.gemini-plugin/plugin.json` (row 8), but build.ts's comment there ("deletable without breaking the other", `scripts/build.ts:661`) is Gemini-specific — no equivalent comment or README reference confirms anything reads root `.claude-plugin/plugin.json` directly. ADR-038's live install trace 1 (Claude Code marketplace install, with and without the root twins) settles this: deleting the root twin from the source changed the installed plugin cache by zero bytes. | **Maintainer-surface** — ADR-038 D1: provably off the consumer install path; retained as a maintainer-tooling input (release version-parity gate, build-output prefix list) |
| 1c | `.claude/` (root: `agents/`, `rules/`, `skills/blackhole/`) | **None** — no consumer install path reads this since ADR-009 (issue #262) repointed `marketplace.json`'s `source` away from `"."` | `README.md:176`: "Maintainer-only Claude content \| `.claude/` (repo root) \| Auto-discovered locally, never redistributed — freed up by the bundle split (ADR-009, issue #262)"; ADR-009 Decision, `documentation/decisions/ADR-009-claude-marketplace-bundle-isolation.md:88-91`: "Repo-root `.claude/` is thereby freed to hold maintainer-only, auto-discovered content that never reaches consumers" | **Redundant for install** — deliberately repurposed as maintainer-only local content (this repo's own dogfooded Claude Code session), not a distribution path |
| 2 | `plugins/blackhole/` (Gemini/Antigravity distribution bundle) | `ln -s /path/to/blackhole/plugins/blackhole ~/.gemini/config/plugins/blackhole` (global symlink install) | `README.md:134` install block; `scripts/build.ts:663-673` ("Target D2 ... redistributable plugin co-located with skills/ and rules/, no agents/ (AC4)"); `scripts/install-verify.ts:51` `checkGeminiRow()` checks the `~/.gemini/config/plugins/blackhole` symlink target | **Load-bearing** |
| 3 | `plugins/blackhole-claude/` | Claude Code marketplace bundle — the directory `.claude-plugin/marketplace.json`'s `source` resolves to (row 1a) | `.claude-plugin/marketplace.json` `plugins[0].source`; `scripts/build.ts:627-638` `compileClaudeMarketplaceTarget()`; ADR-009 Decision + Trade-off Matrix (Approach A, adopted, total score 19 vs. 13/17); `README.md:150-156` "Development & Compilation" table row "Claude marketplace bundle" | **Load-bearing** |
| 4a | `.cursor/` (root, tracked: `agents/`, `rules/*.mdc`, `skills/blackhole/`) | Cursor's own native project-config auto-discovery (`.cursor/{agents,rules,skills}`) when this repo is opened directly in Cursor, or checked out as a plain clone | `scripts/doctor.ts:43-68` `checkCursorAgents()` — checks `.cursor/agents/` presence, `D-AGENTS-01` gate ("`.cursor/agents/` missing — run `bun run build`"); `scripts/install-verify.ts:26-35` `checkCursorRow()` reuses the same check as the install-resolution proxy | **Load-bearing** |
| 4b | Root flat `agents/`, `rules/*.mdc`, `skills/blackhole/` (Cursor submodule twin, distinct from `.claude/`'s maintainer-only role) | `git submodule add https://github.com/CorentinLumineau/blackhole .cursor` in a **consumer** repo — Cursor then auto-discovers `<consumer-repo>/.cursor/{agents,rules,skills}`, which (because the submodule root is this repo) resolves to blackhole's own root-level `agents/`, `rules/`, `skills/blackhole/` | `README.md:104-108` "Cursor (git submodule)" block: `git submodule add ... .cursor` then "Cursor auto-discovers `agents/`, `rules/`, `skills/` from the submodule" | **Load-bearing** |
| 5 | Root `SKILL.md` + root `references/` (flat, not `skills/blackhole/`) | `skills.sh` registry: `npx skills add CorentinLumineau/blackhole --skill blackhole -y` | `README.md:95,116-118` "skills.sh registry" install block; root `SKILL.md:4` relative link `references/blackhole-protocol.md` resolves against repo root — confirmed present at `references/blackhole-protocol.md`; `diff` of `SKILL.md` head vs. `skills/blackhole/SKILL.md` head confirms they differ (the latter carries a YAML frontmatter block for Cursor's skill-loader, the former does not) | **Load-bearing**. Genuinely a third, distinct resolution target from both `.cursor/skills/blackhole/` and root `skills/blackhole/` (item 4b/10) — not an accidental duplicate |
| 6 | `codex-agents/` | **Unconfirmed** — no manifest field references it | `.codex-plugin/plugin.json` (re-read at HEAD) has a `"skills": "./codex-skills/"` key but **no `agents` key at all**; presence is asserted only by build-time/verify-time checks — `scripts/install-verify.ts:17-21` `CODEX_ARTIFACTS` includes `'codex-agents'` in its existence list, and `scripts/build.ts` `codexTreeErrors()` — neither confirms the Codex CLI itself *reads* the directory at install/run time, only that the build+verify toolchain expects it to exist. ADR-038's live install trace 3 (manifest path-reference resolution across every shipped manifest) confirms no manifest anywhere references `codex-agents/`, but the whole-repo Codex git install (`{source: "git", url: <repo>}`) still delivers it to every Codex consumer regardless. | **Shipped-unreferenced** — ADR-038 D3: delivered to every Codex consumer via the whole-repo git install and required by this repo's own Codex build/install checks, though no shipped manifest references it directly |
| 7 | `codex-skills/` + `.codex-plugin/` + `codex-marketplace.json` | Codex CLI marketplace: `codex plugin marketplace add https://github.com/CorentinLumineau/blackhole` then `codex plugin add blackhole@blackhole-codex` | `README.md:139-141` install block; `codex-marketplace.json` (re-read at HEAD): `name == "blackhole-codex"`, `plugins[0].name == "blackhole"`, `plugins[0].source == {source: "git", url: ".../blackhole"}` — matches the `blackhole@blackhole-codex` install command exactly; `.codex-plugin/plugin.json` `"skills": "./codex-skills/"` — explicit manifest-level path reference, the strongest evidence class in this table | **Load-bearing** |
| 8 | `.gemini-plugin/` (root, `plugin.json` only) | None confirmed — no README install command references this path directly | `scripts/build.ts:661-662` comment, verbatim: "Detached manifest for marketplace metadata (same payload as co-located plugin.json)"; `scripts/build.ts:665-667`: "Independent write site from the detached manifest above — each block is deletable without breaking the other"; contrast with `plugins/blackhole/plugin.json` (row 2), which the symlink install path *does* reach. ADR-038's live install trace 2 (Antigravity symlink install on a never-built clone) confirms root `.gemini-plugin/` sits outside the symlink target and is structurally unreachable through the only documented Antigravity install path. | **Maintainer-surface** — ADR-038 D2: same disposition and reasoning as row 1b, with trace 2 supplying the unreachability result in place of trace 1's |
| 9 | `.agents/build/` | Multitask Mode: `@coordinator run the campaign` — local workspace customization for running the campaign against **this repo itself**, never redistributed to consumers | `README.md:124,128`: "Antigravity / Gemini" section, "Compiles `.agents/build/` (workspace customization — 8 agent prompts, rules, skills..."; `documentation/architecture.md:68`: "Workspace customization (`@coordinator` / Multitask Mode)"; `scripts/build.ts:644-646` "Target D (Gemini/Antigravity workspace — `.agents/build/`)" | **Load-bearing** — for local/maintainer Multitask Mode use in *this* repo; distinct in kind (not redundant) from `plugins/blackhole`'s external-consumer redistribution (row 2) — both are genuinely resolved, by different consumers |
| 10 | Root flat `skills/`/`agents/`/`references/`/`rules/` (as one grouped phrase in issue #328's body) | See rows 4b and 5 — **the issue's grouped phrasing bundles two different install paths (Cursor submodule and skills.sh) with two different consumers into one tree name; they are evidenced separately above and split into two rows here rather than merged**, per the plan's instruction not to collapse a mixed tree into one classification | Rows 4b and 5 above | **Load-bearing** (both halves, via two distinct install paths) |
| 11 | `plugins/blackhole-agent-plugins/` | None documented — see evidence | `scripts/lib/build/paths.ts:39,46` (`AGENT_PLUGINS_DISTRIBUTION_ROOT`, `AGENT_PLUGINS_TARGET_DIRS`); `documentation/decisions/ADR-025-agent-plugins-skills-only-shell.md`'s Assumption Audit row "No TSC member has shipped agent-plugins install yet" (`~ Contestable`, `ADR-025-agent-plugins-skills-only-shell.md:201`); `README.md:165-172`'s Target F stanza — the only install stanza of the eight in that file naming no consumer install command at all, only the maintainer step `bun run build` | **Unknown** — no live agent-plugins.org-conformant client exists to trace an install against; undetermined until ADR-025's own re-evaluation trigger (a shipped TSC-member client plus a portable agent/rule component type) fires |

## Classification summary

- **Load-bearing (8)**: `.claude-plugin/marketplace.json` (1a); `plugins/blackhole/` (2);
  `plugins/blackhole-claude/` (3); `.cursor/` root (4a); root `agents/`+`rules/`+`skills/blackhole/`
  Cursor-submodule twin (4b); root `SKILL.md`+`references/` skills.sh target (5);
  `codex-skills/`+`.codex-plugin/`+`codex-marketplace.json` (7); `.agents/build/` (9).
- **Redundant for install (1)**: `.claude/` root (1c) — retained for a documented non-install
  purpose (maintainer-only, ADR-009), not a candidate for blind removal.
- **Maintainer-surface (2)**: `.claude-plugin/plugin.json` root detached twin (1b, ADR-038 D1);
  `.gemini-plugin/plugin.json` root detached twin (8, ADR-038 D2) — both provably off the
  consumer install path (ADR-038 live install traces 1 and 2), retained as maintainer-tooling
  inputs (release version-parity gate, build-output prefix list, Antigravity build-shape check).
- **Shipped-unreferenced (1)**: `codex-agents/` (6, ADR-038 D3) — delivered to every Codex
  consumer via the whole-repo git install and required by this repo's own Codex build/install
  checks, though no shipped manifest references it directly (ADR-038 live install trace 3).
- **Unknown (1)**: `plugins/blackhole-agent-plugins/` (11) — this is a new, single-row Unknown
  distinct from the three ADR-038 already resolved below; it is not a reopening of that closed
  bucket. No live agent-plugins.org-conformant client exists yet to trace an install against
  (ADR-025's own Assumption Audit already flags this); undetermined until a shipped TSC-member
  client appears.

The three-row gap this audit left open is closed: `documentation/decisions/ADR-038-unknown-build-tree-dispositions.md`
(accepted, 2026-09-04) ran the live install trace this audit called for and gave rows 1b, 6, and
8 the definite dispositions above. No tree in this table is recommended for removal — ADR-038's
own decision is that all three trees stay tracked, each with a falsifiable revisit condition
recorded in that record rather than an open-ended "unknown".

## Tree-coverage check (issue #937, AC3)

`COMMITTED_TARGET_TREES` (`scripts/lib/build/paths.ts:35-63`) declares 10 tree ids. Every one is
classified in the Evidence table above — **10/10**:

| `paths.ts` id | Resolves to | Audit row(s) |
|---|---|---|
| `skills-registry` | root `skills/`, `agents/`, `references/`, `rules/` | 4b, 5, 10 |
| `cursor` | `.cursor/` | 4a |
| `claude-native` | `.claude/` (`CLAUDE_NATIVE_ROOT`) | 1c |
| `claude-marketplace` | `.claude-plugin/`, `plugins/blackhole-claude/` | 1a, 1b, 3 |
| `codex` | `codex-agents/`, `codex-skills/`, `.codex-plugin/`, `codex-marketplace.json` | 6, 7 |
| `gemini-workspace` | `.agents/build/`, `.gemini-plugin/` | 9, 8 |
| `agent-plugins` | `plugins/blackhole-agent-plugins/` | 11 |
| `pi` | `plugins/blackhole-pi/` | n/a (added by #2381 after this audit: skills-only Pi package) |
| `minimal` | `plugins/blackhole-minimal/` | n/a (added by #2380 after this audit: flat instructions-and-scripts tree, no hooks or manifests) |
| `gemini-distribution` | `plugins/blackhole/` | 2 |

A future `paths.ts` id added to `COMMITTED_TARGET_TREES` without a corresponding row in this
table is flagged by the V-TREE-01 check (`scripts/checks/tree-registry.check.ts`), which diffs
each declared id against this section on every `bun run verify` — no manual `sed` recount.
