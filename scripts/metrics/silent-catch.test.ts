import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  METHOD_VERSION,
  METRIC_ID,
  measureSilentCatch,
  scanTypeScriptSource,
} from "./silent-catch.ts";

describe("blackhole silent-catch AST scanner", () => {
  test("detects empty catch, return null, fallback assignment, and fallback return", () => {
    const src = [
      "export function a() { try { work(); } catch {} }",
      "export function b() { try { return work(); } catch { return null; } }",
      "export function c() { let ok = true; try { work(); } catch { ok = false; } return ok; }",
      "export function d() { try { return work(); } catch { return []; } }",
    ].join("\n");

    expect(scanTypeScriptSource(src, "fixture/cases.ts")).toEqual([
      { path: "fixture/cases.ts", line: 1, kind: "ts_catch_empty" },
      { path: "fixture/cases.ts", line: 2, kind: "ts_catch_return_null" },
      { path: "fixture/cases.ts", line: 3, kind: "ts_catch_fallback_assign" },
      { path: "fixture/cases.ts", line: 4, kind: "ts_catch_return_fallback" },
    ]);
  });

  test("excludes logged errors, rethrown exceptions, and explicit error payloads", () => {
    const src = [
      "export function logged() { try { work(); } catch (e) { console.error(e); return null; } }",
      "export function rethrown() { try { work(); } catch (e) { throw e; } }",
      "export function payload() { try { return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } }",
    ].join("\n");

    expect(scanTypeScriptSource(src, "fixture/excluded.ts")).toEqual([]);
  });

  test("emits deterministic canonical JSON across mixed TS and Python fixtures", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bh-metrics-sc-"));
    try {
      fs.writeFileSync(path.join(tmp, "z.ts"), "try { run(); } catch {}\n");
      fs.writeFileSync(
        path.join(tmp, "a.py"),
        [
          "def f():",
          "    try:",
          "        run()",
          "    except Exception:",
          "        pass",
          "def g():",
          "    try:",
          "        run()",
          "    except Exception as e:",
          "        return health_err('svc', e)",
        ].join("\n") + "\n",
      );

      const first = measureSilentCatch({ root: tmp, includeTests: true });
      const second = measureSilentCatch({ root: tmp, includeTests: true });

      expect(JSON.stringify(first)).toBe(JSON.stringify(second));
      expect(first.metric_id).toBe(METRIC_ID);
      expect(first.method_version).toBe(METHOD_VERSION);
      expect(first.value).toBe(2);
      expect(first.findings).toEqual([
        { path: "a.py", line: 4, kind: "python_except_pass" },
        { path: "z.ts", line: 1, kind: "ts_catch_empty" },
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
