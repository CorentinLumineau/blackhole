---
type: plan
summary: "Plan for the auditor agent and audit route runner: draft docs PR and deduped remediation filing (issue #1860, epic #1518)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1860"
created: 2026-12-03
last_updated: 2026-12-03
related: []
---

# Plan - Issue #1860

## Objective
Add an `auditor` agent (`src/agents/auditor.md`) and an `audit` route playbook
(`src/references/audit-route.md`) so a claimed `[audit]` issue bypasses plan/implement: read-only
audit of the dimension/mode in the issue body using the vendored Mercure contract (#1859), report +
`findings.json` written into the audited repo, a DRAFT docs PR opened there (never merged),
findings converted to ordinary `audit/remediation` issues (deduped), then stop. Document the
kaizen/hunt and `campaign-audit` boundary.

**Dependencies (hard)**: #1857 (PHILOSOPHY.md approved), #1858 (audit ingest), #1859 (vendored
contract adapter + conformance check) are all OPEN at plan time. This plan consumes #1859's adapter
exports and #1858's audit-issue marker (label `audit` / `[audit]` title prefix, `repo` field). The
implementer re-reads both merged APIs first; if a needed export is absent, stop and return blocked
rather than inventing a second schema.

**Pareto**: Gain 8, Effort 6 -> Priority 8 x 5 = 40 (>= 30).

## Touch-Paths
- `src/agents/auditor.md` (new)
- `src/references/audit-route.md` (new)
- `src/agents/router.md`
- `src/agents/orchestrator.md`
- `src/references/worker-schemas.md` (auditor return schema)
- `AGENTS.md`
- `scripts/lib/build/facts.ts` (`AGENT_NAMES`)
- `scripts/checks/agents.check.ts` (deny matrix + frontmatter policy rows)
- `scripts/lib/worker-json/constants.ts`, `scripts/lib/worker-json/types.ts`, `scripts/lib/worker-json/validate.ts`, `scripts/lib/worker-json/validators/auditor.ts` (new)
- `scripts/lib/audit-route.ts` (new: dispatch predicate, dedup, repo/PR-target resolution) and `scripts/audit-route.ts` (new CLI) plus their `*.test.ts`
- `scripts/lib/build/content-gate-facts.ts` (only if the new files need a declared budget)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`AGENTS.md` roster row; `src/references/audit-route.md` carries the boundary section
(kaizen/hunt kinds consume `audit/remediation` issues and never re-hunt the same dimension;
`campaign-audit` unchanged); one pointer line in `src/references/hunt/` index if one exists.
New files are under `src/`, not `documentation/`; search-before-write done (no existing audit-route doc).

## Critical Files
- `src/agents/router.md`
- `src/agents/orchestrator.md`
- `scripts/lib/build/facts.ts`
- `scripts/checks/agents.check.ts`
- `scripts/lib/worker-json/constants.ts`

