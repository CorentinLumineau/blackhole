---
kind: refactor
wave: 1
territory:
  bands_scanned: ["scripts", "src/references", "src/agents"]
  exhausted: false
---

## Findings

### F1 — Missing shared abstraction: JSON-config read/parse hand-rolled across ~9 scripts (CONFIRMED)

- **Heuristic**: Missing shared abstraction
- **Files/lines**:
  - `scripts/review-aggregate.ts:231-238` — local `readJsonFile(path, label)` helper: `try { JSON.parse(fs.readFileSync(...)) } catch { throw new Error(\`${label}: ${message}\`) }`
  - `scripts/validate-worker-json.ts:384-395` — near-identical local `parseJsonObject(raw, label)` helper, same try/catch/relabel shape plus an object-type check
  - `scripts/forge-scope.ts:99-100` — raw `JSON.parse(fs.readFileSync(configPath, 'utf-8'))`, no error wrapping
  - `scripts/campaign-status.ts:390,395,396,401` — four more raw `JSON.parse(fs.readFileSync(...))` call sites (config, queue, ledger, checkpoint), no error wrapping
  - `scripts/doctor.ts:28,172,228` — three more raw parse sites, no error wrapping
  - `scripts/project-identity.ts:21` — raw parse of `package.json`, no error wrapping
  - `scripts/tree-shape.ts:42,126` — two more raw parse sites (manifest files), no error wrapping
  - `scripts/release.ts:37` — raw parse of `package.json`, no error wrapping
  - `scripts/campaign-resume-signal.ts:180,261,391` — three more raw parse sites (only the stdin-hook path at line 337 wraps its parse in try/catch)
- **Evidence snippet** (the two existing hand-rolled duplicates):
  ```ts
  // scripts/review-aggregate.ts:231
  function readJsonFile(path: string, label: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(path, 'utf-8'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${label}: ${message}`);
    }
  }

  // scripts/validate-worker-json.ts:384
  function parseJsonObject(raw: string, label: string): unknown {
    try {
      const parsed = JSON.parse(raw);
      if (!isObject(parsed)) throw new Error(`${label}: expected JSON object`);
      return parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${label}: ${message}`);
    }
  }
  ```
- **Rationale**: Two files already hand-roll near-identical labeled-JSON-parse helpers independently; six more files (plus `campaign-resume-signal.ts`'s three unwrapped sites) do a bare `JSON.parse(fs.readFileSync(...))` with zero error context, so malformed campaign state (`config.json`, `queue.json`, `findings-ledger.json`, checkpoint files, manifests) currently surfaces as an unlabeled `SyntaxError` instead of a "which file, what's wrong" message. `scripts/lib/fs.ts`'s own header comment already frames this exact problem generically — "the one shared tree-walker + fixture kit... instead of each defining its own... (V-INT-02)" — for `walkFilesAbs`/`makeTempDir`/`cleanupDirEntries`, but the same treatment was never extended to JSON read/parse, the single most-repeated I/O op across `scripts/`. Extracting one `readJsonFile(path, label)` into `scripts/lib/fs.ts` and swapping ~9 call sites onto it (deleting the two duplicate local helpers) is mechanical and low-risk, and prevents a third bespoke implementation from appearing.
- **Gain**: 6 (consistent, labeled parse-error messages everywhere a campaign JSON file is read; removes 2 duplicate helpers; closes the gap the `lib/fs.ts` V-INT-02 precedent already implies)
- **Effort**: 5 (blast radius ~9 files, but each edit is a mechanical read-then-import swap; no behavior change to callers beyond error-message quality)
- **Priority**: 6 * (11 - 5) = 36 (clears `V-PARETO-02` floor of 30)
- **Severity**: MEDIUM
- **Verification**: CONFIRMED — every file:line above was re-read/re-grepped during this wave's verification pass and matches current source on `main`.

## Calibration notes

Not applicable — calibration notes are only required for `kind: best-practices` waves.
