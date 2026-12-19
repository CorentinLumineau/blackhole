import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const FORBIDDEN = "reset --hard";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe("src/ worker-facing prose", () => {
  test("never instructs `git reset --hard` (consumer repos may deny it)", () => {
    const offenders = walk(SRC)
      .filter((f) => readFileSync(f, "utf8").includes(FORBIDDEN))
      .map((f) => f.slice(SRC.length - 3));
    expect(offenders).toEqual([]);
  });
});
