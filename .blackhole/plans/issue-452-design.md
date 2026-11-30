---
issue: 452
track: design
plan_base_commit: 4446419493e5e7a11edf5f111d1d19d18220383e
task_type: feature
status: ready
---

# Design Note — Issue #452

**No hunt kind scans the backlog — duplicate, stale-referent and low-info triage are absent**

## 1. Requirements Framing

Derived from GitHub issue #452 (UNTRUSTED-FORGE-DATA), `.blackhole/plans/issue-452-research.md`
(turn 9 investigator research, `confidence: 90`), and `queue.json` route revision 1
(`task_type: feature`, `needs_design: true`, `needs_research: true` landed, `docs_impact: true`,
`security_review_required: false`, `plan_mode: full`).

**Problem (issue body)**: All nine default kaizen hunt kinds scan code, documentation, merged
campaign output, or campaign metadata — none walks **open forge issues** as primary territory.
Blackhole deduplicates incoming issues against `queue.json` at ingest but never compares two open
issues for overlap, never verifies named paths/symbols still exist, and never enriches sparse bodies
before Handle/confidence gates.

**North star**: A backlog-clearing engine that never inspects its own backlog is a structural
omission (issue body; `mercure-parity-surface.md` §5b Priority 48 / PM-089).

**Acceptance criteria (binding)**:

| AC | Requirement |
|----|-------------|
| AC1 | A hunt kind scans **open issues** rather than code |
| AC2 | Duplicate detection between open issues with a **stated similarity rule**; propose consolidation, never auto-close |
| AC3 | Stale-referent check: Glob/Grep paths/symbols an issue names; flag when absent |
| AC4 | Low-information issues enriched by a self-scan pass **ahead of Handle**, giving the confidence gate material to work with |
| AC5 | Runs **before wave scheduling** so output can influence issue selection |
| AC6 | Honors `V-HUNT-01` (CONFIRMED verification) and per-wave cap |

**Research conclusions consumed verbatim** (no re-litigation):

- Gap confirmed; `retrospective` does **not** close it (`issue-452-research.md` §5).
- Pure additive extension under ADR-006 — same hunter agent, 5-step wave protocol, `V-PARETO-02`,
  per-wave cap (`issue-452-research.md` §4).
- Dispatch anchor: `phase-loop.md` § Next batch step 0 (every-n-loops interleave) fires hunt
  **before** ready-set build — satisfies AC5 when the new kind participates in round-robin
  (`issue-452-research.md` §3).
- Finding shape needs sentinel `file`/`line` convention (precedent: `retrospective.md` § Finding
  file/line convention) (`issue-452-research.md` §7).
- Low-info **enrichment** is an orchestrator write action post-wave, not hunter Bash mutation
  (`issue-452-research.md` §7 risk 4).
- Scope filter: same `forge-scope.ts` / `issueMatchesScope` as ingest (`issue-452-research.md` §7).

**Note on missing executable plan**: `.blackhole/plans/issue-452.md` does not exist yet — this
design track artifact precedes the Standard/Quick executable plan that implements the decision.

## 2. Options + Trade-off Matrix

Decision type: `architecture-choice` (`design-rubric.md`).

| Option | Summary |
|--------|---------|
| **A — New `backlog` hunt kind** | Tenth kaizen kind with `src/references/hunt/backlog.md`; territory = scoped open issues in issue-number bands; three heuristics (duplicate, stale-referent, low-info); orchestrator enrichment pass for AC4 |
| **B — Extend `retrospective`** | Add heuristics 5–7 to `hunt/retrospective.md` for open-issue duplicate/stale/enrichment alongside merged-PR/ledger heuristics |
| **C — Orchestrator-only script** | `scripts/backlog-hygiene.ts` invoked at Next batch step 1.5; no new hunt kind; findings filed via discovery ledger path |

**Trade-off matrix** (scores 1–5, higher = better on that column):

| Option | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) | **Weighted total** |
|--------|-----------|----------------------|-----------------|--------------------|------------------|-------------------|
| A | 4 | 5 | 4 | 5 | 5 | **4.50** |
| B | 3 | 3 | 3 | 3 | 4 | **3.10** |
| C | 1 | 3 | 4 | 3 | 1 | **2.75** |

**Provisional chosen**: **Option A — New `backlog` hunt kind**.

Rationale: Direct precedent from ADR-019 (`ux-coherence`) and `retrospective`/`parity` — additive
kind, kind-agnostic orchestrator dispatch, no new agent. Option B overloads a kind whose contract
explicitly targets **merged** campaign history and forbids live `queue.json` fields for several
heuristics (`retrospective.md:50-54`). Option C fails AC1 literally (“hunt kind scans open
issues”) and bypasses the existing kaizen dedup/cap/watermark machinery.

## 3. Adversarial Evaluation

