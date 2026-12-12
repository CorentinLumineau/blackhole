---
type: reference
summary: "Inventory of in-repo dev-process skills: one row per canonical skill with sources, action and plugin target, plus an excluded list with reasons"
status: current
review_trigger: "on issue-close #2118"
created: 2026-12-12
last_updated: 2026-12-12
related:
  - documentation/reference/decision-log.md
---

# Dev-process skills inventory

Slice of #2118 (tracked by #2300). The sweep covers the in-repo skill surfaces only: `.claude/skills/`, `skills/`, `.agents/build/skills/` and the `src/` skill sources. Out-of-repo surfaces are listed as owner tasks, not inspected here.

Actions: `move` (relocate to the plugin), `merge` (fold into another canonical skill), `keep` (stay where it is), `delete` (remove).

## Canonical skills

| canonical skill | sources | action | plugin target |
|---|---|---|---|
| blackhole | `src/SKILL.md` (authored source), `skills/blackhole/` (generated plugin tree), `.claude/skills/blackhole/` (generated local copy), `.agents/build/skills/blackhole/` (generated workspace copy) | keep: edit `src/` only, regenerate the rest with `bun run build` | `skills/blackhole/` of the blackhole plugin |
| shadcn | `vendor/shadcn/skill/` (pinned upstream source), `skills/shadcn/` (generated plugin tree), `.claude/skills/shadcn/` (generated local copy), `.agents/build/skills/shadcn/` (generated workspace copy) | keep: bundled copy of the pinned upstream skill, refresh by re-pinning the vendor source | `skills/shadcn/` of the blackhole plugin |

## Excluded

Every sweep item that is not a row above, with its reason.

| item | reason |
|---|---|
| `.claude/skills/prj-create-release/` | Repo-maintenance skill for cutting this repository's own releases; not a dev-process skill a consumer needs, stays local. |
| `.claude/skills/prj-mercure-sync/` | Repo-maintenance skill for syncing against upstream plugin releases; stays local. |
| `.agents/build/agents/`, `.agents/build/hooks/`, `.agents/build/rules/`, `.agents/build/templates/` | Generated build output that is not a skill; edit `src/` and rebuild. |
| `.agents/build/skills/*` | Generated copies of the canonical skills above; listed there as sources. |
| `skills/*` and `.claude/skills/{blackhole,shadcn}` | Generated copies of the canonical skills above; listed there as sources. |
| Monorepo `tools/antigravity-dispatch/` | Outside this repository; owner task under #2118. |
| Home-directory skill folders (`~/.claude*/skills`) | Outside this repository; owner task under #2118, not inspected. |
| Grok Bot skills | Outside this repository; owner task under #2118, not inspected. |
| Plugin release | Out of scope for #2300; handled after the full inventory lands. |
