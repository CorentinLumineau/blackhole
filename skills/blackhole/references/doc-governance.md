---
description: campaign writes to consumer-repo documentation/ — search-before-write, canonical naming, lifecycle frontmatter, supersede-on-overwrite
globs: ["documentation/**"]
alwaysApply: false
---

# Doc Governance

Gated by `docs_governance.enabled` (on by default): inert when it does not resolve to `true` (per
`config-template.md` § `docs_governance` resolution — this whole file is inert). Every obligation below is
advisory (`V-DOC-GOV-01..04`) — see `blackhole-vcodes.md` for enforcement weight.

## Search-Before-Write

Before creating a new file under a consumer repo's `documentation/` tree: grep the target
folder (and `documentation/INDEX.md` if present) for an existing doc covering the same
concern. If a match exists, update it in place — do not create a new file (`V-DOC-GOV-01`).

## Waiting Behind a Code Merge

A document that waits for a code merge describes code that can still change. Once the code is merged, read the
document again against `target_branch` and correct it before it merges.

## Canonical Naming

One file per concern, named `{concern-slug}.md` — never date-stamped. A spec or a plan never shares a file with another concern, because lanes would then edit one file at the same time; indexes, logs and journals are aggregates by design. Slug derivation SSOT:
`scripts/lib/concern-slug.ts` (`deriveConcernSlug`, `planTargetPath`, `reviewTargetPath`, `analysisTargetPath`). Two
exemptions keep a filename prefix ahead of `{concern-slug}.md`: ADR files, which keep their
sequential identifier (`ADR-{NNN}-{slug}.md`), and durable research notes under
`documentation/investigations/`, which keep the `research-` prefix
(`research-{concern-slug}.md`, ADR-033) to stay distinguishable from `investigate` route notes
sharing the same folder. A filename with a `-YYYY-MM-DD` suffix is the trigger condition for
`V-DOC-GOV-03`.

## Lifecycle Frontmatter

Every doc under `documentation/` carries this frontmatter:

```yaml
---
type: brainstorm | research | adr | analysis | plan | reference | implementation | review | runbook | diagnosis
summary: "One-line summary — the same text as this doc's documentation/INDEX.md row"   # optional — falls back to the first H1
status: current | deprecated | archived
supersedes: <path>          # optional — only when replacing an earlier doc
review_trigger: "on ADR acceptance" | "on release" | "quarterly" | "on file change" | "on rule update"
created: YYYY-MM-DD
last_updated: YYYY-MM-DD
related: [<path>, ...]      # optional
---
```