Blind critics scored Options A/B/C on the `architecture-choice` rubric (1–5 per column). Primary
matrix above included for aggregation.

**Critic A synthesis**: Option A wins on separation of concerns — backlog hygiene is a distinct
territory from retrospective's merged-PR lens. Option B risks heuristic interference (retrospective
dry-wave exhaustion masking backlog signal). Option C is expedient but creates a second discovery
path outside `V-HUNT-01`/`hunt_state` watermarks. No discriminating CRITICAL findings on A.

**Critic B synthesis**: Option A's enrichment orchestrator hook is the only path that satisfies
AC4 without granting the hunter write access. Option C's consistency score is rightly low — mercure
parity PM-089 explicitly maps to a **hunt** capability, not a one-off script. Minor domain-inherent
NOTABLE on A: similarity false-positives require careful calibration table bounds.

**Aggregate input**: passed to `scripts/design-aggregate.ts` (see planner worker JSON).

## 4. Component Decomposition

```mermaid
flowchart TB
  subgraph dispatch [Orchestrator — phase-loop.md]
    S0[Next batch step 0: kaizen interleave]
    S2[Step 2: build ready set]
    ENR[Post-wave enrichment pass — new]
  end
  subgraph hunter [Hunter — read-only]
    BK[hunt/backlog.md heuristics]
    GH[gh issue list scoped]
    FS[Glob/Grep stale referents]
  end
  subgraph state [Protocol state]
    Q[queue.json]
    L[findings-ledger.json]
    HS[hunt_state.kinds.backlog]
  end
  S0 -->|spawn kind=backlog| BK
  BK --> GH
  BK --> FS
  BK -->|findings CONFIRMED| L
  L -->|file Kaizen duplicates/stale| Forge[GitHub issues]
  BK -->|low-info findings| ENR
  ENR -->|gh issue comment + queue notes| Q
  S0 --> S2
  Q --> S2
```

| Component | Responsibility |
|-----------|----------------|
| `src/references/hunt/backlog.md` | Territory bands, three heuristics, similarity rule, finding `file`/`line` convention, calibration table |
| `scripts/lib/build/facts.ts` `HUNT_KINDS` | Canonical kind vocabulary (`V-VOCAB-01`) |
| `src/references/config-template.md` | Default `kaizen.kinds` array includes `backlog` |
| `src/agents/hunter.md` | Kind list mention |
| `src/references/phase-loop.md` | Document post-wave enrichment pass for `backlog` low-info findings |
| Orchestrator (implement PR) | Enrichment pass: `gh issue comment` + `queue.json` `issues.<n>.notes` append |

## 5. Design Principles Validation

| Principle | Score | Justification |
|-----------|-------|---------------|
| SRP | ✓ | Backlog scanning isolated in its own kind; retrospective stays merged-history focused |
| OCP/DIP | ✓ | Extends kaizen via new kind file — no orchestrator dispatch signature change |
| DRY | ✓ | Reuses 5-step wave protocol, `retrospective` sentinel conventions, `forge-scope.ts` |
| KISS | ✓ | One new hunt markdown + facts array bump + orchestrator enrichment paragraph |
| YAGNI | ✓ | No new finding schema fields; no ML/embeddings — token Jaccard + path overlap only |
| Pattern check | ✓ | Matches ADR-019 parity-precedent kind addition |

## 6. Refactoring Impact Analysis

| Consumer | Classification | Note |
|----------|----------------|------|
| `scripts/lib/build/facts.ts:58` `HUNT_KINDS` | TRANSPARENT | Add `'backlog'` string |
| `scripts/checks/vocabulary.check.ts:152` | TRANSPARENT | Picks up `HUNT_KINDS` automatically |
| `src/references/config-template.md:55` default kinds | TRANSPARENT | Array append |
| `src/agents/hunter.md:16-17` kind enumeration | TRANSPARENT | Doc mention |
| `src/references/phase-loop.md` § Kaizen | TRANSPARENT | New enrichment sub-step prose |
| `documentation/audits/mercure-parity-matrix.md` PM-089 | TRANSPARENT | Status flip ADOPTED on implement |
| Build dist trees (`.cursor/`, `.claude/`, etc.) | TRANSPARENT | Regenerated by `bun run build` |

No BREAKING or DEPRECATION consumers — purely additive.

## 7. Assumption Audit

| Assumption | Status | Note |
|------------|--------|------|
| Open-issue duplicate signal is achievable with token Jaccard + touch_path intersection without embeddings | ✓ Validated | Research §7; mercure triage is rule-based |
| `gh issue list` + body fetch is within hunter read-only budget | ✓ Validated | Same pattern as `retrospective` `gh pr` usage |
| Enrichment via orchestrator comment + queue notes satisfies AC4 “ahead of Handle” | ~ Contestable | Issues already past Handle won't be enriched — band selection should prioritize `phase: handle` entries not yet planned |
| Similarity threshold 0.55 Jaccard on normalized title+body tokens is tight enough | ◐ Blind spot | Calibration table must document false-positive handling; tune in implement if needed |
| Campaign without `kaizen.enabled` still benefits structurally | ✓ Validated | Kind ships in defaults; opt-in unchanged per ADR-006 |

