---
type: reference
summary: "Rules a Google Labs Stitch Loop PR (stitch/* branch) must follow to be mergeable in blackhole"
status: current
review_trigger: "on rule update"
created: 2026-12-11
last_updated: 2026-12-28
related: [documentation/reference/product-principles.md]
---

# Stitch contribution rules: blackhole

Google Labs Stitch Loop opens PRs here on `stitch/*` branches. The Stitch workspace reads this file
as a skill ("Blackhole contribution rules"); the monorepo keeps the workspace's other skills in
`tools/loops/stitch-skills/`. The weekly T3 `agent-lessons` loop proposes edits to this file when
the same refusal cause appears on two Stitch PRs. A rule is added only with the refused PRs or the
binding rule it comes from.

## Never touch

1. **Workflows**: `.github/workflows/**`. A workflow change is an owner gate (#2188, #2189 add
   workflows and wait unreviewed).
2. **Generated trees.** Edit `src/`, `templates/` or `scripts/`, then run `bun run build` and commit
   the regenerated output with it. Never hand-edit the build outputs (`.cursor/`, `.claude/`, `.agents/build/`,
   `plugins/`, `skills/`, `agents/`, `rules/`, `references/`,
   `.claude-plugin/`). `workflows/campaign-chains.js` is a build output too: edit its parts in
   `workflows/src/campaign-chains/`.
3. **Campaign state and releases**: `.blackhole/**`, the `version` in `package.json`, `cliff.toml`.
   Releases are cut by the cadence workflow only (ADR-060, ADR-063).
4. **V-code severities.** Do not add a V-code or change a severity in
   `src/references/blackhole-vcodes.md` without an issue that asks for it.

## Scope

5. **One concern per PR.** A title that lists several changes ("enforce X, Y and Z", #2111, #2154)
   is split into one PR each.
6. **No unrequested behaviour change.** Change campaign behaviour only for an open issue, and say
   which one. Otherwise ship behaviour-preserving work: bug fixes with a failing test first,
   performance, test coverage, dead code.
7. **Respect the owner rulings** in `documentation/reference/product-principles.md` (for example,
   stacking is the only behaviour; merge mode has no default).

## Shape of a mergeable PR

8. Conventional Commit title; `Closes #N` in the body when an issue exists.
9. Tests first for new logic. `bun run verify` and `pr-lint` must pass.
10. A script step that is a pure function of files or JSON is a `bun run scripts/<name>.ts`
    invocation, not agent prose (ADR-003).
