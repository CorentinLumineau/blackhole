---
type: adr
status: accepted
created: 2026-01-01
last_updated: 2026-01-01
---

# ADR-001: Retry policy for the sync client

The sync client retries with exponential backoff and honours the server's retry header.
