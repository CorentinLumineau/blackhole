---
type: audit
summary: "Per-release log of the Claude model-release routine: model ids, effort, prompt and harness findings, and what was fixed or filed"
status: current
review_trigger: "on Claude model release"
created: 2026-12-22
last_updated: 2026-12-22
related:
  - .claude/skills/prj-model-release/SKILL.md
  - src/references/model-routing.md
  - documentation/investigations/research-reasoning-effort-is-an-unrouted-spawn-dimension-model-routing-md-pins-model-tier.md
---

# Claude Model Releases — Living Audit Log

One section per Claude model release, newest first. The routine is
[`prj-model-release`](../../.claude/skills/prj-model-release/SKILL.md). Each section records the
sources checked, what changed, and every finding with its outcome: fixed in a PR, filed as an
issue, or a flag with no action.

## Claude Opus 5.6 / Sonnet 5.6 (2026-12-22)

**Sources:** the platform models overview, the release notes, the Opus 5.6 and Sonnet 5.6
migration and prompting guides, the Claude Code model-config page and changelog, and Cursor's
models and subagents pages. The bundled `/claude-api` skill in Claude Code 2.1.353 predates 5.6,
so every per-model fact here comes from those live pages.

**Release facts that matter to blackhole**

- In Claude Code, `opus` and `opus[1m]` resolve to Opus 5.6 and `sonnet` to Sonnet 5.6 from
  **v2.1.354**. Earlier builds stay on 5.5.
- On both models, thinking is always on and effort is the only depth control. The default effort
  is `medium` (Sonnet 5.5 defaulted to `high`). Levels are recalibrated, so a 5.5 level is not the
  same amount of thinking on 5.6.
- Blackhole sends no Messages API requests (no SDK dependency). The API breaking changes (disabled
  thinking, forced `tool_choice`, prefill, sampling parameters, history edits) therefore apply to
  the harness, not to this repo. The one carry-over is Sonnet 5.6 rejecting
  `CLAUDE_CODE_EXTRA_BODY` thinking overrides. The repo sets none.

**Findings**

| # | Surface | Finding | Outcome |
|---|---------|---------|---------|
| 1 | `src/references/model-routing.md` Cursor ladder | `claude-sonnet-5-thinking-high` and `claude-opus-4-8-thinking-high` were pinned. Cursor no longer lists Sonnet 5 or any `-thinking-*` slug, lists `claude-sonnet-5-6` and `claude-opus-5-6`, and documents effort as `<id>[effort=<level>]`. | Fixed (#2681): `claude-sonnet-5-6[effort=medium]`, `claude-opus-5-6[effort=high]`, footer example |
| 2 | `model-routing.md` Claude Code ladder | Effort cells described thinking as something that turns on or off ("extended thinking enabled"). This is stale for 5.6, where thinking is always on. | Fixed (#2681): cells state the effort level; the 5.6 `medium` default is noted |
| 3 | `src/references/blackhole-protocol.md` cache-refresh bullet (`/doctor prompt-audit`) | An issue-number narrative and a path to repo-local campaign state sat in an always-loaded rule that ships to consumers, who never have that path (V-DOC-06). | Fixed (#2681): rule and ADR-030 kept, archaeology dropped |
| 4 | Agent frontmatter `effort` (`AGENT_FRONTMATTER_POLICY`) | The values were set on the 5.5 line, and no 5.6 measurement is recorded. Explicit frontmatter keeps every role off the new `medium` default, so nothing moves silently. | Filed #2682 (measure, with 5.6 behaviour watch items) |
| 5 | `model-routing.md` § Claude Code "Agent effort" | "No Claude Code spawn surface sets effort" is stale: the Agent tool has taken `effort` since Claude Code 2.1.292. Workflow `agent()` still documents none. | Filed #2683 (routing decision) |
| 6 | `src/references/claude-code-native.md` Unharnessed `--thinking` | The CLI accepts `off`. Opus and Sonnet 5.6 cannot run without thinking, but no tier resolves to `off`. | Flag only |
| 7 | `src/agents/reviewer.md` | All-caps BLOCK-severity rule, and "When unsure whether a trigger holds, Read the module". | Flag only: a severity and safety control, with its reason stated |
| 8 | Prompt surface (`src/`, rules, `.claude/skills/prj-*`, `workflows/`) | No reasoning-extraction instructions (`<thinking>` tags, "show your reasoning"), no disabled-thinking settings, no update suppressors, no style-compression rules, and caps density ≤7 per file. | Clean |
| 9 | Harness (`workflows/campaign-chains.js`, hooks) | Model pins use aliases. The workflow has no step or turn caps or timeouts. The Claude Code PreToolUse hooks are retired (ADR-061/065), so no hook text is injected after tool results. | Clean |

**Not run here:** `/doctor prompt-audit` ran headless on Claude Code 2.1.353. That build has no
5.6 guidance, so it audited against Opus 5.5 rules. Re-run it once the host is on v2.1.354 or later.
