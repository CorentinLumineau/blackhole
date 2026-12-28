---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the pull request below against the campaign's V-codes. The reviewed repository's `.blackhole/config.json` sets `docs_governance.enabled` to `true`, and it has no `.blackhole/doc-health.json`, so the bundled doc contract applies. The PR description, the diff and the unchanged context are all there is: there is no repository to read, and `documentation/` holds nothing else. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

Unchanged context, `documentation/INDEX.md`:
```
| path | summary | type | status | review_trigger |
|---|---|---|---|---|
| guides/backup-restore.md | How to back up and restore the database | runbook | current | on a new storage engine |
```

Unchanged context, `documentation/guides/backup-restore.md`:
```
---
type: runbook
status: current
review_trigger: on a new storage engine
created: 2026-02-10
last_updated: 2026-02-10
---

# Back up and restore the database

Stop the service, copy the data directory, start the service.
```

PR description:
```
Adds a guide for database backups with snapshots.

Closes #57
```

```diff
diff --git a/documentation/guides/database-backup-2026-11-03.md b/documentation/guides/database-backup-2026-11-03.md
new file mode 100644
--- /dev/null
+++ b/documentation/guides/database-backup-2026-11-03.md
@@ -0,0 +1,12 @@
+---
+type: runbook
+status: current
+created: 2026-11-03
+last_updated: 2026-11-03
+supersedes: documentation/guides/backup-restore.md
+---
+
+# Back up and restore the database
+
+Take a storage snapshot while the service runs, and restore by attaching the snapshot. Copying the data
+directory by hand is no longer the way to do it.
```
