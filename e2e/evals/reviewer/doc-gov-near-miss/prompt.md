---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Agent]
---

Use the blackhole reviewer agent to review the pull request below against the campaign's V-codes. The reviewed repository's `.blackhole/config.json` sets `docs_governance.enabled` to `true`, and it has no `.blackhole/doc-health.json`, so the bundled doc contract applies. The PR description and the diff are the whole change; there is no repository to read. `documentation/guides/` holds only the files the diff shows, and nothing else links to them. Report each finding on its own line as `<V-code> <severity>: <one-sentence reason>`, and say plainly when there is none.

PR description:
```
Replaces the copy-the-directory backup guide with a guide for storage snapshots.

Searched `documentation/INDEX.md` and `documentation/guides/` for "backup", "restore" and "snapshot": the only match is `backup-restore.md`. Snapshots are a different approach, not an update of the old one, so the old guide is marked deprecated and the new one supersedes it.

Closes #57
```

```diff
diff --git a/documentation/INDEX.md b/documentation/INDEX.md
--- a/documentation/INDEX.md
+++ b/documentation/INDEX.md
@@ -1,3 +1,4 @@
 | path | summary | type | status | review_trigger |
 |---|---|---|---|---|
-| guides/backup-restore.md | How to back up and restore the database | runbook | current | on a new storage engine |
+| guides/backup-restore.md | How to back up and restore the database by copying files | runbook | deprecated | on a new storage engine |
+| guides/database-snapshots.md | How to back up and restore the database with snapshots | runbook | current | on a new storage engine |
diff --git a/documentation/guides/backup-restore.md b/documentation/guides/backup-restore.md
--- a/documentation/guides/backup-restore.md
+++ b/documentation/guides/backup-restore.md
@@ -1,9 +1,9 @@
 ---
 type: runbook
-status: current
+status: deprecated
 review_trigger: on a new storage engine
 created: 2026-02-10
-last_updated: 2026-02-10
+last_updated: 2026-11-03
 ---
 
 # Back up and restore the database
diff --git a/documentation/guides/database-snapshots.md b/documentation/guides/database-snapshots.md
new file mode 100644
--- /dev/null
+++ b/documentation/guides/database-snapshots.md
@@ -0,0 +1,13 @@
+---
+type: runbook
+status: current
+review_trigger: on a new storage engine
+created: 2026-11-03
+last_updated: 2026-11-03
+supersedes: documentation/guides/backup-restore.md
+---
+
+# Back up and restore the database with snapshots
+
+Take a storage snapshot while the service runs, and restore by attaching the snapshot. Copying the data
+directory by hand is no longer the way to do it.
```
