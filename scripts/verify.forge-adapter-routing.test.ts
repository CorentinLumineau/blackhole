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

  test('(f) the real allowlisted scripts/lib/forge-adapter/cli.ts is not flagged despite containing literal spawnSync("gh", ...) and spawn("gh", ...) calls', () => {
    const allowlisted = path.join(root, 'scripts/lib/forge-adapter/cli.ts');
    const content = fs.readFileSync(allowlisted, 'utf-8');
    expect(content).toContain(`spawnSync('gh'`);
    expect(content).toContain(`spawn('gh'`);
    expect(findBareForgeCliSpawns([allowlisted])).toEqual([]);
  });

  test('(f2) bare async spawn("gh" | "gt" | "glab" | "tea", ...) calls outside allowlisted files are flagged', () => {
    const dir = makeTempDir('blackhole-forge-async');
    try {
      for (const cli of ['gh', 'gt', 'glab', 'tea']) {
        const file = path.join(dir, `bare-async-${cli}.ts`);
        fs.writeFileSync(file, `spawn('${cli}', ['api', 'user']);`);
        const violations = findBareForgeCliSpawns([file]);
        expect(violations.length).toBe(1);
        expect(violations[0]).toContain(`(${cli})`);
      }
      const gitFile = path.join(dir, 'async-git.ts');
      fs.writeFileSync(gitFile, `spawn('git', ['status']);`);
      expect(findBareForgeCliSpawns([gitFile])).toEqual([]);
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

  test('(i) the real allowlisted gt-cli.ts is not flagged despite containing a literal spawnSync("gt", ...) call', () => {
    const allowlisted = path.join(root, 'scripts/lib/forge-adapter/gt-cli.ts');
    expect(fs.readFileSync(allowlisted, 'utf-8')).toContain(`spawnSync('gt'`);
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
