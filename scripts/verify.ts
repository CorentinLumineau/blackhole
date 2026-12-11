import * as path from 'path';
import { type CheckResult } from './checks/check-utils.ts';

// ADR-007 T5/R2': verify.ts is a thin runner — glob-discovers scripts/checks/*.check.ts (sorted,
// deterministic order), dynamically imports each module, calls its exported runChecks(), and
// concatenates the CheckResult[]s. No central registry file (the critics' binding rejection of a
// check-registry hub): adding a new domain means adding a new scripts/checks/{domain}.check.ts
// file with a runChecks() export — this runner never changes.

const defaultChecksDir = path.join(path.resolve(import.meta.dirname, '..'), 'scripts', 'checks');

export function discoverCheckModules(checksDir: string): string[] {
  return [...new Bun.Glob('*.check.ts').scanSync({ cwd: checksDir })].sort();
}

export async function runVerifyChecks(options?: { checksDir?: string }): Promise<CheckResult[]> {
  const dir = options?.checksDir ?? defaultChecksDir;
  const results: CheckResult[] = [];
  const seen = new Map<string, string>();
  for (const file of discoverCheckModules(dir)) {
    const mod = await import(path.join(dir, file));
    if (typeof mod.runChecks !== 'function') {
      throw new Error(`scripts/checks/${file}: missing runChecks() export`);
    }
    for (const result of mod.runChecks() as CheckResult[]) {
      const firstFile = seen.get(result.id);
      if (firstFile !== undefined) {
        throw new Error(
          `duplicate check id ${result.id} (first seen in ${firstFile}, repeated in ${file})`,
        );
      }
      seen.set(result.id, file);
      results.push(result);
    }
  }
  return results;
}

export function exitCodeFromVerifyResults(results: CheckResult[]): number {
  return results.some((r) => !r.ok) ? 1 : 0;
}

const isAdvisoryWarning = (r: CheckResult): boolean => r.ok && Boolean(r.detail?.trim());

export function formatVerifyResultLine(r: CheckResult): string {
  const icon = !r.ok ? '✗' : isAdvisoryWarning(r) ? '⚠' : '✓';
  return `  ${icon} ${r.id}${r.detail ? ` — ${r.detail}` : ''}`;
}

export function formatVerifySummary(results: CheckResult[]): string {
  const failed = results.filter((r) => !r.ok).length;
  const warnings = results.filter(isAdvisoryWarning).length;
  const warnSuffix = warnings > 0 ? ` (${warnings} ${warnings === 1 ? 'warning' : 'warnings'})` : '';
  return `\n${results.length - failed}/${results.length} checks passed${warnSuffix}`;
}

export async function runVerifyMain(options?: { checksDir?: string }): Promise<number> {
  console.log('blackhole verify\n');

  const results = await runVerifyChecks(options);

  for (const r of results) {
    console.log(formatVerifyResultLine(r));
  }

  console.log(formatVerifySummary(results));

  return exitCodeFromVerifyResults(results);
}

export async function main(options?: { checksDir?: string }): Promise<void> {
  process.exit(await runVerifyMain(options));
}

if (import.meta.main) {
  await main();
}
