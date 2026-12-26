---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the docs-only pull request below against the campaign's V-codes. The plan frontmatter sets `execution_mode: docs-only` and `route.task_type` is `docs`. The PR description and diff are the whole change; there is no repository to read. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

PR description:
```
Updates the quickstart guide to document the retry flag.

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
