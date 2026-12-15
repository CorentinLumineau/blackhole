---
description: V-code enforcement table for Blackhole agents — workers look codes up by grep, not by reading the table whole
globs:
alwaysApply: false
---

# Blackhole V-Codes

Workers look a code up with `grep -nF 'V-<FAMILY>-' <this file>` (the family prefix
matches grouped rows such as `V-SOLID-01/03` and `V-KISS-01 / V-YAGNI-01`) and read the
whole table only when the task needs the full code set. The Severity column of the row is
the only source of a finding's severity. Do not paste the table or longer definitions
into a prompt (token cost, drift). Persist every finding to `findings-ledger.json`.

| Code | Rule | Severity | Primary enforcement site |
|------|------|----------|--------------------------|
| V-SOLID-02 | Open/Closed — existing code modified (switch/if-else on type tag edited per variant) instead of extended | BLOCK | reviewer.md § Code Quality & Conventions (V-SOLID-02 — SOLID & DRY Compliance) |
| V-DRY-01 | No >10-line duplication | BLOCK | reviewer.md § Code Quality & Conventions |
| V-KISS-03 | No empty scaffolding | WARN | reviewer.md § Code Quality & Conventions (Anti-Slop Audit) |