## Codebase Conventions
- New agent mirrors `hunter` registration: `AGENT_NAMES` (`scripts/lib/build/facts.ts:13`), deny matrix and `AGENT_FRONTMATTER_POLICY` rows (`scripts/checks/agents.check.ts:15-45`), `ROLE_FROM_TYPE`/`ROLE_PATTERN` (`scripts/lib/worker-json/constants.ts:78-91`), `Role` union (`scripts/lib/worker-json/types.ts:1`), a validator under `validators/` wired in `validate.ts`, and a schema section in `worker-schemas.md` (V-BRIEF-02 forbids inline status skeletons outside the role enum).
- Unlike `hunter`, the auditor writes files and opens a PR in the audited repo: deny only `Delete` (like `planner`), never the hunter's Write/Edit deny.
- Dispatch is a deterministic predicate in a script (ADR-003: pure function of JSON -> `bun run scripts/<name>.ts`, V-INVOKE-01 source-path form), not agent prose. Do NOT add a field to `route{}` unless unavoidable: `validateRoute` and `Route` must stay in parity (V-SHAPE-01). Preferred: orchestrator checks the audit marker from #1858 before the plan phase.
- Reuse `scripts/claim.ts` claim flow, `findings-ledger.json` dedup key `(vcode, file, line, issue_ref)`, forge adapter (`scripts/lib/forge-adapter/`) for issue/PR calls; multi-repo target comes from the issue's `repo` field, never `config.json` `repo`.
- Never reference Mercure `--auto`/`AUTO_MODE` (conformance check from #1859 enforces it).
- Content gates: `src/agents/*.md` <= 186 LOC/section, 323 LOC/file; `src/references/*.md` <= 267/606 (`CONTENT_GATE_BUDGETS`). Keep auditor.md thin, detail in audit-route.md.
- Never hand-enumerate dist trees; `bun run build` regenerates (`scripts/lib/build/targets.ts`).

## Database/API Schema Changes
- New worker return schema `auditor` (documented in `worker-schemas.md`): `{status: "complete"|"blocked"|"error", issue, audited_repo, dimension, mode, report_path, findings_path, pr: {number,url,draft:true}|null, remediations: [{finding_id, issue|null, dedup: "new"|"open-issue"|"prior-run"|"ledger"}]}`. `pr.draft` is always `true`; validator rejects `false`. `status` enum values defined once in `constants.ts`.
- `findings.json` shape is owned by the #1859 adapter; this plan adds no second schema.
- `route{}` unchanged (V-SHAPE-01).

## Execution Strategy & Stop Conditions
- If #1857/#1858/#1859 are not merged on `origin/main` when implementation starts, then stop and return blocked.
- If the #1859 adapter lacks an export the runner needs (findings parse, conformance, dedup key), then stop and report; do not re-implement it (V-INT-02).
- If the build produces a diff in a dist tree not listed in `targets.ts`, then abort and revert generated output.
- If any audit code path can call `gh pr merge` / a merge API, then halt: the runner must have no merge call site.
- If a V-SHAPE-01 or V-AUDIT-* check fails after wiring, then revert the route-field change and use the script predicate.

## Task Breakdown
- [ ] **Preflight**: confirm #1857/#1858/#1859 merged; read their exports and the audit-issue marker. — **AC**: `git log origin/main` shows all three merged and the plan's named adapter exports resolve by grep; otherwise status blocked.
- [ ] **Failing tests first** (`scripts/lib/audit-route.test.ts`, `scripts/verify.audit-route.test.ts`): dispatch, dedup, multi-repo, no-merge, fixture forge stub. — **AC**: tests exist and fail for the expected reason before implementation (CI red-before-green evidence in PR body).
- [ ] **Dispatch predicate** `scripts/lib/audit-route.ts` + CLI `scripts/audit-route.ts`: an ingested audit issue returns `route: "audit"`, others `feature`. — **AC**: router test asserts an `audit`-labelled fixture issue yields `audit` and is never handed to planner/implementer; a non-audit issue is unchanged.
- [ ] **Runner**: given fixture issue + stubbed forge, writes report and schema-valid `findings.json` into the audited repo path, opens exactly one draft PR in `issue.repo`, never calls a merge. — **AC**: fixture test asserts report + findings.json exist and pass the #1859 conformance validator, one draft PR create call on the issue's repo, zero merge calls.
- [ ] **Remediation filing with dedup** vs prior-run `findings.json`, open issues, ledger. — **AC**: first run files N issues labelled `audit/remediation`; second identical run files 0 (dedup test).
- [ ] **Multi-repo target**: PR repo and report path resolved from the issue's repo field. — **AC**: test with `config.repo` != `issue.repo` asserts forge calls target `issue.repo`.
- [ ] **Agent + registration**: `auditor.md`, `AGENT_NAMES`, deny/frontmatter rows, worker-json role/validator, `worker-schemas.md` section, AGENTS.md row. — **AC**: `bun run build` regenerates dist trees; agents/ground-truth/worker-json tests green in CI; AGENTS.md lists `auditor`.
- [ ] **Route playbook + boundary docs**: `audit-route.md` (steps 1-5, leave-open rule, kaizen/hunt + `campaign-audit` boundary) and one-line wiring in `router.md` and `orchestrator.md`. — **AC**: audit-route.md contains the strings `audit/remediation`, `campaign-audit`, `never re-hunt`; `grep -rniE 'AUTO_MODE|--auto' src/agents/auditor.md src/references/audit-route.md` is empty; content-gate and V-AUDIT-* checks green in CI.
- [ ] **CI verification**: push once; read CI job logs. — **AC**: CI head green incl. verify (V-AUDIT-*, content gates, build parity, V-SHAPE-01); no local full-suite run.

Never bump `facts.ts` counters (`AGENT_NAMES.length`-derived counts, `VCODE_TABLE_ROW_COUNT`, `EXPECTED_CHECK_COUNT`) as frozen literals; derive from the live value at implement time (+1 for the new agent / new check).

## Sprint Contract
Per-task ACs above are binding. Free tier unchanged: no change to default `scope_labels` handling beyond #1858, no new config key unless registered in `config-template.md` (V-CONFIG-02).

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

## Dependency Blast-Radius

Widening the `Role` union and `AGENT_NAMES` reaches every consumer keyed by role or agent list:
`scripts/lib/worker-json/{types,constants,validate}.ts`, `scripts/checks/agents.check.ts`,
`scripts/checks/inline-schema-drift.check.ts`, `scripts/campaign-resume-signal.ts`,
`scripts/worker-context-size.test.ts`, `scripts/verify.plugin-validate-ci.test.ts`, `README.md`
and `src/references/model-routing.md`. Each one is updated in this PR; CI's Protocol Conformance
and Claude Plugin Validate jobs exercise them.

## Scope Amendments

Files outside the declared Touch-Paths, required by the new `auditor` role:

- `scripts/checks/inline-schema-drift.check.ts`: `ROLE_STATUS_MAP` is `Record<Role, ...>`, so a new role needs a row.
- `scripts/campaign-resume-signal.ts`: its agent/worker role tables must know the auditor so a stop hook resolves it.
- `README.md`: the agent count derives from `AGENT_NAMES.length`.
- `scripts/worker-context-size.test.ts`: the live-tree test lists every agent.
- `src/references/model-routing.md`: per-agent tier and effort tables need an `auditor` row.
- `scripts/verify.plugin-validate-ci.test.ts`: its expected `agents/` roster lists every shipped agent file.
- `documentation/INDEX.md`: regenerated index.
