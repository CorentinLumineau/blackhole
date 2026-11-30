---
issue: #458
plan_base_commit: 4446419493e5e7a11edf5f111d1d19d18220383e
track: quick
task_type: docs
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #458

## Objective

Add a compact, token-frugal attack-signature reference layer (CWE IDs + per-category
grep/search patterns + exploitability hooks) so security-mode review has concrete patterns
to scan for — without restating them inline in agent prompts. Signatures narrow the
diff-scoped search; every security finding still passes the existing `V-SEC-06`
exploitability gate unchanged.

This closes GAP-6's **signature-layer** residual only. The proactive full-codebase security
sweep remains out of scope (issue body § Scope boundary).

## Verified prerequisite state

- `route.security_review_required: true` on this issue — the planner's Quick-track threat
  screen ran: this change adds agent reference prose and updates parity audit docs; it does
  not touch auth/authz implementation, user data paths, or network endpoints →
  `threat_screen_passed: true`, track stays `quick`.
- `src/references/review-core.md` § Security-mode review step 3 currently injects
  "self-contained instructions (not a vendored import)" — the issue AC explicitly reverses
  this: cite a reference file, do not restate signatures in the prompt.
- `src/agents/reviewer.md` § 4 Security Checks covers hardcoded secrets and
  `V-SEC-11` but has no attack-signature citation — wiring lands here plus
  `review-core.md`.
- Mercure's `security-owasp/references/*.md` files are the **shape inspiration** (CWE +
  grep patterns + exploitability context) but blackhole's file must stay compact per issue
  body ("token-frugal design") — table rows, not multi-page tutorials.
