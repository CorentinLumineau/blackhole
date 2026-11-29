---
type: plan
summary: "Disposition for #1521: the roadmap generator and its acceptance are on main; the status-page display slice scores below the Pareto floor, so close"
status: current
review_trigger: "on issue-close #1521"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1521 (consumer roadmap from the scores)

## Objective
Disposition: **close #1521 as met on origin/main 9ddde441; do not implement the one remaining Proposal bullet now** (Pareto gate, Step 5). The remaining work is a display-only follow-up whose score is below the campaign floor of 30.

### Acceptance versus origin/main (verified)
| Acceptance / Proposal item | State | Evidence |
|---|---|---|
| A changed ranking updates `roadmap.md` in the checkpoint PR; an unchanged ranking leaves the file untouched | done | `scripts/roadmap.ts` (slice 1, #1606, hardened #1610) calls `syncRoadmap`, which returns `unchanged` and writes nothing when the body matches (`scripts/lib/roadmap/sync.ts:93-111`); `src/references/phase-loop.md:14` runs it before the checkpoint commit, so the change rides the checkpoint PR |
| Snapshot tests for the renderer, incl. dependency ordering and the owner-only table | done | `scripts/lib/roadmap/render.test.ts` (193 lines), `sync.test.ts` (194), `scripts/roadmap.test.ts` (76) |
| Now/Next/Later, rank, gain, effort, priority, depends on, why; owner table; counts per app | done | `scripts/lib/roadmap/render.ts` `buildRoadmap` / `renderRoadmapBody` |
| Order: dependency waves, then priority, effort, oldest | done | delegated to `orderIssues`/`waveOf` in `scripts/lib/pareto-order.ts` |
| `documentation/INDEX.md` row upserted | done | `upsertIndexRow` in `sync.ts` |
| Config keys `roadmap.enabled` / `roadmap.path` | done, with one deliberate deviation | `config-template.md:55-56`: no default path (the framework never picks one), so absent `roadmap.path` is a no-op; `enabled` follows `docs_governance.enabled` |
| "Show the same top of the roadmap on the status page and in `campaign-status.ts`" | **not done** (Proposal bullet, not in Acceptance) | `config-template.md:366` already records it as "a later slice"; only the launch-summary Roadmap row (`roadmap-row.ts`, #1559) exists |

## Pareto gate (Step 5)
Remaining slice: Gain 3 (the roadmap file already exists and is readable; the page would only repeat its top 5, and the launch-summary Roadmap row already shows the top 5 at launch). Effort 4 (a dataset id, a template panel plus `bh-template-version` bump 10 to 11, `StatusReport` field, dashboard section, config gate helper, docs, tests, build twice). Priority = 3 x (11 - 4) = 21, below 30. Even at the issue's own stored score (gain 4, effort 5) the priority is 24. Recommendation: close #1521 and file the display slice as a new low-priority issue (`pareto:P4`) only if the owner wants it, rather than keeping a half-done tracker open.

## Touch-Paths
N/A — no change recommended. If the owner overrides the disposition, the follow-up slice would touch only:
- `scripts/lib/roadmap/render.ts` (a pure `roadmapTop` over `buildRoadmap`, reusing `ROADMAP_TOP` from `scripts/lib/campaign-status/roadmap-row.ts`) and `scripts/lib/roadmap/sync.ts` (extract a non-throwing `roadmapEnabled(config)` from `resolveRoadmapTarget`, V-DRY-01)
- `scripts/lib/campaign-status/{types,report,data,dashboard}.ts` (additive `roadmap_top` on `StatusReport`; `roadmap` in `STATUS_DATASET_IDS`; `renderRoadmapSection` in `formatDashboard`), with their `*.test.ts`
- `templates/status-dashboard/index.html` (panel following the `pending` panel pattern, version 10 to 11) and `scripts/lib/campaign-status/dashboard-template.test.ts`
- `src/references/status-page.md`, `src/references/config-template.md:366`, plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None for this disposition. The follow-up would update `status-page.md` (dataset list, template version rule) and `config-template.md` (the `roadmap` row of the launch-config table); it adds no new `documentation/` file.

## Codebase Conventions
- The roadmap order is `pareto-order.ts`'s; display code ranks nothing itself (`roadmap-row.ts` header comment).
- Status-page data is additive on `StatusReport`, one `<id>.json` per `STATUS_DATASET_IDS` entry, rows flat (`data.test.ts` "every dataset is an array of flat objects").
- A new template panel bumps `bh-template-version` (`status-page.md:228`) and the pinned value in `dashboard-template.test.ts:27`.

## Task Steps
1. Orchestrator: close #1521 with a comment citing the table above (acceptance met by #1606/#1610, #1559).
2. Optional, only if the owner asks: open one new issue for "show the roadmap top on the status page and in `campaign-status.ts`" carrying the Touch-Paths above.

## Task Breakdown
- [ ] **Close #1521** — **AC**: `gh issue view 1521 -R CorentinLumineau/blackhole --json state` reports `CLOSED` and the closing comment cites `scripts/lib/roadmap/sync.ts` and `src/references/phase-loop.md:14`; no source file is modified.

## Owner note (relayed 2026-11-29): all campaigns, plugin awareness
The roadmap generator is already campaign-generic: `scripts/roadmap.ts` reads only the campaign's own `queue.json` and `config.json`, so every consumer repo gets it by setting `roadmap.path`. The one awareness gap is silence: an absent `roadmap.path` is a no-op with no hint. If the owner wants that closed, the cheapest slice is one clause on the launch-summary Roadmap row (`scripts/lib/campaign-status/roadmap-row.ts`) naming the configured path or "not configured: set roadmap.path", folded into the same optional follow-up issue as the status-page panel (priority stays below 30 alone; as a bundle it is still display-only). The close disposition above stands.
