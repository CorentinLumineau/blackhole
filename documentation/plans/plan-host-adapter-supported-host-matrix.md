---
type: plan
summary: "Plan for the HostAdapter interface and five-host supported matrix (claude, cursor, antigravity, grokbot, generic) with unknown-host fail-closed usage"
status: archived
outcome: implemented
review_trigger: "on issue-close #1754"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1754

## Objective

Retro-plan for the already-open PR #1765 (branch `antigravity/issue-1754`). Introduce a `HostAdapter` interface and registry (`scripts/lib/host-adapter.ts`) and route host detection, surface resolution, usage/quota source selection and spawn-pattern capability through it. Expand the runtime host matrix to `claude | cursor | antigravity | grokbot | generic`. An `unknown` host without `--host` must never read the Claude statusline/OAuth cache: it returns `unavailable` with a reason and the existing fail-open (`parallel_max`). `--usage-file` stays honoured on every host. Slice of umbrella #1752 (phase A); claim lanes (`scripts/agent_claim.py`) and hook/settings roots are not moved.

## Touch-Paths

Source:
- `scripts/lib/host-adapter.ts` (new), `scripts/lib/host-adapter.test.ts` (new)
- `scripts/lib/run-context.ts`, `scripts/lib/run-context.test.ts`
- `scripts/lib/usage-source.ts`, `scripts/lib/usage-source.test.ts`, `scripts/usage-probe.test.ts`
- `scripts/run-context.ts`, `scripts/usage.ts`, `scripts/usage-budget.ts`, `scripts/pace-gate.ts`, `scripts/pace-floor.ts`
- `src/references/run-context.md`, `src/references/status-page.md`
- `documentation/decisions/ADR-046-run-context-resolution.md` (Amendment 2026-12-01)
- `fixtures/run-context/unknown-host-no-forge.json`

Generated (plus all generated dist trees per `scripts/lib/build/targets.ts`; produced by `bun run build`, never hand-edited): `references/`, `skills/blackhole/references/`, `.claude/skills/`, `.cursor/skills/`, `.agents/build/skills/`, `codex-skills/`, `plugins/blackhole/`, `plugins/blackhole-claude/`, `plugins/blackhole-agent-plugins/` copies of the two changed references and of the six changed scripts plus `lib/host-adapter.ts`, `lib/run-context.ts`, `lib/usage-source.ts`.

Owner-gated paths per contributor contract: none (no `contributor-contract.json` in this repo).

## Documentation Impact

`src/references/run-context.md` and `src/references/status-page.md` (usage-source wording: unknown host no longer reads the Claude cache; five-host matrix); ADR-046 amendment. No other companion docs affected.

## Task Steps

1. Add `scripts/lib/host-adapter.ts`: `CONFIGURED_HOSTS` as an object map (V-VOCAB-01 avoids an array literal containing `cursor`), `HostAdapter` type (`id`, `detectPriority`, `detect`, optional `detectSurface`, `usage` descriptor, `spawn` capabilities), `HOST_ADAPTERS` registry for the five hosts, `UNKNOWN_HOST_USAGE`, helpers `detectHostAdapter`, `detectHostFromAdapters`, `detectSurfaceFromAdapters`, `getHostAdapter`, `isConfiguredHost`, `isHost`, `HOST_CHOICES_PIPE`, `HOST_CHOICES_LIST`.
   - **AC**: `host-adapter.test.ts` asserts the registry keys equal the five hosts, `HOST_CHOICES_PIPE === 'claude|cursor|antigravity|grokbot|generic'`, priority-ordered detection, and that `generic` is never auto-detected.
2. Route `run-context.ts` (`detectHost`, surface detection, spawn pattern) through the adapter registry; surface markers become per-host (a non-claude host no longer picks up `CLAUDE_CODE_*`).
   - **AC**: `run-context.test.ts` covers the five-host matrix and per-host surface; existing run-context cases stay green; `fixtures/run-context/unknown-host-no-forge.json` matches the resolved output.
3. Route `usage-source.ts` provider selection through `HostAdapter.usage`: Claude reads the rate-limit cache, Antigravity `agy -p /usage`, Cursor/Grok Bot/generic/unknown return `unavailable` with an explicit reason; `--usage-file` first on every host.
   - **AC**: `usage-source.test.ts` has a case that an `unknown` host with a populated `~/.claude`/`CLAUDE_CONFIG_DIR` cache returns `unavailable` and never opens that cache; Claude cache and Antigravity paths unchanged; `--usage-file` honoured for `unknown`.
4. CLI `--host` accepts all five hosts in `run-context.ts`, `usage.ts`, `usage-budget.ts`, `pace-gate.ts`, `pace-floor.ts`, with usage text derived from `HOST_CHOICES_PIPE`.
   - **AC**: `scripts/usage-probe.test.ts` and `host-adapter.test.ts` accept `--host grokbot|generic` and reject `codex`.
5. Update `src/references/run-context.md`, `src/references/status-page.md` and amend ADR-046 (HostAdapter, five-host matrix, unknown fail-closed; Cursor/Grok Bot quota documented as none plus file fallback; Codex uses `generic`). Run `bun run build` so generated trees match.
   - **AC**: committed generated trees equal build output (CI build-drift check green); ADR-046 carries the `## Amendment (2026-12-01, #1754)` section.
6. Push and read CI on the PR head; CI is the only verifier (no local tests).
   - **AC**: `gh pr checks 1765 -R CorentinLumineau/blackhole` all required checks green.

## Codebase Conventions

- Object-map host vocabulary, not array literals containing `cursor` (V-VOCAB-01); build output via `bun run build` only, never hand-edited (`scripts/lib/build/targets.ts` is the SSOT for trees).
- Adding a host is a new `HOST_ADAPTERS` entry, never another branch at call sites (V-OCP / V-INT-02); call sites import from `host-adapter.ts`.
- Pace/usage unavailability fails open through the existing `parallel_max` path; never a silent GO and never another product's cache.
- No local tests (owner rule); CI verifies.

## Quality Notes

Pareto: Gain 7, Effort 4, Priority 7 x 7 = 49 (>= 30). Retro-plan: describes the existing PR #1765 diff, no new scope.
