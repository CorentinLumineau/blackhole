---
issue: "#1402"
kind: concept-design
design_base_commit: 9ddde441
status: awaiting-owner-concept-approval
related_plan: .blackhole/plans/issue-1402.md
siblings: ["#1396", "#1404", "#1405", "#1406", "#1392"]
---

# Concept design - #1402, a doc contract every campaign resolves (blackhole side)

## 1. Problem and owner intent

The issue (`gh issue view 1402`, no comments, so there is no binding owner comment) asks for one
thing. Mercure publishes `documentation/schema/doc-contract.json` with a `schema_version`, and
blackhole "reads it from the consumer repo or from installed mercure, and falls back to its own
schema only when the file is absent."

Owner intent for this run, relayed verbatim:

> "more globally, it should be about all campaign, not only this one, that's weird how you miss
> it, maybe blackhole plugin should be better aware"

My reading, stated as one assumption: the contract is not a blackhole-to-mercure bridge for one
repo. It is a question every campaign has to answer, in every consumer repo: which doc rules
govern this tree? Blackhole should know the answer for every campaign, and it should say when the
answer changes. The existing plan (`.blackhole/plans/issue-1402.md`) has the bundled file and
loader right. Its blind spot is that it treats the problem as "mercure vs blackhole". The one live
consumer shows a third dialect that neither plugin's contract describes.

## 2. Constraints from the repo

Blackhole (worktree `blackhole-run-568ae3`, base `9ddde441`):

- **Hard-coded contract values, applied to every consumer tree.**
  - `scripts/checks/doc-health.check.ts:20` (`isArchivedMilestone`, `milestones/_archived/`).
  - `scripts/checks/doc-health.check.ts:41` (`LIFECYCLE_KEYS`).
  - `scripts/lib/doc-index-generate.ts:30` (`isExcludedPath`).
  - `scripts/migrate-doc-index-summaries.ts:21`, a third copy of the same exclusion.