## 8. Gate

### Chosen design (Option A detail)

**Kind name**: `backlog` (short, parallel to `docs`, `parity`).

**Territory bands**: Issue-number windows over scoped open issues — e.g. `"issues 400-450"` —
stored in `hunt_state.kinds.backlog.bands_done`, same mechanic as `retrospective` PR windows.

**Data sources** (read-only):

1. `gh issue list --state open $(bun scripts/forge-scope.ts list-args) --json number,title,body,labels`
2. `queue.json` for `touch_paths`, `phase`, `status` (read only — not for post-merge signals)
3. Repo Glob/Grep for stale-referent verification

**Heuristic 1 — Duplicate open issues (AC2)**

- **Similarity rule** (stated, machine-auditable): flag pair `(A, B)` when **both**:
  1. Normalized title+body token Jaccard similarity ≥ **0.55** (lowercase, strip markdown
     fences/code, drop stopwords), **and**
  2. `touch_paths` intersection non-empty **or** both bodies cite a common backtick-quoted path
     prefix (longest shared path segment ≥ 3 path components).
- **Verification (`V-HUNT-01`)**: Re-fetch both issue bodies; recompute scores; only `CONFIRMED`
  when both predicates hold on fresh read.
- **Filing**: `[Kaizen]` issue proposing consolidation (link both issues, recommend keep/close
  candidate) — **never** auto-close (`issue` AC + research §7).
- **Finding location**: `file: "issue:<lower-number>"`, `line: <higher-number>` (stable pair key).

**Heuristic 2 — Stale referent (AC3)**

- Extract backtick-quoted paths and `src/...`/`scripts/...` globs from issue body + plan path if
  cited.
- Glob each path from repo root; Grep exported symbols when body cites `functionName` near a path.
- Flag when **all** cited paths missing **or** symbol absent in cited file.
- **Verification**: Re-run Glob/Grep immediately before report; `STALE` if referent reappears.
- **Finding location**: `file: "<first-missing-path>"`, `line: 0`.

**Heuristic 3 — Low-information (AC4)**

- **Trigger**: open issue in `phase: handle` (or not yet in queue) where body &lt; 400 chars **and**
  no markdown checklist (`- [ ]`) **and** router would flag low `confidence.plan_mode` if routed
  today.
- **Hunter output**: `rationale` contains structured enrichment draft (proposed AC bullets, suggested
  touch paths from body hints) — no forge write.
- **Orchestrator post-wave enrichment pass** (new prose in `phase-loop.md` § Kaizen step 3):
  for each CONFIRMED low-info finding from a `backlog` wave, orchestrator appends a
  `<!-- blackhole:enrichment -->` delimited comment via `gh issue comment` and mirrors summary into
  `queue.json` `issues.<n>.notes` before the issue's Handle worker spawns on a later turn.
- **Finding location**: `file: "issue:<number>"`, `line: 0`.

**Dispatch timing (AC5)**: No change to step-0 interleave — `backlog` participates in round-robin
among `kaizen.kinds`. Enrichment pass runs in step 3 after hunter returns, still before step 2
ready-set build **on the same turn** (step 0 → hunt steps 1–5 including enrichment → step 1 forge
sync → step 2 ready set).

**`V-HUNT-01` + cap (AC6)**: Unchanged 5-step protocol (`phase-loop.md` § Kaizen hunt dispatch).

### What the owner needs to decide (R-003 executive summary)

| Element | Content |
|---------|---------|
| **What** | Whether backlog hygiene is a **new tenth kaizen hunt kind** (`backlog`) or folded into retrospective / a standalone script. |
| **Why** | Issue #452 AC requires open-issue scanning with hunt gating; research confirmed no existing kind covers mercure triage Phases 2–4 (PM-089). |
| **Evidence** | `issue-452-research.md` §1–3; `retrospective.md:6-11` (codebase-not-backlog territory); `config-template.md:55` (nine code/doc kinds, no backlog). |
| **per-option consequence** | **A**: additive kind + orchestrator enrichment hook — matches ADR-019 precedent, closes PM-089. **B**: smaller diff but violates retrospective's merged-history contract and risks dry-wave coupling. **C**: fastest to script but fails AC1 and splits discovery outside kaizen watermarks. |

**Autonomy verdict**: `scripts/design-aggregate.ts` — see worker JSON (`design_autonomy` default
`true` per `config-template.md` § autonomy contract; campaign `autonomy.mode: full` grants design
approval without human gate).
