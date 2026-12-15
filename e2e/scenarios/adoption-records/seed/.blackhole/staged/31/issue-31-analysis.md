---
issue: 31
confidence: high
computed_at_revision: 1
---

# Analysis for issue 31

The retry path reads its limit from the sync config, and no caller overrides it.
