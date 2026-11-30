---
issue: 1019
route: design
decision_type: architecture-choice
status: blocked
---
# Issue #1019 design — plugin-only installs and `bun run --cwd <dir> scripts/...`

## Options
- **A** — bundle rewrite drops `--cwd`; scripts rely on `--repo-root` only.
- **B** — keep `--cwd <dir>`, prefix only the script path with `"${BLACKHOLE_PLUGIN_ROOT:-.}"` (unset ⇒ `.` under `--cwd`, #798 preserved); ship the scripts; build fails on any compiled line still running a repo-relative script. **Implemented in PR #1051.**
- **C** — bundled dispatcher `bin/blackhole-run`.

## Verdict (`design-aggregate.ts`, input `issue-1019-aggregate-input.json`)
`status: blocked`, reason `dominance`. All three scorers chose **B**: primary +18.8%, critic_a +24.4%, critic_b +7.3% (threshold 30).
Critic enum normalization: the critic brief used HIGH/MEDIUM/LOW and `shared`; mapped mechanically HIGH→CRITICAL, MEDIUM→NOTABLE, LOW→MINOR, shared→domain-inherent before aggregation. No CRITICAL finding targets B.

## Domain-inherent risk raised by critic_b
All options rely on SessionStart exporting `BLACKHOLE_PLUGIN_ROOT`; unset in a consumer repo, the `:-.` fallback silently points at a repo-relative path. Candidate follow-up: a loud `:?` form in bundled output, or a `doctor` check.

### What the owner needs to decide (R-003 executive summary)
1. **Decision**: approve option B (PR #1051 as written) or pick A/C.
2. **Recommendation**: B, unanimous across scorers; margin under the autonomy threshold only because A is also cheap.
3. **Consequence of B**: self-hosting unchanged; plugin-only installs gain the ~14 `--cwd` call sites; 11 more script files ship in the bundle.
4. **If no answer**: PR #1051 stays open, issue #1019 `blocked: awaiting-design-approval`.
