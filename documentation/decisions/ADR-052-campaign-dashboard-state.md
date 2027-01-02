---
type: adr
summary: "The campaign dashboard is generated on every refresh from campaign state with no hand-kept file: the scope lives in config.json campaign_scope, the owner's decisions in owner-decisions.json (both written only by scripts/campaign-record.ts), the headline and the blockers in the checkpoint's ## Headline and ## Blocking the run sections with a generated fallback, workstreams in status_page.streams, and everything else (stage board, moves, links, config rows) is derived from the one StatusReport rendered by --html, --json, and the text dashboard (hosted ArtifactData publication retired 2026-12-29)"
status: accepted
review_trigger: "on a new fact the status page must show, or on a change to who answers owner gates"
created: 2026-11-13
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-048-github-rest-forge-channel.md
  - documentation/decisions/ADR-049-branch-state-store.md
  - documentation/reference/product-principles.md
  - src/references/status-page.md
---

# ADR-052: Campaign dashboard state

## Status

Accepted, 2026-11-13 (owner-approved design on issue #1145, ruling R-006).

## Context

The owner approved a campaign dashboard and asked for it to be produced on every run. In the
pilot the page read nine datasets built by a throwaway script from `queue.json`, live forge calls
and a hand-kept JSON file holding the headline, the blockers, the scope, the decisions log and an
issue-to-workstream list. A hand-kept file goes stale the first turn nobody edits it, and a
resumed session cannot tell which of its lines still hold.

## Decision

Each fact has one home, chosen by who writes it and how often:

| Fact | Home | Why there |
|------|------|-----------|
| Scope | `config.json` → `campaign_scope.entries` | The launch configuration gate already writes `config.json` and is where the owner states the scope; a mid-run change is a reconfiguration of the same thing. Structured (`kind`, `text`, `set_at`, `reason`, `refs`, `filter`) so the board can place a parked issue without parsing prose |
| Decisions | `owner-decisions.json` | An append-only log is not configuration. A separate file keeps `config.json` small and lets the record script append without rewriting the config |
| Headline, blockers | checkpoint `## Headline`, `## Blocking the run` | They describe this turn and are rewritten every checkpoint, exactly like `## Notes`. Free text by nature, so a section; a generated fallback covers a checkpoint that has none |
| Workstreams | `status_page.streams` (labels, milestone or epic parent, plus overrides) | A rule instead of a list, so a new issue lands in a stream without anyone editing state. Absent ⇒ one stream |
| Board stage, moves, links, config rows | derived in `scripts/lib/campaign-status/` | Already in the queue, the forge and `config.json`; recording them would create a second source |

Scope and decisions are written only by `scripts/campaign-record.ts` (atomic, validated,
idempotent), never by hand-edited JSON. Every renderer (`--json`, `--data`, `--html`, the text
dashboard) reads one `StatusReport`. The board reads the review label, CI and mergeability of at
most 15 open PRs over GitHub REST; offline it says "not checked" instead of guessing.

## Alternatives

- **Everything in the checkpoint.** One file, but the checkpoint exists only while work is in
  flight and is rewritten each turn, so a decisions log or a scope set at launch would be lost or
  copied forward by hand every turn.
- **A single `campaign-record.json` for scope and decisions.** Fewer files, but it splits the
  scope from the configuration gate that sets it, against the issue's acceptance criterion that
  `config.json` or the checkpoint holds the scope.
- **A hand-list of issues per workstream.** What the pilot did; it is the file this ADR removes.

## Consequences

- An existing campaign keeps working: absent records render as "Scope not recorded", no
  decisions, and a generated headline and blocker list.
- A dashboard published with the previous template is rewritten on its next refresh: missing
  dataset documents are created, the old ones deleted with the page rewrite, and hand edits to
  the stored page are carried over (`status-page.md` § Refresh procedure).
- A refresh online costs three REST reads per open PR, capped at 15 PRs.

## Post-acceptance amendments

### 2026-12-29 — Retire hosted `ArtifactData` publication (#4048 Q2, #4064)

Per #4048 (Q2, `documentation/audits/analysis-over-engineering.md` finding #10), decided by the
agents from R-006 and ADR-052, and issue #4064, the hosted status-page publication layer is
retired:

- **Removed**: `--db-batch` and `--data` CLI modes, `scripts/lib/campaign-status/data.ts`,
  `scripts/status-probe.ts`, `templates/status-dashboard/` (`index.html` and `src/`),
  `scripts/lib/build/status-dashboard.ts`, `.blackhole/status-artifact.json` probe/tracking
  plumbing, and the hosted publication procedure in `src/references/status-page.md`.
- **Kept unchanged**: the single-source `StatusReport` state homes in § Decision
  (`config.json` → `campaign_scope.entries`, `owner-decisions.json`, checkpoint `## Headline` /
  `## Blocking the run`, `status_page.streams`, `status_page.links`, `status_page.enabled`),
  all writers in `scripts/campaign-record.ts`, and the static `--html`
  (`scripts/lib/campaign-status/html.ts`), `--json`, and text dashboard renderers.
- **R-006 alignment on `--html`**: `scripts/lib/campaign-status/html.ts` (with
  `html-styles.ts` and `html-details.ts`) was brought into full compliance with ruling **R-006**
  (`campaign-dashboard-at-a-glance`): one progress bar in the header, "Your move" beside "Blocking
  the run", a five-column stage board at desktop widths, pale panels with a small radius and plain
  bordered cards, and status colours on numbers and status words only (no coloured left border,
  status pills, uppercase letter-spaced labels, dashed outlines, gradients, shadows, emoji, or
  second accent block).
- **Accepted tradeoffs of retiring hosted publication**:
  - *Live in-browser staleness*: the static page cannot flip to `STALE` in the browser after it is
    written; mitigated by printing the UTC render timestamp and `STALE_AFTER_HOURS` threshold
    directly in the header beside last activity so a stale file cannot look live.
  - *Cross-machine access*: `.blackhole/.tmp/status.html` is a local file rather than a hosted URL
    openable from another machine.
  - *Interactive workstream filter*: the static board shows all streams together (Workstreams table
    still summarizes per stream).
  - *Cursor canvas / hosted artifact embedding*: retired along with the hosted publication path.