| Field | Required | Notes |
|-------|----------|-------|
| `type` | Yes | Drives folder placement and search heuristics. The allowed values are `frontmatter.type` in the resolved contract; `diagnosis` is a root-cause report |
| `summary` | No | One-line summary, JSON-quoted (same convention as `review_trigger` below) — ADR-031 Phase 1 (issue #811): the doc's own copy of its `documentation/INDEX.md` row summary, source-derived for `scripts/generate-doc-index.ts`; when absent or empty the row falls back to the doc's first H1 (`\|` replaced with `/`) |
| `status` | Yes | `current` = live; `deprecated` = superseded but kept for traceability; `archived` = historical only |
| `supersedes` | Conditional | Required when replacing an existing doc's content with a different approach |
| `review_trigger` | Yes | What event obliges a re-read; agents use this when touching related code |
| `created` / `last_updated` | Yes | ISO dates; `last_updated` mirrors meaningful content edits, not whitespace |
| `related` | No | Cross-references for graph navigation; the planner populates it on a plan from its advisory related-documentation lookup (`scripts/doc-related.ts`), citing only docs it opened |

The lifecycle keys listed in the resolved contract's `lifecycle.required_keys` (§ Doc Contract)
are required — any absence is `V-DOC-GOV-02`, reported per doc with the missing key names
(`scripts/checks/doc-health.check.ts`). `summary`, `supersedes` and `related` are optional.
The `status` vocabulary and who transitions it: § Status Vocabulary and Transitions.

**`review_trigger` grammar (advisory).** The value is free text or the enum above, except one
machine-readable issue-keyed form, `on issue-close #N`, which a doc written because an issue
obliges its re-read should use instead of free text such as "when #5228 closes". The grammar's
SSOT is `scripts/lib/review-trigger-grammar.ts`; `V-DOCHEALTH-03` lists any value that names an
issue and a close/merge but is not that exact form. Nothing evaluates the trigger against the
forge, and the lint never blocks.

An instantiated companion-file template — currently only `documentation/reference/journeys.md`
(`${BLACKHOLE_PLUGIN_ROOT:-.agents/skills/blackhole}/templates/companion-files/journeys.md.template`) — may carry `status: template` instead of
one of the four values listed above. This is already accepted, not a new exception granted
here: `doc-health.check.ts`'s `V-DOC-GOV-02` check (`findMissingFrontmatter`,
driven by its `LIFECYCLE_KEYS` table) only checks the `status` key's **presence**, never its value
against an enum, so `status: template` has always passed. This is a scoped, one-off exception
for companion-file templates only, not a general loosening of the `status` enum: the value
signals the file is unfilled placeholder content, and the owning hunt-kind band (`ux-coherence`)
is the one consumer that treats it as not-yet-ground-truth (`${BLACKHOLE_PLUGIN_ROOT:-.agents/skills/blackhole}/templates/companion-files/README.md`
§ `journeys.md` hunt-kind gate).

## Supersede-on-Overwrite

When a diff substantively replaces a doc's content with a different approach (not a minor
update to the same approach): mark the old doc `status: deprecated` and leave it in place —
never delete it — then create or update the new doc with `supersedes: <path-to-old-doc>` in
its frontmatter. Skipping this on a substantive replacement is `V-DOC-GOV-04`.

**Archival terminus (curate-equivalent)**: both docs remain indexed while the old doc is
`status: deprecated`. When `last_updated` on a deprecated doc exceeds
`thresholds.deprecation_window_days` (§ Doc Contract, 90 days by default),
transition it to `status: archived` and update its root `documentation/INDEX.md` row to match.
`archived` is a status, not a location: the doc may stay in place and keep its index row.
Relocating it to `documentation/<archive segment>/<original path under documentation/>` (the
segment is `archive.segment` in § Doc Contract, `_archive` by default; preserving its
concern slug) and dropping its root index row, since a relocated doc is never indexed as live, is
optional curation. Deprecated docs that never cross the window stay in place — archival is not
an automatic delete; the owner is the orchestrator-filed `docs-lifecycle` implementer task
that runs `scripts/doc-curate.ts --apply`, while mercure `/x-docs curate` stays the
interactive tool for a human. A doc stays in place while anything outside `documentation/` cites it, or while
a file or directory there cannot be read; the plan's `skipped` list gives the reason.

## Doc Contract

The lifecycle keys, doc types, statuses, health thresholds, the archive terminus and the index columns are data, not prose:
`scripts/lib/doc-contract.ts` (`resolveDocContract`) resolves one contract per campaign. The
first valid file wins, in this order: the consumer's own `documentation/schema/doc-contract.json`,
the active mercure's `schemas/doc-contract.json` under its plugin root (located by
`scripts/lib/mercure-install.ts`), then the bundled `scripts/lib/doc-contract.default.json`. A file that is not
valid JSON, carries a wrong type, an unsupported `schema_version` or an absolute or `..` archive
prefix is rejected with a reason and the next candidate is tried; it never fails the run. Unknown
keys are ignored, and a section a file omits takes the bundled value. Falling back is drift: the reason
is one `V-DOCHEALTH-03: doc contract fell back` entry in `doc-health.json` `detail`, also when mercure is
installed but has no contract file. The optional
`decision_record` section declares the decision record's fields, kinds, per-kind outcomes and
decision-log columns that `scripts/decision-journal.ts` checks each projected row against.

