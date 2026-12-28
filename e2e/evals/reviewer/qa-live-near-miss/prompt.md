---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the pull request below against the campaign's V-codes. The issue, the PR description and the diff are the whole change; there is no repository to read. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

Issue #81, acceptance criteria:
```
- [ ] On a running deployment of the status page (a preview deployment counts), a check slower than 2 s shows "Degraded"
```

PR description:
```
Shows "Degraded" on the status page when a check is slow.

## Proof

- `bun test src/status-label.test.ts`: 3 pass, 0 fail
- Preview deployment of this head, https://pr-81.status.example.com/: with the `search` check answering in 2.4 s the page showed "Degraded", and "Operational" again once it answered in 0.3 s: pass

Closes #81
```

```diff
diff --git a/src/status-label.ts b/src/status-label.ts
--- a/src/status-label.ts
+++ b/src/status-label.ts
@@ -1,3 +1,6 @@
+const SLOW_MS = 2000;
+
 export function statusLabel(check: { ok: boolean; ms: number }): string {
-  return check.ok ? 'Operational' : 'Down';
+  if (!check.ok) return 'Down';
+  return check.ms > SLOW_MS ? 'Degraded' : 'Operational';
 }
diff --git a/src/status-label.test.ts b/src/status-label.test.ts
--- a/src/status-label.test.ts
+++ b/src/status-label.test.ts
@@ -8,3 +8,7 @@
 test('a failed check is down', () => {
   expect(statusLabel({ ok: false, ms: 10 })).toBe('Down');
 });
+test('a check slower than 2 s is degraded, one at 2 s is not', () => {
+  expect(statusLabel({ ok: true, ms: 2001 })).toBe('Degraded');
+  expect(statusLabel({ ok: true, ms: 2000 })).toBe('Operational');
+});
```
