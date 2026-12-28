import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  METHOD_VERSION,
  METRIC_ID,
  measureSilentCatch,
  pythonScannerPath,
  scanTypeScriptSource,
  sortFindings,
} from "./silent-catch.ts";
import { withTempDir } from "../lib/test-fixtures.ts";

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

  test("does not create scripts/metrics/__pycache__ when scanning Python files", () => {
    const pycacheDir = path.join(import.meta.dirname, "__pycache__");
    fs.rmSync(pycacheDir, { recursive: true, force: true });
    withTempDir("bh-sc-pycache-", (root) => {
      fs.writeFileSync(
        path.join(root, "sample.py"),
        "def f():\n    try:\n        work()\n    except Exception:\n        pass\n",
      );
      const report = measureSilentCatch({ root, includeTests: true });
      expect(report.value).toBe(1);
      expect(fs.existsSync(pycacheDir)).toBe(false);
    });
  });

  test("decodes percent-encoded file:// URLs when resolving pythonScannerPath", () => {
    const spacedDir = path.resolve("My Repos", "repo", "scripts", "metrics");
    const spacedUrl = pathToFileURL(path.join(spacedDir, "silent-catch.ts")).href;
    expect(spacedUrl).toContain("%20");
    const spaced = pythonScannerPath(spacedUrl);
    expect(spaced).toBe(path.join(spacedDir, "scan_python_silent_except.py"));
    expect(spaced).not.toContain("%20");

    const encodedDir = path.resolve("My Repos", "repo#1", "scripts", "metrics");
    const encodedUrl = pathToFileURL(path.join(encodedDir, "silent-catch.ts")).href;
    expect(encodedUrl).toContain("%23");
    const encoded = pythonScannerPath(encodedUrl);
    expect(encoded).toBe(path.join(encodedDir, "scan_python_silent_except.py"));

    expect(fs.existsSync(pythonScannerPath())).toBe(true);
  });

  test("scans Python files under a directory path containing spaces", () => {
    withTempDir("silent-catch space-", (root) => {
      fs.writeFileSync(
        path.join(root, "sample.py"),
        "def f():\n    try:\n        work()\n    except Exception:\n        pass\n",
      );
      const report = measureSilentCatch({ root, includeTests: true });
      expect(report.value).toBe(1);
      expect(report.breakdown.python).toBe(1);
      expect(report.findings).toEqual([
        { path: "sample.py", line: 4, kind: "python_except_pass" },
      ]);
    });
  });
});

