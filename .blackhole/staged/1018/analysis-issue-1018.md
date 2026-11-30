---
issue: 1018
sub_mode: analyze
confidence: 70
computed_at_revision: 1
---

# Analysis: trim compiled agent prompts (issue 1018)

Read-only evidence pass. No build or verify was run. All byte figures are `wc -c`
measurements taken in this session; savings are estimates built from them.

## Conventions Catalog

| Pattern | Source | Usage |
|---|---|---|
| `{{INCLUDE:<dir>/*}}` build-time marker, expanded in lexical filename order | `scripts/lib/build/content.ts:8-25` (`expandIncludes` at :45, called from `processFile` at :216) | 2 marker sites |
| Marker sites declared once: `INCLUDE_MARKER_SITES = ['src/agents/reviewer.md','src/agents/implementer.md']` | `scripts/lib/build/facts.ts:59` | 2 files |
| Build-input-only dirs: `BUILD_INPUT_ONLY_DIRS = ['references/gates','references/audits']`, skipped by `compileFolder`, asserted absent from every compiled tree | `scripts/lib/build/facts.ts:49` | 2 dirs |
| Reviewer seam: single marker line | `src/agents/reviewer.md:52` (`{{INCLUDE:references/audits/*}}`) | 1 |
| Implementer seam: single marker line | `src/agents/implementer.md:151` (`{{INCLUDE:references/gates/*}}`) | 1 |
| Module frontmatter carries `vcodes:` list; registry-checked by V-AUDIT-01 (`audit-modules.check.ts`, `REVIEWER_AUDIT_MODULE_COUNT`) | `src/references/audits/*.md` (32 files) | 32 |
| Marker/dir drift guard: V-INCLUDE-01/02 | `scripts/checks/build-input-dirs.check.ts`, test `scripts/verify.build-input-dirs.test.ts:147-148` | 2 codes |
| Size budgets: V-CONTENTGATE-01/02/03 | `scripts/lib/build/content-gate-facts.ts:35` | see table below |

ADR-034 `## Decision` (documentation/decisions/ADR-034*.md:77-90) binds five properties. The
ones that matter here:

1. One expansion site, first in `processFile`, before platform conditionals.
2. **One compiled file per agent. "The agent pays zero additional runtime context
   fetches."** This is the property that on-demand loading would reverse.
3. Module dirs are build inputs only: declared in `BUILD_INPUT_ONLY_DIRS`, skipped by
   `compileFolder`, checked absent from all compiled trees.

### Byte table (measured)

| Agent | `src/agents` | `.claude/agents` (compiled) | Delta (inlined) |
|---|---|---|---|
| reviewer | 7,376 | 85,538 | +78,162 (audits) |
| planner | 49,937 | 50,024 | +87 (no include) |
| implementer | 12,889 | 49,497 | +36,608 (gates) |
| coordinator | 18,891 | 17,609 | -1,282 |
| router | 14,898 | 14,972 | +74 |
| investigator | 11,890 | 11,994 | +104 |
| orchestrator | 10,388 | 10,396 | +8 |
| hunter | 5,811 | 5,909 | +98 |

Sum of the eight compiled agents: 245,939.

- `src/references/audits/*.md`: 32 modules, **78,938 B** total. Reviewer source 7,376 + 78,938 =
  86,314 against 85,538 compiled; the 776 B gap is stripped frontmatter/separators (assumption,
  not diffed).
- `src/references/gates/*.md`: 10+ modules, **35,755 B** total (`wc -c ... | tail -1`); I listed only
  the first 10 names (01-reuse-check ... 10-carry-staged-artifacts).
- Only reviewer and implementer are include-expanded. **Planner (50 KB) is hand-authored source
  with no seam**, so it cannot be trimmed by moving modules; it needs a different mechanism
  (`planner.md` has no marker). Flag for the planner of this issue.

Per-module sizes (bytes): 01=3169 02=1776 03=2875 04=2357 05=4102 06=535 07=333 08=2336
09=1109 10=3141 11=2067 12=2407 13=2890 14=2292 15=2346 16=2338 17=1134 18=1161 19=1224
20=2185 21=1198 22=2272 23=6756 24=3300 25=6202 26=3143 27=4469 28=2485 29=2165 30=2480
31=2279 32=412.

## Architecture Coherence

### Runtime read of a module (question 5)

**No. A reviewer cannot read audit modules at runtime today.** The installed plugin cache
`~/.claude/plugins/cache/blackhole-marketplace/blackhole/0.23.2/skills/blackhole/references/`
holds 48 reference files plus `hunt/`, and `ls .../references/audits` returns "No such file or
directory"; no `gates/` dir is there either. This follows directly from
`BUILD_INPUT_ONLY_DIRS` (`facts.ts:49`) plus ADR-034 property 3, so the absence is by design.

Consequence: on-demand loading is not a prompt edit. It requires (a) removing
`references/audits` (and `references/gates`) from `BUILD_INPUT_ONLY_DIRS`, (b) dropping or
reshaping the V-INCLUDE-01/02 rules and `build-input-dirs.check.ts` that assert absence,
(c) compiling the dirs into `skills/blackhole/references/` for all targets, and (d) a
loading instruction in `reviewer.md` that conditions on route flags. It also reverses ADR-034
property 2 ("zero additional runtime context fetches"), so an amendment/superseding record is
needed (V-ADR-06 requires disclosure of an ADR reversal). Cross-platform reach is unverified:
ADR-034 compiles for nine trees; whether `${CLAUDE_PLUGIN_ROOT}` resolves identically in the
Cursor/Codex/Antigravity targets was not checked.