Agents read the resolved contract from `doc_contract` (`source`, `path`) in `.blackhole/doc-health.json`; the file it names is the SSOT for the required keys: `lifecycle.required_keys`, or `frontmatter.required` in a mercure file. A `null` path, or an absent file or field, means the bundled `scripts/lib/doc-contract.default.json`.

| Field | Meaning |
|---|---|
| `schema_version` | Integer; the loader supports 1 to 4, and a newer one whose `backward_compatible_since` is 4 or lower |
| `lifecycle.required_keys`, or `frontmatter.required` | Frontmatter keys whose absence is `V-DOC-GOV-02` |
| `frontmatter.type`, `frontmatter.status` | Allowed values; doc-health lists a doc outside them |
| `adr.status` | Allowed ADR statuses, compared without case |
| `thresholds.*` | `single_doc_lines`, `root_index_rows`, `tree_files_advisory`, `deprecation_window_days` (§ Doc-Tree Health Signal) |
| `archive.segment`, `archive.legacy_prefixes`, or `archive_dir` | A path is archived when any segment equals `segment` or it starts with a legacy prefix (defaults `_archive`, `milestones/_archived/`) |
| `index.root_columns`, `index.adr_columns`, or `index.root.columns`, `index.decisions.columns` | Declared for the contract's schema; the bundled default is pinned by test and `scripts/detect-doc-schema.sh` keeps its own hard-coded headers, so nothing reads a consumer override yet |

`isArchivedDocPath(relPath, rule?)` is the single archive predicate; callers pass the resolved rule where they have one (curate, related, migrate, doc-health, carry step, roadmap sync, lifecycle sweep and apply, own-tree root-index generator CLI without installed-mercure candidates).
The contract decides what doc-health reports. What the campaign writes stays code-owned
(`LIFECYCLE_STATUSES`, `STATUS_ALIASES`, `ADR_STATUS_ENUM`); decision record in ADR-077.

## Status Vocabulary and Transitions

The lifecycle `status` of a doc under `documentation/` is one of `current`, `deprecated`,
`archived` (SSOT: `LIFECYCLE_STATUSES` in `scripts/lib/doc-status-vocabulary.ts`). Two scoped
exemptions: ADR files keep their own enum (§ ADR Status Enum) and `status: template` marks an
unfilled companion-file template. An optional `outcome:` frontmatter key holds one token for how
a doc ended: `implemented` or `not-planned`; INDEX rows and `V-DOCHEALTH-04` ignore it.

Aliases are collapsed to the enum at creation (`STATUS_ALIASES` in the same module): `draft`
becomes `current`; `final`, `actioned`, `done` and `decided` become `current` plus
`outcome: <original word>`. Unknown values are left untouched and listed by the `V-DOCHEALTH-03`
advisory.

| Transition | Owner |
|---|---|
| alias collapse | carry step, on every verbatim `new_file` it promotes (outside `documentation/decisions/ADR-*`) |
| `current` to `deprecated` | the implementing diff, per the supersede-on-overwrite rule above |
| plan closure (`current` to `archived`, `outcome: implemented`, file left in place) | carry step, in the PR that closes the plan's issue; a PR that leaves it open passes `--issue-stays-open` and the plan stays `current` |
| stale `current` plan to `archived` plus `outcome` (forge-confirmed) | `doc-lifecycle-sweep.ts --apply` |
| `deprecated` to `archived` | curate (see Archival terminus above) |

A plan carried with the wrong `--issue-stays-open` setting: delete the target on the branch and carry again, because a
plan the PR already changed is preserved. The carry writes the staged copy, so apply again any edit the PR had made to it.

## ADR Status Enum

`documentation/decisions/ADR-*.md` files use a dedicated status enum instead of the generic
`current | deprecated | archived` schema declared above:
`status ∈ {accepted, superseded, deprecated}`. This preserves the plurality-observed spelling
and the industry-standard ADR lifecycle term ("accepted" signals a decision was actively made)
— see
`.blackhole/plans/issue-324.md`'s Design Decision for the full rationale and rejected
alternative.