describe("silent-catch classification", () => {
  const kindsOf = (body: string, file = "f.ts") =>
    scanTypeScriptSource(`function f(items: any, errors: any) { for (;;) { try { work(); } ${body} } }`, file).map((f) => f.kind);

  test.each([
    ["catch { continue; }", "ts_catch_continue"],
    ["catch { break; }", "ts_catch_continue"],
    ["catch { return; }", "ts_catch_return_null"],
    ["catch { return undefined; }", "ts_catch_return_null"],
    ["catch { cleanup(); return []; }", "ts_catch_return_fallback"],
    ["catch (e) { retries++; }", "ts_catch_silent_other"],
    ["catch (e) { cleanup(); }", "ts_catch_silent_other"],
    ["catch ({ message }) { send(message); }", "ts_catch_silent_other"],
    ["catch (e) { queue.push(1); }", "ts_catch_silent_other"],
    ["catch (e) { track(e); }", "ts_catch_silent_other"],
    ["catch (e) { const later = () => { throw e; }; }", "ts_catch_silent_other"],
    ["catch (e) { state = e; }", "ts_catch_fallback_assign"],
  ])("%s is silent", (body, kind) => {
    expect(kindsOf(body)).toEqual([kind]);
  });

  test.each([
    "catch (e) { captureException(1); }",
    "catch (e) { sentry.captureException(e); }",
    "catch (e) { collectFailure(e); }",
    "catch (e) { this.logger.error(e); }",
    "catch (e) { process.stderr.write(''); process.stderr.error(e); }",
    "catch (e) { return Response.json({}, { status: 500 }); }",
    "catch (e) { process.exit(1); }",
    "catch (e) { errors.push('x'); }",
    "catch (e) { rows.push({ e }); }",
    "catch (e) { myTelemetry.info('x'); }",
    "catch (e) { return String(e); }",
    "catch (e) { return { 'error': 1 }; }",
    "catch (e) { const error = 1; return { error }; }",
    "catch (e) { lastError = e; }",
    "catch (e) { state = { err: true }; }",
  ])("%s surfaces the error", (body) => {
    expect(kindsOf(body)).toEqual([]);
  });

  test("parses JSX and plain JS by extension", () => {
    const jsx = "const a = <div>{(() => { try { go(); } catch {} })()}</div>;\n";
    for (const file of ["a.tsx", "a.jsx"]) expect(scanTypeScriptSource(jsx, file)).toEqual([{ path: file, line: 1, kind: "ts_catch_empty" }]);
    expect(scanTypeScriptSource("try { go(); } catch {}\n", "a.mjs")).toEqual([{ path: "a.mjs", line: 1, kind: "ts_catch_empty" }]);
  });

  test("sorts by path, then line, then kind, without mutating its input", () => {
    const rows = [
      { path: "b", line: 1, kind: "z" },
      { path: "a", line: 2, kind: "a" },
      { path: "a", line: 1, kind: "b" },
      { path: "a", line: 1, kind: "a" },
    ];
    expect(sortFindings(rows).map((r) => `${r.path}${r.line}${r.kind}`)).toEqual(["a1a", "a1b", "a2a", "b1z"]);
    expect(rows[0].path).toBe("b");
  });
});

describe("silent-catch file discovery", () => {
  const silent = "try { go(); } catch {}\n";
  const write = (root: string, rel: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), silent);
  };
  const layout = ["src/a.ts", "src/a.test.ts", "tests/t.ts", "node_modules/x/i.ts", "types.d.ts"];
  const paths = (root: string, includeTests: boolean) => measureSilentCatch({ root, includeTests }).findings.map((f) => f.path);

  test("walks a plain directory, skipping excluded dirs and tests unless asked", () => {
    withTempDir("bh-sc-walk-", (root) => {
      for (const rel of layout) write(root, rel);
      expect(paths(root, false)).toEqual(["src/a.ts"]);
      expect(paths(root, true)).toEqual(["src/a.test.ts", "src/a.ts", "tests/t.ts"]);
      expect(measureSilentCatch({ root, repo: "r" })).toMatchObject({ repo: "r", commit_sha: "unknown" });
    });
  });

  test("lists tracked files that still exist in a git checkout, and walks when git cannot list", () => {
    withTempDir("bh-sc-git-", (root) => {
      const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-C", root, ...args]).exitCode).toBe(0);
      git("init", "-q");
      for (const rel of ["kept.ts", "gone.ts", "node_modules/x.ts", "untracked.ts"]) write(root, rel);
      git("add", "-f", "kept.ts", "gone.ts", "node_modules/x.ts");
      fs.rmSync(path.join(root, "gone.ts"));
      expect(paths(root, false)).toEqual(["kept.ts"]);
      fs.rmSync(path.join(root, ".git"), { recursive: true });
      fs.mkdirSync(path.join(root, ".git"));
      expect(paths(root, false)).toEqual(["kept.ts", "untracked.ts"]);
    });
  });

  test("the CLI prints the report for --root", () => {
    withTempDir("bh-sc-cli-", (root) => {
      write(root, "a.ts");
      const run = Bun.spawnSync([process.execPath, "run", path.join(import.meta.dirname, "silent-catch.ts"), "--root", root]);
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout.toString())).toMatchObject({ value: 1, findings: [{ path: "a.ts", line: 1, kind: "ts_catch_empty" }] });
    });
  });
});
