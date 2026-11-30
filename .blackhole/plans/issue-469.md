---
issue: #469
plan_base_commit: 970fcf80c7c6ac25eeeb2ba875af35e91da906ad
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #469

## Objective

Route **reasoning effort** (thinking budget / inference-depth) at spawn time by **folding per-tier effort defaults into the existing `model-routing.md` spine** — reusing the current tier resolution algorithm and max-wins bump pass unchanged, extending § Harness tier ladders, the spawn-footer cost-audit line, the spawn checklist, and the Workflow-tool pin table. Explicitly disambiguate from V-PARETO-02 `effort` scoring. Resolve open questions 1–4 per turn-10 research (`issue-469-research.md`): no unqualified "provider default" wording; harness-primary citations for unpinned behavior; per-harness applicability stated; skills.sh-generic documented as `inherit` (unverified).

**Research-backed design decisions (binding for implementer):**

| Open question | Resolution |
|---------------|------------|
| Q1 — baseline semantics | **`cost-optimized` (default):** option **(a)** — explicit, documented per-tier effort default per harness ladder row, each with one-line rationale. **`inherit` policy:** option **(b)** — omit effort parameter; document as **session inheritance** (mirror `worker_model_policy: inherit` for model). Never use unqualified "provider default". |
| Q2 — unpinned spawn behavior | Document harness-specific behavior with primary-source citations (Cursor subagents docs § Model parameters; Claude Code #67647/#68042; Codex #26948/#32031). State Claude Code Workflow `agent()` cannot pin effort today (#68042) as a **documented limitation**. |
| Q3 — stability across tiers/harnesses | Document that effort defaults are **not portable** — per-harness control surfaces differ; no shared enum assumed. |
| Q4 — skills.sh scope | In scope: document effort as `inherit` (session), same fallback as model (`model-routing.md:113-118`), flagged **unverified** until harness test exists. |

**Optional config knob (recommended):** add flat `worker_effort_policy: cost-optimized | inherit` mirroring `worker_model_policy` (`config-template.md:26,72`); absent field ⇒ today's behavior (no effort routing beyond tier-folded defaults when policy absent — i.e. `cost-optimized` semantics apply to effort the same way they apply to model).

**No new V-code** unless implementer discovers a genuinely new enforceable obligation during implementation; PR body must state explicitly whether a V-code was added. If none, `VCODE_TABLE_ROW_COUNT` (`facts.ts:31`, live value `72`) stays unchanged.

## Touch-Paths

- `src/references/model-routing.md`
- `src/references/config-template.md`
- `src/references/orchestrator-delegation.md`
- `src/references/campaign-prompt.md`
- `src/references/multitask-mode.md`
- `src/references/claude-code-native.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/review-core.md` (only if spawn-footer or effort semantics are restated — otherwise no edit)
- `scripts/verify.model-routing-effort.test.ts` (new)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

None — routing SSOT remains under `src/references/`; `documentation/` companion files are unaffected. Generated skill/agent trees are updated via `bun run build`, not hand-edited.

## Critical Files

- `src/references/model-routing.md`
- `src/references/config-template.md`
- `scripts/checks/agents.check.ts`

## Codebase Conventions

- **Edit `src/` only** for source content; regenerate all build targets with `bun run build` — never hand-edit `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/` (`content.ts:128-133`).
- **Tier-folding, not parallel axis:** extend existing § Harness tier ladders table shape; do not add a second base table, bump table, or resolution pass (`V-INT-03`, `V-YAGNI-01`).
- **Spawn-time routing only:** no `model:` or `effort:` keys in `src/agents/*.md` frontmatter (`V-AGENT-01`, `agents.check.ts:87`).
- **Pareto disambiguation:** one explicit sentence in `model-routing.md` distinguishing *reasoning effort* from V-PARETO-02 `effort` in `worker-schemas.md` (grep `effort` alone is misleading — research F2).
- **Condensed tables:** `orchestrator-delegation.md:36-40` condensed tier table should become an SSOT pointer or gain an effort column only if it restates ladder data — prefer pointer to avoid dual maintenance (`V-DRY-01`).
- **Harness-conditional blocks:** preserve `{{#cursor}}` / `{{#claude}}` / etc. template sections in `model-routing.md`; effort columns/notes go inside each harness subsection.
- **Structural tests:** follow `scripts/kaizen-docs-kind.test.ts` pattern — read `src/references/*.md` from disk, assert required sections/strings; no inline schema drift in references.
- **Test lock carveout:** per campaign `resource_policy.testlock_carveout`, self-gate MemAvailable ≥ 2000MB before `bun run verify` / `bun run build`.

## Database/API Schema Changes

None. Config surface change only (optional flat field in `config-template.md` example JSON + field-description row):

| Field | Required | Values | Absent behavior |
|-------|----------|--------|-----------------|
| `worker_effort_policy` | no | `cost-optimized` (default when field added to active campaigns) \| `inherit` | Preserve pre-issue behavior: tier-folded effort defaults apply under `cost-optimized` semantics; no separate effort policy knob |

No `queue.json` schema change.

## Threat Model

Spawn-routing documentation governs unattended token spend across hundreds of subagent spawns. Mis-routing effort is a cost and quality risk, not a credential boundary.

| STRIDE | Threat | Severity | Mitigation status |
|--------|--------|----------|-------------------|
| Spoofing | Attacker forges spawn footer effort value to mislead cost audit | Low | Accepted Risk — footer is orchestrator scratchpad-only (`model-routing.md:131-132`); not a security boundary |
| Tampering | Wrong per-tier defaults cause systematic under-thinking on security (`premium`) or over-thinking on `economy` scans | Medium | Mitigated — tier-folded defaults with explicit rationale; security bump still raises tier (and thus effort); structural tests lock required sections |
| Repudiation | Campaign cannot attribute token spend to resolved effort | Low | Mitigated — extended single-line spawn footer records logical effort alongside tier and slug |
| Information Disclosure | Effort routing doc leaks credentials or private data | Low | Mitigated — doc-only change; no new env vars or secrets |
| Denial of Service | Premium effort defaults applied to economy-tier spawns drain API budget / rate limits | High | Mitigated — economy tier calibrated to minimal thinking; checklist + Workflow pin table require explicit effort/slug pin on background spawns; stop condition aborts if second resolution pass added |
| Elevation of Privilege | Effort routing bypasses security review tier bump | Medium | Mitigated — no new effort bump table; existing `route.security_review_required` tier bump unchanged; reviewer security-mode tier rules in `review-core.md:177-187` untouched |

## Dependency Blast-Radius

Interfaces changed: § Harness tier ladder table shape, spawn-footer log format, spawn checklist, optional `worker_effort_policy` config key.

| Consumer | Classification | Note |
|----------|----------------|------|
| `src/references/orchestrator-delegation.md:22-43` | DEPRECATION | Condensed tier table may duplicate ladder — convert to SSOT pointer or add effort note |
| `src/references/campaign-prompt.md:81-92` | TRANSPARENT | Cites `model-routing.md` — add effort resolution bullet if spawn steps listed |
| `src/references/multitask-mode.md:45,53` | TRANSPARENT | Spawn prompt cites model policy — mention effort when `cost-optimized` |
| `src/references/claude-code-native.md:74` | TRANSPARENT | Workflow pin rule — extend "pin model" to "pin model (and effort where exposed)" |
| `src/references/orchestrator-dispatch.md:153+` | TRANSPARENT | Escalation cites tier bump only — no change unless restates footer |
| `src/references/config-template.md:72` | BREAKING if knob added | New optional field + row; absent ⇒ no behavior change |
| `src/references/review-core.md:177-187` | TRANSPARENT | Explicitly states `model-routing.md` governs primary reviewer tier only |
| `scripts/lib/campaign-status/dashboard.ts:167` | TRANSPARENT | Displays `worker_model_policy` only — out of scope unless dashboard should show effort policy |

## Execution Strategy & Stop Conditions

1. Land structural tests first (RED), then `model-routing.md` (GREEN), then citation sync, then `bun run build`.
2. **If the diff introduces a second tier-bump table or independent effort resolution pass** → halt implementation, revert that hunk, re-read § Resolution algorithm — AC forbids parallel axis.
3. **If spawn footer becomes two lines or adds a second log directive** → halt and revert — effort must stay on the existing single `MODEL_TIER:` line.
4. **If `scripts/checks/agents.check.ts` V-AGENT-01 fails or any `src/agents/*.md` gains `model:` / `effort:` frontmatter** → abort PR — routing must remain spawn-time only.
5. **If `bun run build` or `bun run verify` fails after implementation** → do not commit partial generated trees; fix source or tests until both are green.
6. **If implementer adds a V-code without bumping `VCODE_TABLE_ROW_COUNT` in `scripts/lib/build/facts.ts`** → `ground-truth.check.ts` will fail — bump in same commit or drop the V-code.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` from repo root (MemAvailable ≥ 2000MB per campaign carveout). — **AC**: baseline verify quoted pass/fail in completion evidence (expect green at `970fcf80`).

- [ ] **Write Failing Tests**: Add `scripts/verify.model-routing-effort.test.ts` asserting `src/references/model-routing.md` contains: (1) reasoning-effort disambiguation from V-PARETO-02 `effort`; (2) per-tier effort defaults inside § Harness tier ladders (not a separate bump table); (3) extended single-line spawn footer pattern including effort; (4) spawn checklist effort step; (5) Workflow-tool pin table effort guidance; (6) no `## Route-derived effort bumps` (or equivalent second bump table heading). — **AC**: new test file exists; `bun test scripts/verify.model-routing-effort.test.ts` fails before doc edits land.

- [ ] **Extend model-routing.md SSOT**: Implement tier-folded effort per research F7 doc shape — add `Default effort (harness-native)` + `Rationale` columns to each harness ladder row; three tier defaults (`economy`/`standard`/`premium`) with one-line rationale each; extend resolution algorithm prose (not structure) to state effort follows resolved tier; extend spawn footer to `MODEL_TIER: <tier> | slug: <slug> | effort: <logical-effort>`; extend spawn checklist and Workflow pin table; document Q1–Q4 resolutions and harness citations from research § F3–F6; document Claude Code `agent()` effort limitation (#68042). Calibrate harness-native values:

  | Tier | Logical effort | Rationale |
  |------|----------------|-----------|
  | `economy` | low / minimal | Classification and read-only scans; errors are cheap to retry |
  | `standard` | medium / balanced | Default workhorse — planning, TDD, review |
  | `premium` | high / max | Security review, design, XL implementation — correctness over token cost |

  Per-harness mapping (implementer fills harness-native tokens in ladder rows):
  - **Cursor:** effort encoded in slug (`-thinking-high`, `-xhigh`) or bracket `model: …[effort=high]`; footer records logical effort even when implicit in slug.
  - **Claude Code:** document session/frontmatter behavior per #64706/#67647; Workflow `agent()` cannot set effort — pin via tier family selection + documented limitation.
  - **Codex CLI:** `reasoning_effort` spawn field where applicable; `fork_turns: "none"` when overriding per #32031.
  - **Antigravity/Gemini:** highest thinking tier at premium; no separate parameter — document in ladder notes.
  - **skills.sh/generic:** `inherit` (session), unverified flag.

  — **AC**: all six structural assertions in T2 pass; `git diff src/references/model-routing.md` shows no new bump table; spawn footer remains one line; disambiguation sentence present.

- [ ] **Config template (optional knob)**: If adding `worker_effort_policy`, update `src/references/config-template.md` example JSON block and field-description table mirroring `worker_model_policy` pattern; document absent-field behavior. If omitting knob, add one sentence in `model-routing.md` stating effort policy is implicit under `worker_model_policy: cost-optimized`. — **AC**: either (a) `config-template.md` contains `worker_effort_policy` row + example value and tests assert it, or (b) PR body explicitly records "no config knob" and `model-routing.md` states implicit coupling.

- [ ] **Citation-site sync (6 sites)**: Re-read and update or SSOT-pointer each site from issue #469 Problem table: `multitask-mode.md`, `campaign-prompt.md`, `orchestrator-delegation.md`, `claude-code-native.md`, `orchestrator-dispatch.md`, `config-template.md`. Grep each path in the PR diff or document "no change needed" in PR body with one-line justification. — **AC**: PR body lists all six sites with status `updated` or `pointer-only/no-change`; any restated routing table either matches SSOT or is replaced by `model-routing.md` pointer.

- [ ] **Regenerate build outputs**: Run `bun run build`; commit generated trees. — **AC**: zero hand-edits under generated paths; build exits 0.

- [ ] **Verify Integrity**: Run `bun run verify` and `bun test scripts/verify.model-routing-effort.test.ts`. Confirm `scripts/checks/agents.check.ts` V-AGENT-01 still passes (no agent frontmatter drift). — **AC**: full verify green; effort test green; V-AGENT-01 pass quoted in completion evidence.

## Sprint Contract

1. Reasoning effort is a documented, tier-folded spawn dimension in `model-routing.md`, disambiguated from Pareto `effort`.
2. No parallel effort resolution pass or second bump table — verifiable by diff and structural test.
3. Spawn footer carries effort on the same single line as tier and slug.
4. Open questions 1–4 resolved per plan table (no "provider default" wording).
5. Per-tier values calibrated with one-line rationale; per-harness applicability stated for all five ladders.
6. Spawn checklist and Workflow pin table include effort.
7. Six citation sites reconciled.
8. `src/` hand-edit + `bun run build` only; V-code count unchanged unless explicitly justified.
9. All tests and verify green.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
