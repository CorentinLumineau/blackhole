---
issue: 1406
kind: concept-design
status: proposed
base_commit: 9ddde441
created: 2026-11-29
supersedes_plan: .blackhole/plans/issue-1406.md (quick track, written before the owner's comment; re-plan after approval)
depends_on: "#1402 (shared doc contract + schema_version loader) for the contract half only"
---

# Concept design: issue #1406, mercure contract drift reaches every campaign silently

## 1. Problem and owner intent

**What the issue says.** Blackhole's record of which mercure it was reviewed against is pinned to
9.16.1 while mercure is at 9.18.0. Nothing compares the two versions. The only parity check
(`V-MPARITY-01/02`) covers V-code severities and the snapshot's age. So a change to mercure's
documentation framework reaches blackhole silently, usually as `V-INT-01` "ambiguous" fallbacks.
The proposed fix: a `schema_version` on the shared contract (G-04, #1402), a supported range
declared by blackhole, a warning at campaign start, and a refresh of the alignment audit.

**What the owner said (binding, relayed request, 2026-11-29):**

> "more globally, it should be about all campaign, not only this one, that's weird how you miss
> it, maybe blackhole plugin should be better aware"

How I read it:

1. **"all campaign, not only this one"**: the drift signal has to fire in every campaign, in
   every consumer repo (the monorepo campaign included), not only in this repo's `bun run verify`.
   The existing quick plan (`.blackhole/plans/issue-1406.md`) put its main signal, `V-MPARITY-03`,
   in `scripts/checks/vcode-parity.check.ts`. That file does not ship, so it runs only in the
   blackhole checkout. That is the "only this one" the owner rejects.
2. **"how you miss it"**: a running campaign never saw the gap. A one-off audit found it. The
   signal has to appear where a campaign already looks, without anyone running an audit.
3. **"blackhole plugin should be better aware"**: the *installed plugin* has to know which mercure
   it was reviewed against. Today that fact lives only in `documentation/` (the sync watermark and
   the V-code snapshot), and `documentation/` never ships to consumers.

The issue has no forge comments (`gh issue view 1406 --json comments` returns `[]`). The relayed
request is the only owner voice.

## 2. Constraints from the repo

| # | Constraint | Source |
|---|-----------|--------|
| C1 | Blackhole stays standalone: "vendored knowledge, zero runtime mercure dependency". An absent mercure must be a silent skip, never a failure | `documentation/decisions/ADR-013-mercure-parity-program.md:32` |
| C2 | Agent-agnostic. Every host (Claude, Cursor, Codex, Gemini) must degrade the same way | `ARCHITECTURE.md:333` (Active Constraints) |
| C3 | `documentation/` never ships to consumer repos. Only `src/` builds and `scripts/` copy into the bundle (`plugins/blackhole-claude/scripts/` holds `run-context.ts`, `doctor.ts`, `lib/plugin-drift.ts`, `lib/build/facts.ts`, but not `checks/vcode-parity.check.ts`) | `src/references/hunt/parity.md:24`; `ls plugins/blackhole-claude/scripts{,/lib,/checks}` |
| C4 | The only reviewed-against record is maintainer-only: `last_reviewed_mercure_version: v9.16.1` and the snapshot's `"mercure_version": "9.16.1"` | `documentation/audits/mercure-sync.md:8`; `documentation/audits/mercure-vcode-snapshot.json:3` |
| C5 | The installed mercure here is 9.18.0. On Claude it lives at `~/.claude/plugins/cache/mercure/mercure/<ver>/` (and `installed_plugins.json` when present); on Cursor Cloud at `~/.cursor/plugins/local/mercure` | plugin cache listing; `scripts/cloud-agent-plugins.sh:24-26` |
| C6 | The campaign-start surface already exists and ships. `run-context.ts` prints `warn:` lines (the plugin-behind line among them), the launch gate restates them verbatim, and the exit code never changes for a warning | `scripts/run-context.ts:106-111,141`; `src/references/launch-gate.md:23-25`; `src/references/run-context.md:42-43,73-75` |
| C7 | A version reader already exists (installed rows, cache dirs, `parseVersion`, `compareVersions`). It is hardcoded to `blackhole-marketplace`. Reuse it rather than write a second one (`V-INT-02`) | `scripts/lib/plugin-drift.ts:5,95-103` |
| C8 | Doctor runs at launch in every repo, but only a non-zero exit stops the launch. WARN lines are not restated in the launch summary | `src/references/launch-gate.md:37`; `scripts/doctor.ts:288-322` |
| C9 | Repo-local parity checks hardcode `ok: true`, because CI cannot reach the private mercure repo to refresh the snapshot | `scripts/checks/vcode-parity.check.ts:13-24` |
| C10 | #1402's plan already owns the contract half: `schema_version`, `DOC_CONTRACT_SUPPORTED_SCHEMA_VERSION = 1`, a fall-back-and-say-why loader (consumer, then installed mercure, then bundled), and a drift line in the per-turn doc-health signal | `.blackhole/plans/issue-1402.md` (Objective; Loader contract) |
| C11 | Mercure publishes no `schema_version` or contract file as of 9.18.0. A grep of the plugin cache finds none | `grep -rl schema_version ~/.claude/plugins/cache/mercure/mercure/9.18.0` (no hit) |
| C12 | The alignment audit is `status: draft` with `last_updated: 2026-08-11`. A snapshot refresh needs a tree laid out as `mercure-plugin/rules/references/`. The plugin cache root has the same files one level up | `documentation/audits/documentation-framework-alignment.md:1-7`; `scripts/lib/mercure-vcode-snapshot.ts:61,86` |

## 3. Options

### Option A: the quick plan as written (repo check plus doctor WARN)

`MERCURE_SUPPORTED_RANGE = {min, max}` goes in `facts.ts`. It feeds an advisory `V-MPARITY-03` in
`vcode-parity.check.ts` (snapshot vs range, snapshot vs sync record) and a WARN `D-MERCURE-01` in
`doctor.ts` (installed mercure vs range).

- **Consequences.** About 2 h of work, with no dependency on #1402. Doctor does ship, so consumer
  repos get some signal. But the main check stays repo-local (C3). The doctor WARN is printed and
  never restated (C8), which is how a campaign "misses it" today. The range becomes a third
  hand-kept copy of the watermark (C4), with a `max` that must be bumped every mercure release.
  It never ties into the contract version (C10).
- **Strongest case for A.** It is planned, small and already in the queue. Doctor runs in every
  repo at every launch, so on paper it *is* global. A plain `{min, max}` is the issue's own
  wording ("declares a supported range"). It ships the visible part now instead of waiting on
  #1402.
- **Why not.** A only meets the owner's "all campaign" in the letter. The one place it is
  global is a WARN line the launch protocol does not restate. Its main deliverable runs only
  here. It adds a copy of the watermark instead of making the shipped plugin the owner of the
  fact, which is the "better aware" part. Reusing A's pieces costs nothing: the version
  comparison and the C7 reader carry straight into B.

### Option B (recommended): ship the watermark and surface it at every campaign start

1. **The plugin knows what it was reviewed against.** One shipped record, `scripts/lib/`
   (e.g. `mercure-compat.json`: `reviewed_mercure_version`, `reviewed_at`), is the single source.
   `prj-mercure-sync` reads and bumps it instead of the `mercure-sync.md` frontmatter field, which
   is retired and replaced by a citation (one source, C4). The snapshot keeps its own
   `mercure_version` as a record of what produced it.
2. **Every campaign start compares.** `run-context.ts` (C6) reads the installed mercure through
   the existing `plugin-drift.ts` readers, given a marketplace parameter (C7). The Claude row and
   cache are read first, then the Cursor local plugin (C5). It prints one `warn:` line when the
   installed mercure's `major.minor` is newer than the reviewed one. Patch releases stay quiet;
   a reviewed version newer than the installed one is silent too, because the loader's
   fall-back covers that case. The line names both versions, the effect ("doc-framework changes
   may fall back to blackhole defaults, `V-INT-01`") and the fix ("`prj-mercure-sync` in the
   blackhole repo"). The record carries `companions.mercure: {installed, reviewed, unreviewed}`,
   and the status page shows it from `run-context.json`, which `report.ts` already reads.
3. **Once #1402 lands, the contract outranks the version number.** `run-context.ts` calls #1402's
   `resolveDocContract`. When it fell back (`fellBackBecause`: unsupported `schema_version`,
   invalid file), that reason becomes the warn line. When the contract resolves and is supported,
   the version line goes down to the record only. Mercure can then bump minors freely without
   noise. The supported range is #1402's `DOC_CONTRACT_SUPPORTED_SCHEMA_VERSION`, cited and never
   copied.
4. **Fail-safe.** No mercure found on the host, an unreadable manifest, or an unknown host means
   no line and `installed: null` (C1, C2). The exit code never changes. The check is not a gate.

- **Consequences.** Every campaign in every repo, this monorepo included, sees drift on the
  launch screen. The blackhole repo's own campaign sees it too, so the maintainer gets the
  prompt to run the sync without an audit. Only one fact is hand-maintained. About half a
  day for the version half, plus about 1 h of wiring once #1402 merges. Cost: a soft
  dependency on #1402, one more launch-summary line in campaigns where mercure is ahead, and the
  `prj-mercure-sync` skill edits its watermark step (SKILL.md steps 1 and 10).

### Option C: symptom-only, no version comparison at all

Drop version numbers. At campaign start, count the consumer tree's `detect-doc-schema.sh`
`ambiguous` results and #1402's contract-drift paths, and surface that count as the drift signal.

- **Strongest case for C.** Version numbers are a proxy. The harm is the shape mismatch itself.
  C fires only when something actually broke, never on a harmless mercure release. It also works
  where mercure is not installed on the host but the consumer tree was written by it, as on
  Cursor or cloud, or for a repo maintained by another person's mercure. That case is invisible
  to A and B.
- **Why not.** C reports the damage after it has happened, one file at a time, which is
  the "silent" behaviour the issue describes. It cannot tell the maintainer which mercure release
  to review. And until mercure publishes a contract (C11), its only input is the `ambiguous`
  fallback that already exists today. Its useful part, the contract-drift reason, is already in
  B step 3 through #1402.

### Considered and set aside: consumer campaigns file an upstream issue on the blackhole repo

Strongest case: a warning line can be ignored, and a forge issue cannot. Every campaign that sees
drift would upsert one `[Upstream] mercure X unreviewed` issue, so the maintainer queue fills
itself. Set aside for the concept. It makes a consumer campaign write to a second repo, with
different forge auth and possibly another owner's repo. ADR-063 already holds that blackhole never
assumes things about a consumer repo, and the reverse direction deserves the same care.
The blackhole repo's own campaign already sees the B line at launch. This is open question 1.

## 4. Recommendation

**Option B.** Confidence: medium-high. Reversibility: easy. It is advisory, there is no new gate
and no new V-code, and removing it means deleting one warn line and one record field.

It answers the three parts of the owner's comment directly. "All campaign" holds because the line
comes from the shipped `run-context.ts`, which every campaign runs at launch step 2. "How you miss
it" is fixed because the launch gate restates that line verbatim (C6), unlike doctor WARNs (C8).
"Better aware" holds because the reviewed-against fact moves into the shipped plugin (C3, C4).

Sequencing:

- (a) The version half ships alone and needs nothing from #1402.
- (b) The contract half is one call to #1402's loader, added in #1402's PR or right after it.
- (c) The snapshot and alignment-audit refresh against 9.18.0 stays a maintainer
  `prj-mercure-sync` run, as in the old plan. The new launch line is what triggers it.
  Optional small enabler: let `mercure-vcode-snapshot.ts` accept a plugin-root layout (C12), so
  the refresh can read the installed cache instead of a private clone. Include it only if the plan
  stays within effort 3.

Dropped from the old plan: `V-MPARITY-03` (repo-only, and B's launch line covers it) and
`D-MERCURE-01` (a second copy of the same comparison in a place the protocol does not restate).
The `{min, max}` range is dropped too: the watermark plus a `major.minor` rule replaces a
hand-bumped `max`.

Record the owner's comment as a ruling in `documentation/reference/product-principles.md` in the
implementing PR. Suggested gist: compatibility awareness lives in the shipped plugin and surfaces
in every campaign, never only in blackhole-repo checks. That way `V-RULE-01` keeps later diffs
from drifting back to repo-local checks.

## 5. Story Impact

- **Blackhole repo:** there is no user-story catalog (no `documentation/user-stories/`, and no
  `US-XX-NN` id outside ADR-016's plan and a monorepo reference in ADR-063). No story is edited,
  retired or created. The behavior change is documented in `src/references/run-context.md`
  (a new paragraph beside "Plugin version", lines 73-75) and `src/references/launch-gate.md` step 2.
- **Monorepo (consumer):** no code change and no story touched. Its campaigns gain one advisory
  launch line.

## 6. ADR

**Needed: yes, one decision record.** It decides which plugin owns which compatibility fact and
where drift surfaces, across every consumer repo.

- Preferred home: a section of #1402's ADR (shared doc contract consumption), because the
  supported `schema_version` range is #1402's and this is how its drift reaches the owner.
- If #1406 lands first, it takes its own number.
- Free range on `origin/main` (9ddde441): files run to ADR-065, with ADR-062 absent from main.
- Already reserved elsewhere:
  - ADR-062 by the multi-repo campaign branch (commit `2ddd7601`, not on main)
  - ADR-066 by #1392's plan
  - ADR-067 by #1357's plan
  - #1402's plan takes the next free number at implement time
- ADR-068 and up are unclaimed by blackhole plans. The ADR-068/070/074 mentions in
  `documentation/audits/` are mercure's own ADRs.
- Not claimed here.

## 7. Open questions for the owner (only ones that change the work)

1. **Upstream filing.** When a consumer campaign sees an unreviewed mercure, should it also
   upsert one issue on the blackhole repo, or is the launch line plus the status-page row enough?
   *Recommended: line only.* Filing adds cross-repo writes and auth handling, about +1 day.
2. **Breadth of "all".** Mercure only, or every external contract blackhole consumes (for example
   the vendored shadcn skill), behind one companion list? *Recommended: mercure only now.* The
   record is keyed by companion name, so a second entry later is data, not code. A generic
   registry today would have one consumer (`V-YAGNI-03`).

## 8. Concept card

1. Problem: the installed blackhole plugin cannot tell which mercure it was reviewed against
   (9.16.1, a fact kept only in `documentation/`), so mercure 9.18.0's framework changes reach
   every campaign silently.
2. Proposal (Option B): ship that watermark inside the plugin. At every campaign start,
   `run-context.ts` compares the installed mercure (and, once #1402 lands, its contract
   `schema_version`) and prints one restated `warn:` line plus a status-page row. It never blocks
   and skips silently without mercure.
3. Ask: approve B over the repo-local quick plan, and choose whether consumer campaigns also file
   an upstream issue on the blackhole repo (recommended: no).
