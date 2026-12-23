# Blackhole — Claude Code

Project memory for sessions in this checkout (`./.claude/CLAUDE.md`). Plugin-shipped context is the `blackhole` skill, not a root `CLAUDE.md`.

## Run the campaign

```bash
/blackhole:blackhole run
```

The skill is owner-invoked, so a prose prompt cannot load it. `/goal run blackhole until empty` is an optional loop, set after the skill is loaded.

## Install the plugin

```bash
/plugin marketplace add https://github.com/CorentinLumineau/blackhole
/plugin install blackhole@blackhole-marketplace
```

## Forge backends

Campaign forge integration supports **GitHub** (`gh`), **Gitea** (`gt`, Gitea's CLI used as a REST transport; not Graphite's `gt`), and **GitLab** (`glab`).
Set `.blackhole/config.json` → `"forge"` to `github`, `gitea`, or `gitlab`, or omit it to
auto-detect from `git remote origin`. Run `bun run doctor` to verify CLI auth for the active
backend. See [ADR-027](documentation/decisions/ADR-027-forge-adapter-interface.md).

## References

- Agent roster and triggers: [AGENTS.md](../AGENTS.md)
- Skill entry: [skills/blackhole/SKILL.md](skills/blackhole/SKILL.md)