- `blackhole-vcodes.md` is hot-file-locked this wave (#449 holds the lock) — this plan
  does **not** touch it; no `EXPECTED_CHECK_COUNT` bump required (no new
  `scripts/checks/*.ts` module).

## Touch-Paths

- `src/references/security-attack-signatures.md` — **new** compact signature reference
  (create)
- `src/references/review-core.md` — § Security-mode review step 3: cite the new file for
  diff-scoped pattern scan; retain `V-SEC-06`/`V-SEC-07` cross-refs unchanged
- `src/agents/reviewer.md` — § 4 Security Checks: add security-mode bullet citing
  `security-attack-signatures.md` by path (no inline pattern restatement)
- `documentation/audits/mercure-parity-surface.md` — GAP-6 row + § 5d residual update
- `documentation/audits/mercure-parity-matrix.md` — PM-098 row status `gap` → `covered`
  (signature layer landed; proactive sweep residual stays named in the note)
- `scripts/security-attack-signatures.test.ts` — **new** structural regression test locking
  AC category/CWE coverage (optional but recommended — keeps the reference file from
  silently shrinking)
- plus all generated dist trees per `scripts/lib/build/targets.ts` — do not hand-enumerate
  `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/`

## Documentation Impact

`docs_governance.enabled: true` — populated per plan-template convention.

- `documentation/audits/mercure-parity-surface.md` — consumer of the GAP-6 AC; update § 5
  table row and § 5d prose to record signature layer as landed, name remaining residuals
  (proactive sweep, cross-run recall) unchanged
- `documentation/audits/mercure-parity-matrix.md` — PM-098 row flip; keeps matrix aligned
  with surface doc
- Search-before-write: no existing `documentation/` file covers attack signatures — the
  agent-facing reference correctly lives under `src/references/` (same class as
  `review-core.md`, not `documentation/` tree content); parity audit docs are the only
  `documentation/` touchpoints

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` to confirm baseline green before
  edits. — **AC**: exit 0, pass count quoted in completion evidence.

- [ ] **Author `src/references/security-attack-signatures.md`**: create a compact reference
  with one `##` section per required category and a table per section. Each table row must
  carry exactly: `CWE`, `Search pattern` (grep/ripgrep-ready, diff-scoped), `Exploitable
  when` (one line — what separates a genuine hit from a false positive). Required
  categories (issue AC minimum):
  1. **Injection** — SQL (`CWE-89`), NoSQL (`CWE-943`), OS command (`CWE-78`), template
     (`CWE-1336` or nearest applicable template-injection CWE)
  2. **Broken access control / IDOR** (`CWE-639`, `CWE-285`)
  3. **Permissive CORS** (`CWE-942`)
  4. **Weak cryptography** (`CWE-328`, `CWE-256` — weak hash / plaintext password storage)
  5. **Unsafe deserialization** (`CWE-502`)
  6. **SSRF** (`CWE-918`)

  Open with a one-paragraph scope note: signatures are diff-scoped search aids; every
  finding still requires a concrete attack scenario per `V-SEC-06` — signatures never bypass
  validation.

  — **AC**: `rg -c 'CWE-89|CWE-943|CWE-78|CWE-639|CWE-942|CWE-328|CWE-502|CWE-918'
  src/references/security-attack-signatures.md` returns ≥ 8; each of the six `##` category
  headings is present; no category section is prose-only (every section has ≥ 1 table row
  with all three columns populated).

- [ ] **Wire `review-core.md`**: in § Security-mode review step 3, replace the
  "self-contained instructions (not a vendored import)" framing with: when the gate
  resolves `true`, the reviewer prompt gains a diff-scoped attack-signature scan block
  that **cites** `security-attack-signatures.md` by repo-relative path and instructs
  applying only patterns whose changed lines appear in the PR diff. Step 4 (`V-SEC-06`)
  and step 5 (`V-SEC-07`) prose stays verbatim — no weakening. § Reviewer prompt
  requirements item 5 must cite the same file path (not restate patterns).

  — **AC**: `grep -n 'security-attack-signatures.md' src/references/review-core.md`
  matches ≥ 2 lines (step 3 mechanism + § Reviewer prompt requirements item 5);
  `grep 'not a vendored import' src/references/review-core.md` returns 0 matches.

- [ ] **Wire `reviewer.md`**: under `### 4. Security Checks`, add one bullet (after the
  existing `V-SEC-11` bullet, before `### 5. Integration Coherence`) scoped to
  security-mode only: when `review-core.md` § Security-mode review's gate resolves
  `true`, run the diff-scoped pattern scan per `security-attack-signatures.md` — cite by
  path, do not restate patterns in this section. Explicit non-goal bullet: a pattern
  match alone is never sufficient for a `BLOCK` finding — `V-SEC-06` attack scenario
  required.

  — **AC**: `grep -n 'security-attack-signatures.md' src/agents/reviewer.md` matches
  exactly 1 line inside § 4; `grep -c 'V-SEC-06' src/agents/reviewer.md` count is ≥
  pre-edit count (gate cross-ref preserved, not removed).

- [ ] **Update parity audit docs**: in `mercure-parity-surface.md`, update the GAP-6 table
  row (§ 5) and § 5d prose — signature layer residual closed, name remaining residuals
  (proactive full-codebase sweep, cross-run recall). In `mercure-parity-matrix.md`, flip
  PM-098 status `gap` → `covered` with a citation to
  `src/references/security-attack-signatures.md` and note the sweep residual remains open.

  — **AC**: `grep 'attack-signature' documentation/audits/mercure-parity-surface.md`
  shows the GAP-6 row no longer lists "no CWE/attack-signature layer" as an open residual;
  `grep 'PM-098' documentation/audits/mercure-parity-matrix.md` shows `covered`.

- [ ] **Add structural regression test** (`scripts/security-attack-signatures.test.ts`):
  lock the six category headings and minimum CWE set from the Author task — mirrors
  `scripts/kaizen-docs-kind.test.ts`'s content-shape pattern. No new
  `scripts/checks/*.check.ts` (no `EXPECTED_CHECK_COUNT` bump).

  — **AC**: `bun test scripts/security-attack-signatures.test.ts` exits 0.

- [ ] **Rebuild and verify**: `bun run build` then `bun run verify`. Spot-check one
  generated dist copy of `reviewer.md` and `review-core.md` under
  `scripts/lib/build/targets.ts`'s target list contains the new citation.

  — **AC**: full suite green; dist trees updated; completion evidence quotes verify exit
  code.

## Sprint Contract

| Task | AC | Result |
|---|---|---|
| Author signature reference | 6 categories, ≥ 8 CWE rows, pattern + exploitability columns | pending |
| Wire review-core.md | ≥ 2 citations, vendored-import phrase removed | pending |
| Wire reviewer.md | 1 §4 citation, V-SEC-06 preserved | pending |
| Update parity audit docs | GAP-6 + PM-098 reflect signature layer landed | pending |
| Structural regression test | `bun test` green on new test file | pending |
| Rebuild and verify | Full suite green, dist updated | pending |

## Pareto estimate

Gain 7 × (11 − Effort 3) = **56** (above filing floor 30).