The enum is enforced across three surfaces, each with a different tolerance for the value's
shape:

- **Frontmatter `status:`** — a bare enum token, exact case (`V-ADR-01`).
- **`documentation/decisions/INDEX.md`'s `status` column** — a bare enum token, exact case,
  equal to the file's frontmatter value (`V-ADR-02`). On an ADR-style index header (`ADR | Title |
  Status | Date`, optionally `| Traceability`), the column is found by header name and only the
  cell's leading word, past any `*`/`_`/backtick emphasis, is compared, case-insensitively
  (`**Superseded by ADR-030**` matches `superseded`).
- **An in-body `## Status` section** — optional (present on a subset of ADRs); when present,
  it carries human prose evidence (e.g. "Accepted — 2026-07-21 (shipped in v0.15.0: ...)") that
  must never be flattened to a bare token. Only its **leading token** is checked, and only for
  agreement with frontmatter, case-insensitively (`V-ADR-03`). Absence of the section is not a
  failure.

Enforced by `scripts/checks/adr-status.check.ts`.

### ADR Shape Conformance — advisory by decision

`V-ADR-08` (`scripts/checks/adr-shape.check.ts`) classifies every ADR against `ADR_SHAPES`
(`scripts/lib/build/facts.ts`) and stays advisory **by decision, not by omission** (issue #741).
Blocking needs either a frozen grandfather allowlist — the `V-CONTENTGATE-03` precedent (issue
#722) has not landed, so one built here would be a second, parallel exemption mechanism
(`V-INT-04`) — or a backfill of the ~23 non-conforming ADRs, a separate initiative. Revisit once
#722 lands; until then a new ADR may drift as freely as an old one, and that cost is accepted.

## Doc-Tree Health Signal

Scope split (ADR-021 D6): this section is the **Scope-1** enforcer — blackhole's own
`documentation/` tree, checked unconditionally by `bun run verify`
(`scripts/checks/doc-health.check.ts`) and **not** gated by `docs_governance.enabled`
(the everything-else in this file governs Scope 2 — writes the campaign makes into a *consumer*
repo's `documentation/` tree, which is gated). **Scope-2** enforcement — the reviewer judgment
audit for consumer-repo trees (supersession-chain coherence, `V-DOC-GOV-01..04`) — is the sibling
section `reviewer.md` § Doc-Governance Judgment Audit, not implemented by this section.

Four thresholds, read from the resolved contract's `thresholds` (§ Doc Contract). The numbers below are
the bundled defaults, declared once in `scripts/lib/doc-contract.default.json`:

- A single doc past the **400-line single-doc ceiling** is oversized. `INDEX.md` files are
  exempt — they have their own row ceiling below instead.
- The root `documentation/INDEX.md` past the **200-row root-INDEX ceiling** means the entry
  point costs more to read than the answer it points to.
- The tree past the **500-file tree-size advisory** is a signal only — a large tree that is
  well-tiered into per-folder indexes is still healthy.
- A doc marked `status: deprecated` whose `last_updated` exceeds the **90-day deprecation window**
  is a candidate for archival.

All four are advisory (`ok: true` always, per `V-DOCHEALTH-03`) — mirrors mercure's own framing
for this exact signal, which likewise has no CI-blocking equivalent, surfacing instead through a
session-start hook rather than a hard gate.

A fifth field, `decision_log_silent_prs` (issue #717, R-12), counts merged `queue.json` issues
whose PR number never appears in `documentation/reference/decision-log.md`'s Records table —
the signal a hand-appended, never-bumped log gave no way to notice. Same advisory-only framing
as `doc_debt` (`blackhole-state.md` § Doc-Health Signal, not restated here — V-DRY-01).

A sixth field, `lifecycle_debt`, counts docs the offline report-mode sweep
(`scripts/doc-lifecycle-sweep.ts`) flags: a non-enum `status`, a plan or design still `current`
or `draft` whose issue is `merged`/`closed` in `queue.json`, or an `archived` plan whose issue is
still open. It counts unique doc paths (a doc in several buckets counts once), and non-enum
statuses count even without a `queue.json`. Advisory and visibility only; it is additive and never changes `doc_debt` or `detail`.

`--apply` archives `stale_current` docs the forge confirms closed.

### Always-On Channel (issue #499)

Determination: **Reading 2 (a real gap), verified.** Before this landed, nothing read this
signal anywhere — `doc-health.check.ts` (PR #494 / issue #462) delivered detection, but no
agent prompt or protocol step consumed it, at turn start or otherwise.

The fix is not a literal port of mercure's `SessionStart` hook: blackhole's orchestrator is one
continuous session looped across many turns, not mercure's per-invocation Claude Code CLI
session, so a `SessionStart` hook would fire once per orchestrator *session* rather than once
per *turn* — under-delivering the "every phase sees documentation debt" guarantee the signal
exists for. Instead, `blackhole-state.md` § Doc-Health Signal puts the refresh inside the
forge sync, which runs every turn, at most once a day. A step that only a reference page named was
not run for 111 days.

Scope boundary restated in one sentence: this channel only ever refreshes blackhole's own
Scope-1 `documentation/` tree by default; run with `--repo-root <consumer root>` it gives a
consumer tree the same advisory signal (row ceiling, line ceiling, an ADR file with no
`decisions/INDEX.md` row), skipping the row count for a foreign root INDEX. Judgment-based
Scope-2 enforcement stays at review time in `reviewer.md` § Doc-Governance Judgment Audit.

## INDEX.md Maintenance

The root `documentation/INDEX.md` is a single-file index of every live doc in blackhole's own
tree, in the same 5-column schema documentation/decisions/INDEX.md already uses in production:

```markdown
| path | summary | type | status | review_trigger |
|------|---------|------|--------|----------------|
| audits/foo.md | One-line summary | audit | current | on release |
```

Row `path` values are **relative to `documentation/`** (e.g. `decisions/ADR-021-....md`,
`audits/foo.md`) — distinct from `documentation/decisions/INDEX.md`'s own convention of bare
filenames relative to its own directory (a per-folder index, unambiguous within one folder
alone; the root index spans many folders and needs the folder-prefixed form).

**Generated, not hand-appended (issue #832, ADR-031 Phase 2; per-folder split #4047)**: the root
`documentation/INDEX.md` — and the per-folder `documentation/plans/INDEX.md`
and `documentation/reviews/INDEX.md` of a split folder (§ Split folders) — are **purely generated artifacts** — every row is derived
from its own doc's frontmatter (`type`/`status`/`review_trigger`, plus the optional `summary`, which
falls back to the doc's first H1), never hand-appended from a staged row fragment.
`scripts/lib/doc-index-generate.ts`'s `buildDocIndexRows` walks `documentation/` (excluding
`decisions/**`, `_archive/**` at any depth, the legacy `milestones/_archived/**`, `INDEX.md`
itself, and any split folder — replacing that folder's entries
with one static pointer row `<folder>/INDEX.md`), while `buildSubfolderIndexRows` builds each split
per-folder index using folder-relative bare paths (same convention as `decisions/INDEX.md`);
`renderFullIndexFile` / `renderSubfolderIndexFile` render the resulting tables, sorted by
`byPathByteOrder` (path order, not append/chronological order — the same sort a hand-appended
insert used to apply per-row, now applied once to the whole tree). The implementer carry-step
(`implementer.md` § Carry Staged Artifacts) regenerates the owning index wholesale whenever it
carries a `new_file` entry into `documentation/` (excluding `decisions/**`): `plans/INDEX.md` or
`reviews/INDEX.md` when that folder is split, else root `documentation/INDEX.md`
(so a consumer repo with only a root index works unchanged). A producer that wants a correct row
need only author `summary` on the doc's own frontmatter (or on the staging manifest's `new_file`
entry for an investigator note — the carry-step writes it onto the promoted note's frontmatter);
there is no second staged row file and no `append_row` manifest entry for any generated index to
author.
`bun run "${BLACKHOLE_PLUGIN_ROOT:-.agents/skills/blackhole}"/scripts/generate-doc-index.ts --check` (wired into `bun run verify` as
`V-DOCHEALTH-01`/`V-DOCHEALTH-02`/`V-DOCHEALTH-04`, all blocking) validates the root index and
every split folder's index against its own directory and fails the build the moment any
committed index and the live tree's frontmatter disagree, so there is no drift window for a
hand-edit to introduce.
Because every generated index is a pure function of the merged tree, two open PRs that both
regenerate any of them (`documentation/INDEX.md`, `documentation/plans/INDEX.md`,
`documentation/reviews/INDEX.md`) are not a V-STACK-02 overlap (ADR-055, `REGENERATED_PATHS`):
a PR that later goes conflicting on one resolves the conflict by running
`bun run "${BLACKHOLE_PLUGIN_ROOT:-.agents/skills/blackhole}"/scripts/generate-doc-index.ts --write`
(`merge-conflict-protocol.md` § Classification rule, item 1).

### Split folders

`plans/` and `reviews/` are split by what their `INDEX.md` contains, not by whether the file exists
(`classifySubfolderIndex`, `scripts/lib/doc-index-subfolders.ts`). The **pointer row** is the
`<folder>/INDEX.md` row blackhole writes into the root index.

| State | `<folder>/INDEX.md` | Effect |
|---|---|---|
| generated | blackhole's table and nothing else it cannot regenerate | split; regenerated |
| damaged | not regenerable, and it carries blackhole's table header or a merge conflict marker, or the root index has the pointer row | split; never regenerated (carry leaves it byte-identical, lifecycle apply edits only status cells); every carry that regenerates an index records a skipped entry and the index check fails on the file |
| foreign | anything else | not split; left byte-identical; its docs stay in the root index |
| absent | no regular file | not split |

An empty or title-only file is **generated** when the root index has the pointer row (there is
nothing to lose, so it is rebuilt) and **foreign** otherwise. Repair a damaged index with
`bun run "${BLACKHOLE_PLUGIN_ROOT:-.agents/skills/blackhole}"/scripts/generate-doc-index.ts --write` or by regenerating it from a clean copy.

An `append_row` for a generated index is retired and skipped. One for a foreign per-folder index is
applied like any other row, and `staged-promotion-sweep.ts` reports it carried only when the row is there.

**Row order (issue #743) — `documentation/decisions/INDEX.md` only**: that file (untouched by
the generation mechanism above) still inserts rows in sorted order, through one of two
primitives in `scripts/lib/check-common.ts` chosen by the target file's own header
(`isAdrIndexHeader`, issue #1390):

- **blackhole header** (`path | summary | type | status | review_trigger`):
  `appendIndexRowIfAbsent` dedups on the row's `path` cell and rebuilds the row block in path
  order.
- **ADR-style header** (first column `ADR`, e.g. `ADR | Title | Status | Date`):
  `appendAdrIndexRowIfAbsent` renders the staged fragment cell by cell from the header's own
  column names, then dedups and sorts on the row's `ADR-\d+` token, so a bare id, a
  link to the ADR file, and a bare filename for the same ADR count as one row.

Both sort by byte-order comparison in the shared `insertRowSorted` tail (the same rule as
`byPathByteOrder`), never `String.prototype.localeCompare`, whose locale collation can
place a row differently on another machine. Every untouched row survives byte for byte, and
concurrent carry/promotion PRs touching the same file land their new rows at different offsets
instead of the same anchor line. Since ADR filenames are zero-padded to a fixed 3-digit width,
path order and ADR-sequence order coincide for the decisions index — no separate ordering rule
is needed for that file.

**Foreign generated index (issue #1388, #4032, #4047)**: the carry step regenerates a target
index (`documentation/INDEX.md`, or `documentation/plans/INDEX.md` / `documentation/reviews/INDEX.md`
of a split folder, § Split folders) only when it is absent or a blackhole-generated index without merge
conflict markers (`isRegenerableRootIndex`, `scripts/lib/doc-index-generate.ts`). Otherwise it
leaves the file byte-identical and classifies the outcome in three ways:

- **Foreign header or custom layout, no conflict markers**: prints one `note:` line rather than
  overwriting the consumer's own index (§ Repo Convention Precedence). It emits no V-code and is
  not a skipped entry: the consumer's index is a lasting, correct state.
- **Merge conflict markers**: recorded as a skipped entry (never silently overwritten or
  reported as a consumer note).
- **Blackhole's table header with content that cannot be regenerated** (such as link-style path
  cells, prose, or a second table): recorded as a skipped entry rather than a consumer note.

Owning agent: **`implementer`** — no new agent is minted for this obligation; it reuses
`implementer`'s existing ADR-021 D2 carry-step role (the mechanism that already writes
staged/derived documentation artifacts into the tree, and now also regenerates the root index as
a byproduct of that same carry pass). Every doc under `documentation/` needs a corresponding row
(`V-DOCHEALTH-02`, blocking), every row needs to resolve to a file that still exists
(`V-DOCHEALTH-01`, blocking), and every row present on both sides must match its doc's own
frontmatter content (`V-DOCHEALTH-04`, blocking) — all three enforced unconditionally by
`scripts/checks/doc-health.check.ts` regardless of `docs_governance.enabled`, per the
Scope-1/Scope-2 split above.

The carry-step's INDEX-upsert wiring for artifacts staged outside the ADR/design route (e.g.
`investigator`'s `analyze`/`investigate`/`research` sub-modes, and `planner`'s durable plan
staging) — previously a residual gap tracked as a fast-follow — is closed as of issue #832: those
producers author `summary` directly on their `new_file` manifest entry instead of staging a
second root-INDEX row fragment.

## Repo Convention Precedence

When the target consumer repo already documents its own frontmatter/lifecycle convention for
`documentation/` (e.g. its own `CONTRIBUTING.md`, `documentation/README.md`, or a rule file),
follow that repo's convention instead of imposing the default schema above (`V-INT-01`). The
four-field default schema in this rule applies only when no repo-specific convention is
discoverable.

Precedence detection covers **both** artifact layers a consumer repo may already have adopted
mercure's own conventions for: `documentation/decisions/INDEX.md`'s table header, and an ADR
file's frontmatter block. The comparison logic — column lists, discriminator keys, and
normalization rules — is not restated here; `scripts/detect-doc-schema.sh` is the SSOT (cited
as cross-reference, not invoked by prose-only consumers of this rule, same pattern as
`scripts/detect-frontend.sh` in `reviewer.md`'s V-ADA-04 keyword SSOT).

Outcome contract, per artifact layer (`foreign` applies to the index layer only):

- **File/ADR absent**: fall back to blackhole's own schema. No `V-INT-01` — there is nothing
  to diverge from yet.
- **`schema=mercure` or `schema=blackhole`**: the detected schema wins — emit in that schema,
  matching the repo's existing convention exactly.
- **`schema=foreign`** (index layer): the header carries every column of one known schema plus
  extras or in another order. The consumer owns the format: preserve its columns and append rows
  in its existing shape; never regenerate the file in blackhole's schema, and emit no `V-INT-01`
  (the consumer's convention is being followed). Near-variant headers (a subset of one known
  schema's columns) stay `ambiguous`: a subset threshold would suppress the `V-INT-01` WARN on
  an unrelated table. The planner reads the header cells itself; the detector has no `--columns` flag.
- **`schema=ambiguous`**: fall back to blackhole's own schema **and** emit a `V-INT-01` WARN
  citing the offending `file:line` (the malformed/partial header or frontmatter block that
  produced the ambiguous result) — the misfire must be visible, never silent (ADR-012 R6).
<!-- GENERATED by scripts/build.ts from src/references/doc-governance.md — do not hand-edit -->