An alternative that keeps the seam: make the include **conditional at build time** by emitting
two reviewer variants. Not evidenced anywhere; noted only as an option, not researched.

### Content-gate budgets touching these files

`scripts/lib/build/content-gate-facts.ts`:

| Entry | Line | Value |
|---|---|---|
| `src/agents/*.md` class | :36 | section 186, file 323 |
| boundary unit `###` for `src/agents/reviewer.md`, `planner.md` | :51-52 | unit change only |
| grandfathered `src/agents/reviewer.md` | :71 | section 89, file 1076, sunset ADR-034 |
| grandfathered `src/agents/implementer.md` | :72 | section 105, file 827, sunset ADR-034 |
| grandfathered `src/agents/planner.md` | :74 | section 380, file 712, sunset ADR-007 |

No budget row exists for `src/references/audits/*` or `gates/*` (the `src/references/*.md` class
at :37 is the non-recursive glob, 267/606), and **no budget measures compiled `.claude/agents`
byte size**. The 85 KB figure in the issue is therefore not gated by anything; any trim target
needs a new gate or the issue's measurement stays advisory. The reviewer/implementer
grandfather ceilings (1076 / 827 file LOC) date from before the seam (`facts.ts:64-75` comments
say the old reviewer row was replaced after ADR-034); I did not measure current source LOC, so
whether these entries are now stale (V-CONTENTGATE-03 residue) is unverified.

## Performance Baselines

### Applicability of each module

"Always" = fires on any PR. Gates are taken from module frontmatter and Detection lines seen;
modules marked (?) had truncated output and the gate is inferred, not confirmed.

| Class | Modules (bytes) | Subtotal |
|---|---|---|
| Always-on | 01 plan compliance 3169, 02 TDD 1776, 03 code quality 2875, 04 security checks 2357, 05 integration 4102, 06 discoveries 535, 07 git hygiene 333, 11 confidence 2067, 12 proportionality 2407, 26 comment discipline 3143 | **22,764** |
| Docs-diff gated | 18 doc prose accuracy 1161, 19 owner-ruling 1224 (config), 27 doc-governance 4469, 08 docs-only mode 2336, 10 companion files 3141 (config), 09 public-API docs 1109 | 13,440 |
| Test/hook/new-control gated | 23 test integrity 6756, 30 V-TEST-09 hooks claim 2480, 29 plugin cache bump 2165, 31 unfalsifiable control 2279 | 13,680 |
| UI gated | 14 info hierarchy 2292, 20 spec-change 2185, 21 UI interpretation 1198, 22 visual evidence 2272 | 7,947 |
| Security/mode gated | 16 threat model 2338, 24 independent verification 3300, 32 executed-vs-reasoned 412, 13 recheck 2890 | 8,940 |
| Artifact/plan/config gated | 25 staged-artifact carry 6202 (manifest), 17 performance budget 1134 (plan heading), 15 decision record 2346 (PR body), 28 ActionMan 2485 (config) | 12,167 |

Conditional total = 78,938 - 22,764 = **56,174 B** (71% of the audit payload).

### Estimated savings (assumption-laden)

| Typical PR | Modules needed (upper bound) | Skippable | Saved |
|---|---|---|---|
| Docs-only | always-on 22,764 + 08,09,10,18,19,27 = 36,204 | UI, security-mode, test, hook, perf, ActionMan, decision-record | **~36.5-42.7 KB** (46-54% of audits; 43-50% of the 85.5 KB reviewer). Lower bound assumes 25 (staged carry, 6,202) also loads |
| Scripts-only (`scripts/**`) | always-on + 09,15,17,23,31 = ~36,388, plus 25 and 28 if the campaign has them = ~45,075 | 08,10,13,14,16,18,19,20,21,22,24,27,29,30,32 = **33,863** skippable certain | **~33.9-42.5 KB** (43-54%) |

Rounded: a typical campaign PR could avoid roughly 34-43 KB of the 85.5 KB reviewer prompt.
Always-on modules alone are 22.8 KB, so the floor for the reviewer (source 7.4 KB + always-on)
is about 30 KB.

Implementer gates (36.6 KB inlined, 10 modules) were not classified; the issue's own wording
says only always-on modules stay inline, and the gate list needs a per-module applicability
pass (execution-mode, bugfix gate, conflict resolution, etc.) before any number is claimed.
Planner (50 KB) has no module seam; no estimate possible from this evidence.

### Uncertainties

- Gate text for modules 02-05, 10, 12-16, 18-25, 27-31 was not read in full; table rows marked
  by class come from frontmatter plus a section title, not verified Detection clauses.
- A typical PR was not sampled from the queue/ledger; "typical" is assumed from path types.
- Reviewer runs in several modes (quality, recheck, security-independent). Mode-gated
  modules (13, 16, 24, 32) are skippable in the normal pass but needed in their own spawns.
- Savings are per reviewer spawn. Value depends on spawn count per PR, not measured.
- Correctness risk, in scope of the issue's "must not change what any audit checks": the
  reviewer model must reliably choose which module to load. A mis-skipped gated module is a
  silent audit loss (V-AUDIT-01 only checks registry membership, not runtime loading). Any
  design needs a mechanical applicability function, not model judgment.
