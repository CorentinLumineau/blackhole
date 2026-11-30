---
issue: #585
plan_base_commit: c26fa70
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #585

## Objective

Add `F-PARITY-01`, a new read-only, report-only F-code to `campaign-audit` mode
(`src/SKILL.md` § Campaign audit mode) that checks forge/queue parity in both directions:
(a) an open, campaign-scoped forge issue with no `queue.json` entry, and (b) a non-terminal
`queue.json` entry whose forge issue is closed or missing. This is the sub-class of #570
that was explicitly descoped because `bun run verify` is offline-only and this check needs
live forge state (`gh`). No code logic changes — this is an instruction-prose addition
consumed by whichever agent executes `campaign-audit` mode.

**Companion plan**: issue #592 (`.blackhole/plans/issue-592.md`) adds a second new F-code
to the *same* table in the *same* file for the same structural reason (needs live forge
state, can't live in offline `verify`). See "Placement decision" and "Touch-Path overlap &
sequencing" below — that reasoning is shared verbatim between both plans by design.

## Placement decision

`campaign-audit` mode (not a new `kaizen` hunt kind, not a `scripts/checks/*.check.ts`
module):

- The issue body itself argues for this home: `campaign-audit` is "already read-only,
  already network-capable (`F-DOCS-01` reads consumer-repo state, `F-HUNT-01` samples filed
  issues), already report-only, and already produces `audit-report.md` with F-codes. This is
  an F-code, not a V-code."
- A new `scripts/checks/*.check.ts` module is the wrong home by construction:
  `scripts/verify.ts` glob-discovers every `scripts/checks/*.check.ts` file automatically
  (`discoverCheckModules`) and runs it as part of the offline `bun run verify` gate — placing
  a forge-calling check there would violate the issue's explicit constraint. Confirmed by
  reading `scripts/verify.ts` directly.
- A new `kaizen` hunt kind was considered and rejected: adding a 10th kind means registering
  it in `HUNT_KINDS` (`scripts/lib/build/facts.ts`), `config-template.md`'s default
  `kaizen.kinds` array, `hunter.md`'s inline kind list, and authoring a full
  `src/references/hunt/parity.md`-shaped file (territory bands, calibration table, scoring
  section — ~100+ lines per sibling kind) plus a `V-VOCAB-01` vocabulary-conformance
  obligation. That is Standard-track-shaped effort for a `size:s`/Quick-track issue and is
  disproportionate (`V-PARETO-01`) next to a two-row table addition. It is also a poor
  conceptual fit: the existing `parity` hunt kind (`src/references/hunt/parity.md`) already
  owns a *different* meaning of "parity" — a campaign's own conformance to its own artifact/
  frontmatter/PR-enforcement obligations, never forge-vs-queue state. Reusing the same word
  for a different check inside a different mechanism would be confusing even though the
  table/kind boundary keeps them technically distinct.
- No test infrastructure exists for any `campaign-audit` F-code today (`F-DOCS-01`,
  `F-HUNT-01` are prose-only, agent-executed judgment calls with zero automated test
  coverage — confirmed via repo-wide grep for their code strings). `F-PARITY-01` follows the
  same convention (`V-INT-01`) rather than inventing new test machinery for one F-code.

## Touch-Paths
- `src/SKILL.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
  (`.claude/skills/blackhole/SKILL.md`, `.cursor/skills/blackhole/SKILL.md`,
  `skills/blackhole/SKILL.md`, `codex-skills/blackhole/SKILL.md`,
  `.agents/build/skills/blackhole/SKILL.md`, `plugins/*/skills/blackhole/SKILL.md`)

**Overlap with issue #592**: both issues add a new row to the same table (`src/SKILL.md` §
Campaign audit mode, the F-code table). This is a real, declared overlap in the same file —
see "Touch-Path overlap & sequencing" below.

## API/Schema Baseline

None. No code interfaces, `queue.json`/`findings-ledger.json` schema fields, or public API
surface change. This issue adds instruction prose (one F-code table row) to `src/SKILL.md`,
consumed by the agent executing `campaign-audit` mode at report-generation time. No
`scripts/checks/*.check.ts` module is added, so `scripts/verify.ts`'s auto-discovered check
set (`EXPECTED_CHECK_COUNT`, currently 61 in `scripts/lib/build/facts.ts`) is unaffected —
verified in Task 3 below.

## Documentation Impact

None — this changes `src/SKILL.md` (a build source that compiles to skill/agent
distribution trees, not `documentation/`). No `ARCHITECTURE.md`, `DESIGN.md`, or
`documentation/decisions/INDEX.md` impact; no new file under `documentation/`.

## Touch-Path overlap & sequencing

Both #585 and #592 edit the same table in `src/SKILL.md`. `blackhole-protocol.md` §
Orchestrator discipline states "one PR per issue" as the default, and
`recovery-protocol.md` § 4 treats "one file matches multiple issues" as an escalation/
ambiguity case handled by splitting per-issue, not by routinely combining scope into one
PR. There is also no established multi-issue-PR mechanism in this campaign's schema:
`queue.json`'s `pr` field is singular per issue entry, and `merge-gate.md` reasons about
merge eligibility one PR at a time.

**Decision: two separate PRs, serialized, not combined.** #585 carries `priority:P1` and
#592 carries `priority:P2` on the forge — the existing priority ordering already puts #585
first. Implement and merge #585's PR first; #592's worktree/branch is created from (or
rebased onto) `main` **after** #585 merges, so its table-row insertion lands cleanly after
#585's row with no conflict. If #592 is implemented first for scheduling reasons, the same
rule applies in reverse — whichever lands second rebases onto the first's merged `main`
before opening its PR. This is a sequencing note for the implementer, not a plan-time
blocker: neither plan is blocked on the other in `queue.json` (`depends_on` is not set
between them), because the ready-set/priority ordering already achieves the same effect and
adding a hard `depends_on` edge would be redundant.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` before touching any file to confirm
  a clean baseline. — **AC**: exits 0; note the printed check count (expected 61) for
  comparison in the post-change verification task below.
- [ ] **Add F-PARITY-01 row**: Insert the following row into the F-code table in
  `src/SKILL.md` § Campaign audit mode, between the existing `F-HUNT-01` row and
  `F-STOP-01` row:

  ```
  | F-PARITY-01 | Forge/queue parity (read-only, report only; descoped from #570 because `bun run verify` is offline-only): fetch open, campaign-scoped forge issues via the same `bun scripts/forge-scope.ts list-args`-scoped `gh issue list --state open --json number,labels --limit 200` call `forge-sync.md` §2/§4/§9 already use (`V-INT-02` — no second scope-filter implementation), then diff both directions against `queue.json`: (a) an in-scope open forge issue with no matching `queue.json` entry is a finding; (b) a `queue.json` entry whose `status` is not `merged`/`closed` (the terminal set `queue-dag.md` already defines) and whose forge issue is closed or absent from the fetch is a finding. On `gh auth status` failure or a failed list call, report "parity unchecked — forge unavailable" — never a silent clean pass. |
  ```

  — **AC**: `grep -c "F-PARITY-01" src/SKILL.md` returns exactly `1`, and the row sits
  inside the `## Campaign audit mode` markdown table (between the `F-HUNT-01` and
  `F-STOP-01` rows).
- [ ] **Rebuild distribution trees**: Run `bun run build`. — **AC**: `grep -rl "F-PARITY-01"
  .claude/skills/blackhole/SKILL.md .cursor/skills/blackhole/SKILL.md
  skills/blackhole/SKILL.md codex-skills/blackhole/SKILL.md
  .agents/build/skills/blackhole/SKILL.md plugins/*/skills/blackhole/SKILL.md` matches
  every listed path (no `find`/`grep -r` full-tree walk needed — the path set is exactly the
  Touch-Paths list above).
- [ ] **Verify Integrity**: Run `bun run verify`. — **AC**: exits 0; printed check count is
  unchanged from the baseline task (still 61) — confirms no `scripts/checks/*.check.ts`
  module was accidentally created and no offline check was added, satisfying the issue's
  explicit "must not add a check to the offline verify path" constraint.
- [ ] **PR body**: Include `Closes #585`, and state the placement decision (`campaign-audit`
  F-code vs. a new `kaizen` hunt kind vs. `scripts/checks/*.check.ts`) with a one-line
  cross-reference to #592's identical decision.

## Sprint Contract

Every task above carries its own machine-verifiable AC; there is no task whose completion
relies on the unscoped "tests and linters pass" fallback. Definition of done: the
`F-PARITY-01` row exists verbatim in `src/SKILL.md` and all six generated dist trees,
`bun run verify` passes with an unchanged check count, and the PR links `Closes #585`.
