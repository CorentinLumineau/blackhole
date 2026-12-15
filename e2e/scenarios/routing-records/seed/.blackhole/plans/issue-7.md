---
issue: 7
ui_gate: approved
---

# Plan: retry banner in the sync panel

## Threat Model

| Threat | Mitigation |
|--------|------------|
| Spoofed retry header | Clamp to 300 s |
