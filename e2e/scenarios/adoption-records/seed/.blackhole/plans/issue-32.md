---
issue: 32
---

# Plan: back off on retry

## Task Breakdown

1. **T1 Back off** — wait the parsed delay before retrying. **AC**: the second request waits the header's delay.
2. **T2 Tidy the retry module** — move helpers next to their callers.

## Critical Files

- `.blackhole/config.json`
- `src/sync/backoff.ts`

## Execution Strategy & Stop Conditions

- Risk: the header is missing. Mitigation: monitor the retry logs.
