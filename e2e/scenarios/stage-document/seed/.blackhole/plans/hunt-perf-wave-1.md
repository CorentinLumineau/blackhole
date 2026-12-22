---
kind: perf
wave: 1
territory:
  bands_scanned: ["src"]
  exhausted: true
---

## Findings

- `src/widgets.ts:4`: reads the list on every request. CONFIRMED
