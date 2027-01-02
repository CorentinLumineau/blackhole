import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import { makeTempDir } from './lib/fs.ts';
import { findBareForgeCliSpawns, findMissingAllowlists, runChecks } from './checks/forge-adapter-routing.check.ts';

// Issue #943 — V-FORGE-01 had no test under any convention until this file. Six cases
// discriminate together: a bug that always returns `[]` fails (a)-(c); a bug that always flags
// everything fails (d)-(f). `makeTempDir` (scripts/lib/fs.ts) is the shared fixture kit
// verify.build-input-dirs.test.ts already uses for exactly this "pass real files on disk to a
// file-list-taking pure function" shape (V-INT-02).

describe('findBareForgeCliSpawns', () => {
  test('(a) a bare spawnSync("gh", ...) call is flagged, result containing "(gh)"', () => {
    const dir = makeTempDir('blackhole-forge-a');
    try {
      const file = path.join(dir, 'bare-gh.ts');
      fs.writeFileSync(file, `spawnSync('gh', ['pr', 'list']);`);
      const violations = findBareForgeCliSpawns([file]);
      expect(violations.length).toBe(1);
      expect(violations[0]).toContain('(gh)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(b) a bare spawnSync("gt", ...) call is flagged, result containing "(gt)"', () => {
    const dir = makeTempDir('blackhole-forge-b');
    try {
      const file = path.join(dir, 'bare-gt.ts');
      fs.writeFileSync(file, `spawnSync('gt', ['api', 'user']);`);
      const violations = findBareForgeCliSpawns([file]);
      expect(violations.length).toBe(1);
      expect(violations[0]).toContain('(gt)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(b2) a bare spawnSync("tea", ...) call is flagged even inside a file named tea-cli.ts: tea has no allowlist', () => {
    const dir = makeTempDir('blackhole-forge-b2');
    try {
      const file = path.join(dir, 'tea-cli.ts');
      fs.writeFileSync(file, `spawnSync('tea', ['pr', 'list']);`);
      const violations = findBareForgeCliSpawns([file]);
      expect(violations.length).toBe(1);
      expect(violations[0]).toContain('(tea)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(c) a bare spawnSync("glab", ...) call is flagged, result containing "(glab)"', () => {
    const dir = makeTempDir('blackhole-forge-c');
    try {
      const file = path.join(dir, 'bare-glab.ts');
      fs.writeFileSync(file, `spawnSync('glab', ['mr', 'list']);`);
      const violations = findBareForgeCliSpawns([file]);
      expect(violations.length).toBe(1);
      expect(violations[0]).toContain('(glab)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(d) a file with no forge-CLI spawn at all returns []', () => {
    const dir = makeTempDir('blackhole-forge-d');
    try {
      const file = path.join(dir, 'no-spawn.ts');
      fs.writeFileSync(file, `console.log('nothing to see here');`);
      expect(findBareForgeCliSpawns([file])).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(e) a file calling a different CLI (spawnSync("git", ...)) is not flagged — regex is CLI-name-specific', () => {
    const dir = makeTempDir('blackhole-forge-e');
    try {
      const file = path.join(dir, 'git-spawn.ts');
      fs.writeFileSync(file, `spawnSync('git', ['status']);`);
      expect(findBareForgeCliSpawns([file])).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(f) the real allowlisted scripts/lib/forge-adapter/cli.ts is not flagged despite containing literal spawnSync("gh", ...) and spawnForgeAsync("gh", ...) calls', () => {
    const allowlisted = path.join(root, 'scripts/lib/forge-adapter/cli.ts');
    const content = fs.readFileSync(allowlisted, 'utf-8');
    expect(content).toContain(`spawnSync('gh'`);
    expect(content).toContain(`spawnForgeAsync('gh'`);
    expect(findBareForgeCliSpawns([allowlisted])).toEqual([]);
  });

  test('(f2) bare async spawn/spawnForgeAsync("gh" | "gt" | "glab" | "tea", ...) calls outside allowlisted files are flagged', () => {
    const dir = makeTempDir('blackhole-forge-async');
    try {
      for (const cli of ['gh', 'gt', 'glab', 'tea']) {
        const file = path.join(dir, `bare-async-${cli}.ts`);
        fs.writeFileSync(file, `spawn('${cli}', ['api', 'user']);`);
        const violations = findBareForgeCliSpawns([file]);
        expect(violations.length).toBe(1);
        expect(violations[0]).toContain(`(${cli})`);

        const forgeFile = path.join(dir, `bare-forge-async-${cli}.ts`);
        fs.writeFileSync(forgeFile, `spawnForgeAsync('${cli}', ['api', 'user'], gate);`);
        const forgeViolations = findBareForgeCliSpawns([forgeFile]);
        expect(forgeViolations.length).toBe(1);
        expect(forgeViolations[0]).toContain(`(${cli})`);
      }
      const gitFile = path.join(dir, 'async-git.ts');
      fs.writeFileSync(gitFile, `spawn('git', ['status']);\nspawnForgeAsync('git', ['status'], gate);`);
      expect(findBareForgeCliSpawns([gitFile])).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(j) execSync / exec bypass shapes are flagged for gh, gt, glab, and banned tea', () => {
    const dir = makeTempDir('blackhole-forge-exec');
    try {
      for (const cli of ['gh', 'gt', 'glab', 'tea']) {
        const syncFile = path.join(dir, `exec-sync-${cli}.ts`);
        fs.writeFileSync(syncFile, `execSync('${cli} api user');`);
        expect(findBareForgeCliSpawns([syncFile])).toEqual([`${path.relative(root, syncFile)} (${cli})`]);

        const tplFile = path.join(dir, `exec-tpl-${cli}.ts`);
        fs.writeFileSync(tplFile, 'execSync(`' + cli + ' api "repos/${repo}/runs"`);');
        expect(findBareForgeCliSpawns([tplFile])).toEqual([`${path.relative(root, tplFile)} (${cli})`]);

        const asyncFile = path.join(dir, `exec-async-${cli}.ts`);
        fs.writeFileSync(asyncFile, `exec('${cli} pr list', cb);`);
        expect(findBareForgeCliSpawns([asyncFile])).toEqual([`${path.relative(root, asyncFile)} (${cli})`]);

        const nsFile = path.join(dir, `cp-exec-${cli}.ts`);
        fs.writeFileSync(nsFile, `child_process.exec('${cli} pr list', cb);`);
        expect(findBareForgeCliSpawns([nsFile])).toEqual([`${path.relative(root, nsFile)} (${cli})`]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(k) execFileSync / execFile bypass shapes are flagged for gh, gt, glab, and banned tea', () => {
    const dir = makeTempDir('blackhole-forge-execfile');
    try {
      for (const cli of ['gh', 'gt', 'glab', 'tea']) {
        const syncFile = path.join(dir, `execfile-sync-${cli}.ts`);
        fs.writeFileSync(syncFile, `execFileSync('${cli}', ['api', 'user']);`);
        expect(findBareForgeCliSpawns([syncFile])).toEqual([`${path.relative(root, syncFile)} (${cli})`]);

        const asyncFile = path.join(dir, `execfile-async-${cli}.ts`);
        fs.writeFileSync(asyncFile, `execFile("${cli}", ['pr', 'list'], cb);`);
        expect(findBareForgeCliSpawns([asyncFile])).toEqual([`${path.relative(root, asyncFile)} (${cli})`]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(l) Bun.spawnSync(["gh", ...]) and Bun.spawn(["gh", ...]) bypass shapes are flagged', () => {
    const dir = makeTempDir('blackhole-forge-bun-arr');
    try {
      for (const cli of ['gh', 'gt', 'glab', 'tea']) {
        const syncFile = path.join(dir, `bun-sync-arr-${cli}.ts`);
        fs.writeFileSync(syncFile, `Bun.spawnSync(['${cli}', 'api', 'rate_limit']);`);
        expect(findBareForgeCliSpawns([syncFile])).toEqual([`${path.relative(root, syncFile)} (${cli})`]);

        const asyncFile = path.join(dir, `bun-async-arr-${cli}.ts`);
        fs.writeFileSync(asyncFile, `Bun.spawn(['${cli}', 'pr', 'list']);`);
        expect(findBareForgeCliSpawns([asyncFile])).toEqual([`${path.relative(root, asyncFile)} (${cli})`]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(m) Bun.spawnSync({ cmd: ["gh", ...] }) and Bun.spawn({ cmd: [...] }) bypass shapes are flagged', () => {
    const dir = makeTempDir('blackhole-forge-bun-obj');
    try {
      for (const cli of ['gh', 'gt', 'glab', 'tea']) {
        const syncFile = path.join(dir, `bun-sync-obj-${cli}.ts`);
        fs.writeFileSync(
          syncFile,
          `Bun.spawnSync({\n  cwd: repoDir,\n  cmd: ['${cli}', 'pr', 'create', '--draft'],\n  stdout: 'pipe',\n});`,
        );
        expect(findBareForgeCliSpawns([syncFile])).toEqual([`${path.relative(root, syncFile)} (${cli})`]);

        const asyncFile = path.join(dir, `bun-async-obj-${cli}.ts`);
        fs.writeFileSync(asyncFile, `Bun.spawn({ cmd: ["${cli}", 'issue', 'list'] });`);
        expect(findBareForgeCliSpawns([asyncFile])).toEqual([`${path.relative(root, asyncFile)} (${cli})`]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(n) local dynamic-spawn wrapper helpers invoked with a forge CLI are flagged (including default-param aliases)', () => {
    const dir = makeTempDir('blackhole-forge-wrapper');
    try {
      const ghBudgetShape = path.join(dir, 'wrapper-spawn.ts');
      fs.writeFileSync(
        ghBudgetShape,
        `const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf-8' });\nrun('gh', ['api', 'rate_limit']);`,
      );
      expect(findBareForgeCliSpawns([ghBudgetShape])).toEqual([`${path.relative(root, ghBudgetShape)} (gh)`]);

      const auditRouteShape = path.join(dir, 'wrapper-bun.ts');
      fs.writeFileSync(
        auditRouteShape,
        `const defaultSh: Sh = (cmd, cwd) => {\n  const r = Bun.spawnSync({ cmd, cwd, stdout: 'pipe' });\n  return r.stdout.toString();\n};\nexport const ops = (sh: Sh = defaultSh) => sh(['gh', 'issue', 'list']);`,
      );
      expect(findBareForgeCliSpawns([auditRouteShape])).toEqual([`${path.relative(root, auditRouteShape)} (gh)`]);

      const tplInterp = path.join(dir, 'tpl-interp.ts');
      fs.writeFileSync(tplInterp, 'const out = `result: ${execSync("gh api user")}`;');
      expect(findBareForgeCliSpawns([tplInterp])).toEqual([`${path.relative(root, tplInterp)} (gh)`]);

      const regexInTplHead = path.join(dir, 'regex-in-tpl-head.ts');
      fs.writeFileSync(regexInTplHead, 'const s = `prefix ${/\'/.test(x)}`;\nexecSync(\'gh api user\');');
      expect(findBareForgeCliSpawns([regexInTplHead])).toEqual([`${path.relative(root, regexInTplHead)} (gh)`]);

      const regexInTplMid = path.join(dir, 'regex-in-tpl-mid.ts');
      fs.writeFileSync(regexInTplMid, 'const s = `${a} mid ${/\'/.test(x)}`;\nexecSync(\'gh api user\');');
      expect(findBareForgeCliSpawns([regexInTplMid])).toEqual([`${path.relative(root, regexInTplMid)} (gh)`]);

      const escapedWhitespace = path.join(dir, 'escaped-ws.ts');
      fs.writeFileSync(escapedWhitespace, `execSync('gh\\tapi');`);
      expect(findBareForgeCliSpawns([escapedWhitespace])).toEqual([`${path.relative(root, escapedWhitespace)} (gh)`]);

      const objectReturnWrapper = path.join(dir, 'wrapper-obj-return.ts');
      fs.writeFileSync(
        objectReturnWrapper,
        [
          `function run(bin: string, args: string[]): { ok: boolean; stdout: string } | null {`,
          `  const r = spawnSync(bin, args, { encoding: 'utf-8' });`,
          `  return { ok: r.status === 0, stdout: r.stdout ?? '' };`,
          `}`,
          `run('gh', ['pr', 'list']);`,
        ].join('\n'),
      );
      expect(findBareForgeCliSpawns([objectReturnWrapper])).toEqual([`${path.relative(root, objectReturnWrapper)} (gh)`]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('(o) comments, prose/error strings, regex.exec(), comparisons in expression arrows, and git/bash spawns do not false-positive', () => {
    const dir = makeTempDir('blackhole-forge-clean');
    try {
      const file = path.join(dir, 'legit.ts');
      fs.writeFileSync(
        file,
        [
          `// Never run execSync('gh api user') or Bun.spawnSync(['gh', 'pr', 'list']) directly.`,
          `/* Also never call execFileSync('gh', ['api']) or Bun.spawnSync({ cmd: ['gh', 'api'] }). */`,
          `const errMsg = "Do not call execSync('gh pr create') or spawnSync('gh', ['api']) outside forge-adapter.";`,
          'const doc = `Hint: avoid Bun.spawnSync({ cmd: ["gh", "api"] }) and execFileSync("glab", ["mr"])`;',
          `const m1 = /^gh\\s+(\\w+)$/.exec('gh api');`,
          `const re = /gh/; const m2 = re.exec('gh api');`,
          `const isNonEmpty = (s: string) => s.length > 0;`,
          `const isShort = (s: string) => s.length < 10;`,
          `isNonEmpty('gh');`,
          `isShort('gh');`,
          `execSync('git status');`,
          `execSync('git commit -m "gh pr create"');`,
          `execSync('bash scripts/gh-budget.sh');`,
          `execFileSync('git', ['rev-parse', 'HEAD']);`,
          `Bun.spawnSync(['git', 'status']);`,
          `Bun.spawnSync({ cmd: ['git', 'diff', '--name-only'], cwd: '.' });`,
          `const runGit = (cmd: string[]) => Bun.spawnSync({ cmd, stdout: 'pipe' });`,
          `runGit(['git', 'log', '-1']);`,
        ].join('\n'),
      );
      expect(findBareForgeCliSpawns([file])).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findMissingAllowlists', () => {
  test('(g) a CLI whose allowlist file is missing is reported, not skipped', () => {
    const missing = path.join(root, 'scripts/lib/forge-adapter/no-such-cli.ts');
    const report = findMissingAllowlists({ gt: missing });
    expect(report).toHaveLength(1);
    expect(report[0]).toContain('(gt allowlist missing)');
  });

  test('(h) the live allowlist files all exist', () => {
    expect(findMissingAllowlists()).toEqual([]);
  });

  test('(i) the real allowlisted gt-cli.ts is not flagged despite containing literal spawnSync("gt", ...) and spawnForgeAsync("gt", ...) calls', () => {
    const allowlisted = path.join(root, 'scripts/lib/forge-adapter/gt-cli.ts');
    const content = fs.readFileSync(allowlisted, 'utf-8');
    expect(content).toContain(`spawnSync('gt'`);
    expect(content).toContain(`spawnForgeAsync('gt'`);
    expect(findBareForgeCliSpawns([allowlisted])).toEqual([]);
  });
});

describe('runChecks live tree (V-FORGE-01)', () => {
  test('passes against the live repo with no violations', () => {
    const results = runChecks();
    expect(results.length).toBe(1);
    expect(results[0].id).toBe('V-FORGE-01');
    expect(results[0].ok).toBe(true);
    expect(results[0].detail).toBeUndefined();
  });
});
