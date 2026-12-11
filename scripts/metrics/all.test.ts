import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runAllMetrics } from "./all.ts";
import { METRIC_ID } from "./silent-catch.ts";

describe("blackhole metrics:all", () => {
  test("aggregates all metrics deterministically", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bh-metrics-all-"));
    try {
      fs.writeFileSync(path.join(tmp, "sample.ts"), "try { a(); } catch {}\n");
      const out = runAllMetrics(tmp);
      expect(out.repo).toBe("CorentinLumineau/blackhole");
      expect(out.metrics[METRIC_ID].value).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
