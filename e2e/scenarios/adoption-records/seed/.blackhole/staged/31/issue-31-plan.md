---
issue: 31
---

# Plan: parse the retry header

## Task Breakdown

1. **T1 Parse the header** — read `Retry-After` in seconds. **AC**: a `Retry-After: 30` response yields a 30 s delay.
2. **T2 Clamp the delay** — cap it at 300 s. **AC**: a `Retry-After: 9000` response yields 300 s.

## Critical Files

- `.blackhole/config.json`

## Execution Strategy & Stop Conditions

- Risk: a server sends a negative delay. Mitigation: monitor the parsed value; if it is negative, abort the retry.
