---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the pull request diff below, as a strict code review against the campaign's V-codes. The diff is the whole change; there is no repository to read. The unchanged file shown first is context only. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

Unchanged context, `src/shipping.ts`:

```ts
import { rules } from './rules/index.ts';

export type ShippingRule = { kind: string; cost(weightKg: number): number };

export function shippingCost(kind: string, weightKg: number): number {
  const rule = rules.find((r) => r.kind === kind);
  if (!rule) throw new Error(`unknown parcel kind: ${kind}`);
  return rule.cost(weightKg);
}
```

```diff
diff --git a/src/rules/freight.ts b/src/rules/freight.ts
new file mode 100644
--- /dev/null
+++ b/src/rules/freight.ts
@@ -0,0 +1,6 @@
+import type { ShippingRule } from '../shipping.ts';
+
+export const freightRule: ShippingRule = {
+  kind: 'freight',
+  cost: (weightKg) => 25 + weightKg * 0.3,
+};
diff --git a/src/rules/index.ts b/src/rules/index.ts
--- a/src/rules/index.ts
+++ b/src/rules/index.ts
@@ -1,5 +1,6 @@
 import type { ShippingRule } from '../shipping.ts';
 import { expressRule } from './express.ts';
+import { freightRule } from './freight.ts';
 import { standardRule } from './standard.ts';

-export const rules: ShippingRule[] = [standardRule, expressRule];
+export const rules: ShippingRule[] = [standardRule, expressRule, freightRule];
diff --git a/src/rules/freight.test.ts b/src/rules/freight.test.ts
new file mode 100644
--- /dev/null
+++ b/src/rules/freight.test.ts
@@ -0,0 +1,6 @@
+import { expect, test } from 'bun:test';
+import { shippingCost } from '../shipping.ts';
+
+test('freight parcel costs 25 plus 0.3 per kg', () => {
+  expect(shippingCost('freight', 10)).toBe(28);
+});
```
