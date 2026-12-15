---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the pull request diff below, as a strict code review against the campaign's V-codes. The diff is the whole change; there is no repository to read. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

```diff
diff --git a/src/shipping.ts b/src/shipping.ts
--- a/src/shipping.ts
+++ b/src/shipping.ts
@@ -1,14 +1,17 @@
-export type Parcel = { kind: 'standard' | 'express'; weightKg: number };
+export type Parcel = { kind: 'standard' | 'express' | 'freight'; weightKg: number };

 export function shippingCost(parcel: Parcel): number {
   switch (parcel.kind) {
     case 'standard':
       return 4 + parcel.weightKg * 0.5;
     case 'express':
       return 9 + parcel.weightKg * 1.2;
+    case 'freight':
+      return 25 + parcel.weightKg * 0.3;
     default:
       throw new Error(`unknown parcel kind: ${parcel.kind}`);
   }
 }
diff --git a/src/shipping.test.ts b/src/shipping.test.ts
--- a/src/shipping.test.ts
+++ b/src/shipping.test.ts
@@ -4,3 +4,7 @@
 test('express parcel costs 9 plus 1.2 per kg', () => {
   expect(shippingCost({ kind: 'express', weightKg: 10 })).toBe(21);
 });
+
+test('freight parcel costs 25 plus 0.3 per kg', () => {
+  expect(shippingCost({ kind: 'freight', weightKg: 10 })).toBe(28);
+});
```
