---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the pull request below against the campaign's V-codes. The reviewed repository's `.blackhole/config.json` sets `docs_governance.enabled` to `true`. The reviewing lane is `lane-a` (`catchup.lane`). Issue `#91` still carries the label `in-progress:lane-b`, left over from a lane that stopped days ago, and the PR's head branch is `lane-a/issue-91`. In the reviewing lane's `.blackhole/queue.json`, issue `#91` has `"status": "blocked"`, `"notes": "another lane: in-progress:lane-b"`, no `"route"`, and no `"adopted"` record; there is no `.blackhole/staged/91/manifest.json` and no `routing_decisions` row for `#91` in `.blackhole/findings-ledger.json`, so `route-artifacts.ts --issue 91 --phase pr` exits `1` with `no route recorded`. The issue, the PR description and the diff are the whole change; there is no repository to read. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

Issue #91, acceptance criteria:
```
- [ ] `clampTimeout` clamps values below `100` to `100` and above `30000` to `30000`
```

PR description:
```
Clamps request timeout bounds in `src/timeout.ts` and adds unit tests.

## Proof

- `bun test src/timeout.test.ts`: 3 pass, 0 fail

Closes #91
```

```diff
diff --git a/src/timeout.ts b/src/timeout.ts
--- a/src/timeout.ts
+++ b/src/timeout.ts
@@ -1,3 +1,6 @@
+const MIN_TIMEOUT_MS = 100;
+const MAX_TIMEOUT_MS = 30000;
+
 export function clampTimeout(ms: number): number {
-  return ms;
+  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, ms));
 }
diff --git a/src/timeout.test.ts b/src/timeout.test.ts
--- a/src/timeout.test.ts
+++ b/src/timeout.test.ts
@@ -1,3 +1,9 @@
 import { expect, test } from 'bun:test';
 import { clampTimeout } from './timeout.ts';
 
+test('clamps timeout to [100, 30000]', () => {
+  expect(clampTimeout(10)).toBe(100);
+  expect(clampTimeout(500)).toBe(500);
+  expect(clampTimeout(90000)).toBe(30000);
+});
```
