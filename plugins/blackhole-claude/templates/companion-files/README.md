# Companion-file templates — blackhole campaign

Source templates for the companion files that `reviewer.md` §10's V-ADA audit
(`V-ADA-01/02/03/05/06/07`) checks for: `ARCHITECTURE.md`, `AGENTS.md`, `DESIGN.md`. Also
includes `product-principles.md.template`, the owner-rulings ledger `reviewer.md` §19's
`V-RULE-01` audit checks for, and `journeys.md.template`, the first companion file whose
activation is driven by a **hunt kind** (`ux-coherence`) rather than by project structure or
frontend detection — see § `journeys.md` hunt-kind gate below.
`src/SKILL.md` Phase 0's companion-file scaffold step creates these at the repo root
when missing — see that step for the full runtime contract; this README documents
what each template is for and the substitution/skip rules the scaffold follows.

## Templates

| File | Root file it seeds | Scope |
|------|--------------------|-------|
| `ARCHITECTURE.md.template` | `ARCHITECTURE.md` | Repo root — living codebase comprehension doc |
| `AGENTS.md.template` | `CLAUDE.md` | Repo root — behavioral config; `AGENTS.md` is a symlink to it |
| `DESIGN.md.template` | `DESIGN.md` | Repo root — visual design tokens, frontend-only |
| `product-principles.md.template` | `documentation/reference/product-principles.md` | Owner-rulings ledger — unconditional, not frontend-gated, same skip-if-exists treatment as `ARCHITECTURE.md`/`AGENTS.md` |
| `journeys.md.template` | `documentation/reference/journeys.md` | `documentation/reference/` — hunt-kind-gated: `kaizen.enabled && kaizen.kinds` includes `ux-coherence`, the first companion file activated by a hunt kind rather than project structure or frontend detection |
| `package-AGENTS.md.template` | *(reference only)* | Per-package `AGENTS.md` — not auto-instantiated |
| `package-ARCHITECTURE.md.template` | *(reference only)* | Per-package `ARCHITECTURE.md` — not auto-instantiated |

`package-*.template` files ship for future/manual use only. The scaffold step does
**not** walk detected monorepo packages and instantiate these per-package — that is
a deliberate non-goal (a reasonable future issue, not this one's scope).

## `{project-name}` substitution

The scaffold reads `.blackhole/config.json`'s `repo` field (`owner/repo-name`
format — see `src/references/config-template.md`) and substitutes the segment
after the `/` for every `{project-name}` placeholder. When `config.repo` is
absent or does not contain a `/`, it falls back to `basename "$(pwd)"` (the repo
root directory's own name).

## Shared-format templates

`product-principles.md` and `DESIGN.md` are also written by mercure. When mercure is active its own
template is read at runtime from its install directory (`SHARED_FORMAT_TEMPLATES` in
`scripts/lib/companion-file-sync.ts`), and the file here is the fallback. `scripts/record-ruling.ts`
takes the ruling entry layout from the same place.

## Skip-if-exists, never overwrite

The scaffold step creates `ARCHITECTURE.md` / `AGENTS.md` / `DESIGN.md` /
`documentation/reference/product-principles.md` **only when the target file does not
already exist**. An existing file — however stale — is left untouched. This makes the
scaffold idempotent: running Phase 0 repeatedly never clobbers a companion file a human
or agent has since edited.

`AGENTS.md` is created by `companion-file-sync.ts --scaffold-agents`, which writes `CLAUDE.md`
from `AGENTS.md.template` and links `AGENTS.md` to it. An existing `CLAUDE.md` keeps its content
and gets the link; an existing `AGENTS.md`, file or link, or a `CLAUDE.md` link that does not
resolve, stops the command before any write. The link needs symlink support (on Windows, developer
mode or elevation): without it the command fails after `CLAUDE.md` is written, and there is no copy fallback.

## `DESIGN.md` frontend gate

`DESIGN.md` is created only when both of these hold:

1. `docs_governance.enabled` resolves to `true` (on by default; an explicit `false` skips this —
   SSOT: `config-template.md`'s `docs_governance.enabled` row), the config gate
   that wraps this entire scaffold step.
2. `bash "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/detect-frontend.sh` emits `frontend=yes` on the target repo.

`scripts/detect-frontend.sh` is the single source of truth for the
frontend-detection keyword set — this scaffold invokes it rather than
restating any part of that keyword list.

## `journeys.md` hunt-kind gate

Unlike every other companion file, `journeys.md` is not gated on universal scaffolding
(`ARCHITECTURE.md`/`AGENTS.md`/`product-principles.md`) or on frontend detection
(`DESIGN.md`). It is created only when **all three** hold:

1. `docs_governance.enabled` resolves to `true` (on by default; an explicit `false` skips this —
   SSOT: `config-template.md`'s `docs_governance.enabled` row), the config gate
   that wraps this entire scaffold step.
2. `kaizen.enabled` is `true`.
3. `kaizen.kinds` contains `ux-coherence`.

This triple gate keeps a hunt-kind-scoped artifact from being written into every consumer
repo's scaffold regardless of whether that repo has opted into the kind that reads it
(`src/references/hunt/ux-coherence.md` § Scan heuristics, journeys heuristic).

Creating `documentation/reference/journeys.md` under `documentation/` means `doc-health.check.ts`'s
`V-DOCHEALTH-02` requires it to have a `documentation/INDEX.md` row — the scaffold upserts that
row automatically: at bootstrap via `--backfill-journeys-summary`, and at implement-time (for a
`journeys.md` created by an older campaign build) via `runCompanionFileSync`'s unconditional
check. No manual `documentation/INDEX.md` edit is needed.

The instantiated `journeys.md` ships with frontmatter `status: template` and an
`<!-- STATUS: unfilled template ... -->` sentinel comment. The `ux-coherence` journeys band
treats a still-`status: template` file as **not yet ground truth** and no-ops for the wave
(logged, not failed) rather than auditing against placeholder content — the owner must replace
the template's example `## Job:` section with real, owner-approved core user jobs and flip
`status` to `current` before the journeys heuristic audits normally.

## Implement-time sync (Phase 5.5)

`src/references/companion-file-sync.md` performs the same `{project-name}` template
substitution as this scaffold step, but only on diff-scoped triggers during implement
(`implementer.md` § Companion-file Sync). Phase 0 remains bootstrap-only for initial creation.

## Full contract

See `src/SKILL.md` Phase 0's "Companion-file scaffold" step for the exact
gating, ordering, and fallback logic the orchestrator executes at runtime.
