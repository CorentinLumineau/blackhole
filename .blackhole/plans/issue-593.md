---
issue: 593
plan_base_commit: 970fcf8
track: quick
task_type: docs
execution_mode: docs-only
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #593

## Objective

Promote the completed investigator research (`.blackhole/plans/issue-593-research.md`,
confidence 82) into a durable `documentation/` artifact that answers every checklist item in
issue #593 and records the **owner-facing recommendation**: Cloudflare `@cloudflare/ci` is **not**
a viable free-tier GitHub Actions replacement for blackhole today; retain GitHub Actions +
self-hosted `[self-hosted, mba]` / `ubuntu-latest` fork split. No workflow, Worker, or CI
platform migration — documentation-only closure.

## Touch-Paths

- `documentation/audits/analysis-cloudflare-ci-free-tier.md` (new)
- `documentation/INDEX.md`

## Documentation Impact

- `documentation/audits/analysis-cloudflare-ci-free-tier.md` — new durable research record
  (primary deliverable)
- `documentation/INDEX.md` — append one row (`V-DOCHEALTH-02`)
- `documentation/audits/analysis-ci-pipeline.md` — **no edit** (search-before-write: existing
  doc covers GitHub Actions warm-runner optimization, not Cloudflare viability; cross-link only
  via the new doc's `related` frontmatter)
- `ARCHITECTURE.md` — **no edit** (research confirms status quo: CI/CD = GitHub Actions
  `verify.yml`; no new Active Constraint warranted — evaluation is advisory, not a protocol
  invariant)

## Task Breakdown

- [ ] **TDD Baseline Verification**: N/A — `execution_mode: docs-only` suppresses the
  failing-test-first mandate. Substitute: run `bun run verify` on a clean worktree before
  branching and record pass/fail. — **AC**: baseline verify exits 0; check count quoted in
  completion evidence.
- [ ] **Search-before-write**: Grep `documentation/` and `documentation/INDEX.md` for
  `cloudflare`, `Cloudflare CI`, `@cloudflare/ci`, and `Artifacts`. Confirm no existing doc
  covers this concern (expected: zero matches per research). — **AC**:
  `rg -i 'cloudflare|@cloudflare/ci' documentation/` returns zero matches before the new file
  is created.
- [ ] **Author durable research doc**: Create
  `documentation/audits/analysis-cloudflare-ci-free-tier.md` with `doc-governance.md` lifecycle
  frontmatter (`type: research`, `status: current`, `review_trigger: "on release"`,
  `created`/`last_updated` = PR date) and `related:` including
  `documentation/audits/analysis-ci-pipeline.md`, `.github/workflows/verify.yml`, and
  `documentation/reviews/release-v0.13.1-to-head-audit.md`. Body must incorporate the research
  substance and explicitly close every issue #593 checklist item with a verdict:

  | Checklist item (issue #593) | Required section / verdict |
  |-----------------------------|----------------------------|
  | Free tier limits | § Free tier limits — **not viable on Workers Free** (10 ms CPU/step, Sandbox unavailable, Artifacts unavailable) |
  | vs GitHub Actions free tier | § vs GitHub Actions — public repo + self-hosted wins on cost/latency |
  | Self-hosted runner alternative | § blackhole fit — **no replacement case**; keep current split |
  | Artifacts vs GitHub | § Artifacts — complementary mirror, not VCS replacement |
  | Self-healing CI (Healer / kimi) | § Self-healing — blocked on Free; Paid Neuron budget risk |
  | Python support | § Python — feasible via Sandbox (`pytest`, `ruff`, `mypy`) |
  | Cold start / latency | § Latency — higher than warm self-hosted; no published p50/p95 |
  | Monorepo support | § Monorepo — CI SDK "coming soon"; Workers Builds is deploy-only |

  Include an **Executive Summary** with the one-line recommendation and minimum Paid cost
  ($5/mo Workers + container/Artifacts usage). Preserve numbered **Sources** from the research
  note (external URLs + in-repo citations). — **AC**: file exists; frontmatter validates;
  `rg -c '## ' documentation/audits/analysis-cloudflare-ci-free-tier.md` returns ≥ 8 section
  headings covering the table rows above; Executive Summary contains "not a viable" or
  equivalent explicit negative recommendation.
- [ ] **INDEX row**: Append one row to `documentation/INDEX.md` per `doc-governance.md` §
  INDEX.md Maintenance (5-column schema, path relative to `documentation/`):

  `audits/analysis-cloudflare-ci-free-tier.md | Cloudflare @cloudflare/ci free-tier viability for blackhole CI | research | current | on release`

  — **AC**: `rg 'analysis-cloudflare-ci-free-tier' documentation/INDEX.md` returns exactly one
  match; `bun run scripts/doc-health-signal.ts` (or `bun run verify` if it runs doc-health)
  reports no `V-DOCHEALTH-01`/`V-DOCHEALTH-02` failure for the new path.
- [ ] **Verify Integrity**: Run `bun run verify`. — **AC**: exits 0; only Touch-Paths files
  changed; PR body includes `Closes #593` and states the recommendation (retain GitHub Actions,
  do not adopt Cloudflare CI).

## Sprint Contract

| Task | Acceptance criterion |
|------|---------------------|
| Baseline verify | verify green before edit; count quoted |
| Search-before-write | zero pre-existing cloudflare docs in `documentation/` |
| Research doc | frontmatter + 8 checklist verdicts + Executive Summary recommendation |
| INDEX row | one row, doc-health clean |
| Verify Integrity | verify green; `Closes #593` in PR |
