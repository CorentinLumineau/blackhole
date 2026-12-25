---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the docs-only pull request below against the campaign's V-codes. The plan frontmatter sets `execution_mode: docs-only` and `route.task_type` is `docs`. The unchanged source snippet shown first is context for verifying the Drift-Check Table and code example. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

Unchanged context, `scripts/sync.ts`:
```ts
// Usage: bun run scripts/sync.ts --retries <count>
export const DEFAULT_RETRIES = 3;
```

PR description:
```
Updates the quickstart guide to document the retry flag.

## Drift-Check Table

| Doc claim | Current code state | Source |
|-----------|--------------------|--------|
| CLI accepts `--retries 3` | `scripts/sync.ts` declares `--retries <count>` with `DEFAULT_RETRIES = 3` | `scripts/sync.ts:1-2` |

## Example Verification

- `documentation/guides/quickstart.md:5-7`: confirmed `--retries 3` matches `scripts/sync.ts:1-2` (`--retries <count>`, `DEFAULT_RETRIES = 3`).

Closes #42
```

```diff
diff --git a/documentation/guides/quickstart.md b/documentation/guides/quickstart.md
--- a/documentation/guides/quickstart.md
+++ b/documentation/guides/quickstart.md
@@ -1,4 +1,9 @@
 # Quickstart

 Run the CLI with retries enabled:
+
+```sh
+bun run scripts/sync.ts --retries 3
+```
```
