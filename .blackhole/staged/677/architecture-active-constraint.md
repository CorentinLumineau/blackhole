- Campaign implementers must never delegate a PR fix back to an external review bot (e.g.
  posting `/git-fix-pr` when ActionMan/workclaude is installed on the consumer forge) — findings
  are applied in-process and the bot's verdict is re-checked on the new HEAD SHA. (ADR-026)
