---
type: reference
summary: "Shared facts for every milestone plan of over-engineering-reduction: decisions, conventions with their source files, open pull requests that overlap, and what not to repeat"
status: current
review_trigger: "before each milestone plan is written"
created: 2026-12-28
last_updated: 2026-12-28
related:
  - documentation/milestones/_active/over-engineering-reduction/README.md
---

# Shared discovery: over-engineering-reduction

## Decisions

- ADR-147: read-only gates, one engine that merges, the intent in `queue.json`, resume by asking the forge what landed.
- ADR-147: a reader that a forge does not have yet answers `wait`, never `merge`.
- ADR-148: stop lines always apply; `enabled` controls sizing only.
- ADR-148: `NO-SPAWN` comes before `NO-NEW-STARTS`, so the five-hour line holds in every weekly state.
- ADR-061: no new blocking hook. ADR-085: a campaign initiative lives in `queue.json`; this one is run by hand and does not.

## Conventions

| Touchpoint | Pattern | Source |
|------------|---------|--------|
| Command flags | `parseFlags`, `unknownFlagKeys`; exit 2 on bad usage | `scripts/lib/argv-flags.ts` |
| JSON writes | `writeJsonAtomic`, never `writeFileSync` on state (V-JSONWRITE-01) | `scripts/lib/fs.ts` |
| JSON reads | `readJsonFile` | `scripts/lib/fs.ts` |
| Forge calls | `ForgeAdapter`, one implementation per forge | `scripts/lib/forge-adapter/types.ts` |
| Commands quoted in prose | Must match the usage text of the script (V-SCRIPTCALL-01) | `src/references/blackhole-vcodes.md` |
| Generated copies | Edit `src/` and `scripts/`, then regenerate; never edit a copy | `scripts/build.ts` |
| Hold and batch wait | `prHolds` | `scripts/lib/pr-drain.ts` |
| Tests | `<name>.test.ts` beside the script, `bun test` | `package.json` |

## Open pull requests that overlap (2026-12-28)

| Pull request | File | Milestone |
|--------------|------|-----------|
| #3285 | `scripts/wave-plan.ts` | M3 |
| #3239 | `scripts/merge-train.ts`, `src/references/merge-gate.md` | M5, M6 |
| #3745 | `src/references/config-template.md` | M2 |

## Do not repeat

- Do not write the batch wait or the external verdict again: both exist in code.
- Do not trust the exit code of a merge: read the landing.
- Do not treat a failed usage gate as "no limit": the runtime prose reads a failed gate as "no cut".