- **These values already run in every campaign.** `scripts/doc-health-signal.ts:73-95` takes
  `--repo-root <consumer>` and runs every orchestrator turn. The trigger is
  `src/references/blackhole-state.md:354-366` (since #1395 / PR #1665). So the "consumer awareness"
  channel exists, but it reports against blackhole's constants, not the consumer's rules.
- **Thresholds have one home.** `DOC_HEALTH_THRESHOLDS` is in `scripts/lib/build/facts.ts:207-212`
  (90-day window, which equals mercure's).
- **The prose contract is `src/references/doc-governance.md`.**
  - Lifecycle frontmatter: lines 30-61.
  - Archival terminus: lines 81-87.
  - ADR Status Enum `{accepted, superseded, deprecated}`: lines 89+.
  - Repo Convention Precedence, "consumer convention wins", `V-INT-01`: lines 268-298.
  - The precedence rule is the right principle. Today it is prose plus a heuristic sniffer.
- **The sniffer is `scripts/detect-doc-schema.sh:1-30`.** It detects the mercure, blackhole,
  foreign and ambiguous dialects for the ADR index and frontmatter layers only. It is SSOT for its
  column lists and has no version marker.
- **Precedent for cross-plugin consumption.** The `scripts/checks/vcode-parity.check.ts:5,108-125`
  snapshot uses a staleness warning, and it runs by hand only. Mercure is private, and blackhole CI
  has no cross-repo credential. Blackhole CI therefore can never fetch mercure's file. Consumption
  must happen at runtime, on the host.
- **Installed-plugin paths depend on the harness and the version.**
  - Claude Code: `~/.claude/plugins/cache/mercure/mercure/9.18.0/`.
  - Cursor: `~/.cursor/plugins/cache/mercure/1/<sha>/` (`scripts/cloud-agent-plugins.test.ts:72`).
  - Mercure 9.18.0 ships no `schema/` directory. Its contract is prose at
    `rules/mercure-doc-governance.md:42` (ADR enum `proposed|accepted|rejected|superseded|deprecated`)
    and `:71,97,129` (`documentation/_archive/`).
- **No sibling issue exists on the mercure side.** Searching the mercure tracker for "doc
  contract", "machine-readable" and "doc-governance" finds only #168 (`review_trigger` grammar). The
  issue's "the mercure side is filed on the mercure repo" is not verifiable.

The live consumer (monorepo, this campaign) fits neither plugin:

- `documentation/decisions/INDEX.md:3` is `ADR | Title | Status | Date | Traceability`
  (`schema=foreign`).
- `documentation/INDEX.md:3` is `Path | Summary | Type | Status | Review trigger`. It is sorted by
  path, and its rows mirror frontmatter verbatim (monorepo `AGENTS.md` § Doc governance).
- `summary:` is required on `documentation/plans/*.md`, which blackhole treats as optional.
- ADR `status:` values observed: accepted 46, current 18, proposed 16, superseded 9, retired 6,
  deprecated 5, planned 4, blocked 2, empty 2, revisit 1. That is neither enum.
- The archive directory is `documentation/milestones/_archived/` (blackhole's, not mercure's).

Process constraints:

- Sources compile from `src/` into five generated trees, so run `bun run build` twice with no diff.
- Reuse `parseMdFrontmatter`, `parseFrontmatterFields` and `readJsonFile` (`V-INT-02`).
- No second numeric SSOT (`V-DRY-01`).
- External JSON is untrusted data.

## 3. Options

### Option A: mercure-first loader (the existing plan as written)

- **What it is:** a bundled `scripts/lib/doc-contract.default.json` (`schema_version: 1`) plus
  `resolveDocContract()`. Resolution order is the consumer's `documentation/schema/doc-contract.json`,
  then installed mercure, then the bundled file. `doc-health.check.ts` and `doc-index-generate.ts`
  read the keys and archive dir from it, a drift line goes under advisory `V-DOCHEALTH-03`, and a
  test pins the sniffer's column lists to the JSON.
- **Consequences:**
  - (+) Removes the scattered constants, and is shippable today.
  - (+) Blackhole's own `verify` is unchanged.
  - (-) Every consumer without a file, which today means all of them, the monorepo included,
    resolves to blackhole's defaults exactly as now. "All campaigns" gains nothing until someone
    writes a file.
  - (-) The resolved contract is used inside two checks. It is never surfaced to the planner,
    implementer or reviewer, who still read the prose default. The awareness gap the owner named
    stays.

### Option B: a campaign-wide resolved contract, surfaced every turn (recommended)

Option A's file and loader, with three changes that make the contract a per-campaign fact rather
than a per-check input:

1. **Resolution is consumer-first and harness-agnostic.**
   - Order: the consumer repo's `documentation/schema/doc-contract.json` (the issue's name, so a
     mercure-shaped repo works unchanged), then the installed mercure contract, then the bundled
     default.
   - The installed mercure contract is found through one candidate-list constant covering the
     Claude and Cursor caches, highest version first.
   - Validation: unknown keys are ignored. The resolver falls back with a reason on a wrong type,
     a too-new **major** `schema_version`, or an absolute or `..` `archive_dir`.
2. **The resolution is published where every campaign already looks.** The per-turn
   `.blackhole/doc-health.json` (`DocHealthSignal`, `scripts/doc-health-signal.ts:18-24`) gains one
   `doc_contract` field: `{source, path, schema_version, drift[]}`.
   - Agents that write docs (planner design track, implementer carry, reviewer Doc-Governance
     Judgment Audit) cite the resolved contract and stop restating the prose lists. That is the
     "better aware" part, and it reaches every campaign through a channel that already runs every
     turn.
   - The signal file is gitignored and recomputed, so this adds no state-write surface.
3. **Drift is a change signal, not only a diff against the bundled file.** The signal keeps the
   last-seen contract hash. A change (for example, mercure ships or edits its file, or the consumer
   edits its own) produces one advisory line on the turn it changes. This is the
   "detect a change in the other's contract" half of the issue's Impact, and it overlaps #1406
   (version drift unmanaged) without absorbing it.

Out of B, as an owner question (Q1 below): a `doc-contract init` that writes a consumer's file,
seeded from `detect-doc-schema.sh` and the observed frontmatter, as a PR into that consumer.

- **Consequences:**
  - (+) Every campaign states which contract governs it, and agents read one source.
  - (+) A mercure or consumer change becomes visible on the next turn.
  - (+) The scattered constants are removed, including the third copy in
    `migrate-doc-index-summaries.ts`, which A's touch-paths miss.
  - (-) About 30% more work than A: the signal field, the agent-prose citations, and the hash.
  - (-) The agent prose in `planner.md`, `implementer.md` and `reviewer.md` has to be edited, which
    is a wider build diff.
  - (-) Until a consumer writes its file, the monorepo still resolves to bundled defaults. What
    changes is that the signal says `source: bundled` openly instead of implying the defaults fit.

### Option C: inferred contract, no file anywhere

- **What it is:** each turn, blackhole infers the consumer's contract from its tree. It reads the
  INDEX headers (the existing sniffer), takes status values by frequency, and checks which archive
  directory exists. It then enforces the result.
- **Consequences:**
  - (+) Zero adoption cost, and it works in every campaign on day one.
  - (-) Inference from a drifted tree codifies the drift. The monorepo would bless `blocked`,
    `revisit` and an empty `status:` as valid ADR states.
  - (-) Results become non-deterministic across turns as the tree changes.
  - (-) Heuristic dialect sniffing has already misfired once (#1398, mercure ADRs classified
    `ambiguous`).

### Option D: do nothing until mercure ships

Defer #1402 behind the mercure half. This is not recommended. The strongest case is in § 4.

## 4. The strongest case against my recommendation

**For A over B.** A is already planned, with measurable ACs and a quality gate that passes. Its
Pareto score sits exactly at the threshold (30). B widens the touch-paths into three agent files,
which pushes the score under the threshold, and those files are where cross-issue conflicts land
(#1392 and #1404 edit the same docs). On YAGNI grounds, no consumer has a contract file today, so
surfacing "which contract applies" reports `bundled` everywhere.

Why I still pick B:

- The owner's relayed request is precisely that A is too narrow: "about all campaign, not only
  this one", "better aware".
- A resolves a contract that no agent ever sees. Agents keep restating the prose lists, which is
  the drift the issue exists to remove (`V-DRY-01`).
- The incremental cost is one signal field and citation edits in prose that already exists, not a
  new subsystem.
- A `source: bundled` line on a repo with a third dialect is not noise. It is exactly the fact a
  campaign was missing.

**For C (inference).** C is the only option that helps the monorepo today without anyone writing a
file. It is also what the existing sniffer already does for one layer. I dismiss it as an enforcing
source because inference from the tree cannot separate convention from drift. I keep it as the seed
for Q1's optional `init`, where a human-reviewed PR turns the inference into an explicit file.

**For D (wait).** Defining a blackhole JSON first risks mercure later shipping a different shape,
which would leave two formats. Mitigations:

- The loader accepts any superset and ignores unknown keys.
- The bundled file is versioned at major 1.
- The mercure sibling is not filed anywhere I can find. Waiting on it leaves every campaign on
  hard-coded constants indefinitely.

## 5. Recommendation

**Option B. Confidence medium-high. Reversibility easy:** the signal field is additive, and the
loader falls back to today's constants.

Slices, each independently mergeable:

1. Bundled contract, loader and wiring. This is A's Tasks 1-4, plus the
   `migrate-doc-index-summaries.ts:21` copy.
2. The `doc_contract` field and change-hash in `doc-health.json`, plus the `blackhole-state.md`
   § Doc-Health Signal text.
3. The doc-writing agents cite the resolved contract, and `doc-governance.md` points to the JSON as
   SSOT for the lists.
4. (Only if Q1 is yes) `doc-contract init` for consumers.

Sequencing:

- #1404 (status vocabulary) and #1396 (archive terminus) become data changes in the contract file
  rather than code edits, so land slice 1 first, or rebase them onto it.
- Rules for `schema_version`:
  - An integer **major** only.
  - A higher major than the loader supports falls back to bundled, with a reason in the signal.
    It never hard-fails, because a mercure upgrade must not break a campaign.
  - A lower major is accepted with a drift line.
- `detect-doc-schema.sh` stays the dialect SSOT, pinned to the JSON by a test, as in A.

## 6. Story Impact

- Blackhole has no `documentation/user-stories/` catalog, so there is no story ID to edit, retire
  or add.
- In the monorepo consumer, no `US-XX-NN` is touched. This is plugin infrastructure with no
  user-facing app behaviour. Any consumer PR from Q1's `init` carries `Story: none`.

## 7. ADR needed

**Yes.** This is a new cross-plugin interface: a versioned file shape plus a resolution order that
binds every campaign. It amends ADR-012 E1 (convention precedence becomes file-backed) and relates
to ADR-031 (generated index).

Free numbers on base `9ddde441`:

- `documentation/decisions/` tops out at ADR-065.
- ADR-066 is claimed by #1392's plan, and ADR-067 by #1357's plan.
- ADR-062 is branch-only, tied to a model the owner rejected (#1509), so avoid it.
- **ADR-068 and up are free.** Not claimed here; the implementer re-checks the claim at carry.

## 8. Open questions for the owner (only ones that change the work)

1. **Should blackhole write a contract file into consumer repos that lack one?** This would be a
   `doc-contract init`, seeded from detection, opened as a PR in the consumer.
   - Yes adds slice 4, and the monorepo gets its own explicit file, which codifies its current
     ADR enum and archive dir.
   - No means consumers stay on `source: bundled` until a human or mercure writes one.
2. **When mercure's contract and a consumer's own file disagree, which wins?**
   - The recommendation is consumer first, consistent with Repo Convention Precedence.
   - If you want mercure to be authoritative in consumers that install mercure, the resolution
     order flips and the precedence rule in `doc-governance.md` has to be amended.
3. **Should I file the mercure-side issue?** The issue says it is "filed on the mercure repo", but
   no such issue exists. If yes, a mercure issue proposing the same file shape gets filed alongside
   slice 1. If no, the installed-mercure candidate stays dormant.

## 9. Concept card

- #1402: every campaign resolves one versioned doc contract (consumer file, then installed mercure,
  then blackhole's bundled default) instead of hard-coded constants.
- The resolved contract and its changes are published in the per-turn `doc-health.json`, so every
  campaign's agents know which doc rules govern their repo and see when they change.
- Four slices, Option B. ADR needed (068+ free). Owner calls: write contracts into consumers? Does a
  consumer file beat mercure's? File the missing mercure issue?
