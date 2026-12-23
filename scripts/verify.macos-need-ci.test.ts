import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

// The `detect` job of verify.yml decides whether the macOS leg runs. Its script is run here as it stands, with a `gh`
// that prints the changed files.

const REPO = path.join(import.meta.dirname, '..');
const yaml = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'verify.yml'), 'utf-8');
const detect = yaml.slice(yaml.indexOf('\n  detect:\n'), yaml.indexOf('\n  verify-macos:\n'));
const script = detect
  .slice(detect.indexOf('        run: |\n') + '        run: |\n'.length)
  .split('\n')
  .filter((line) => line.startsWith('          '))
  .map((line) => line.slice(10))
  .join('\n');
const PLATFORM = /^ {10}PLATFORM: '(.+)'$/m.exec(detect)![1]!;

/** The `macos` output for an event whose changed files are `files`; null makes the API call fail. */
const macosFor = (event: string, files: string[] | null, before = 'a'.repeat(40)): string => {
  const dir = makeTempDir('macos-need');
  try {
    const output = path.join(dir, 'output');
    fs.writeFileSync(output, '');
    fs.writeFileSync(path.join(dir, 'files'), (files ?? []).map((f) => `${f}\n`).join(''));
    fs.writeFileSync(path.join(dir, 'gh'), files === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\ncat "${dir}/files"\n`, { mode: 0o755 });
    const env = { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, REPO: 'o/r', EVENT: event, PR_NUMBER: '1', BEFORE_SHA: before, HEAD_SHA: 'b'.repeat(40), PLATFORM };
    const run = spawnSync('bash', ['-e', '-c', script], { env, encoding: 'utf-8' });
    expect(run.status, run.stderr).toBe(0);
    return fs.readFileSync(output, 'utf-8').trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// POSIX-only: the script runs on ubuntu.
describe.skipIf(IS_WINDOWS)('verify.yml runs macOS on a push to main and on platform code', () => {
  test.each([
    ['pull_request', ['scripts/wave-plan.ts', 'documentation/a.md'], 'macos=false'],
    ['pull_request', ['scripts/wave-plan.ts', 'scripts/lib/platform-adapter.ts'], 'macos=true'],
    ['pull_request', ['scripts/lib/test-ci.process-table.test.ts'], 'macos=true'],
    ['pull_request', ['scripts/install-hook.sh'], 'macos=true'],
    ['pull_request', ['.github/workflows/verify.yml'], 'macos=true'],
    ['pull_request', ['.github/workflows/pr-lint.yml'], 'macos=false'],
    ['push', ['scripts/wave-plan.ts'], 'macos=true'],
    ['push', ['documentation/a.md', 'README.md'], 'macos=false'],
  ])('%s of %j gives %s', (event, files, expected) => {
    expect(macosFor(event, files)).toBe(expected);
  });

  test('runs macOS when the changed files are not known', () => {
    expect(macosFor('pull_request', null)).toBe('macos=true');
    expect(macosFor('pull_request', [])).toBe('macos=true');
    expect(macosFor('pull_request', Array.from({ length: 3000 }, (_, i) => `documentation/${i}.md`))).toBe('macos=true');
    expect(macosFor('push', ['README.md'], '0'.repeat(40))).toBe('macos=true');
    expect(macosFor('workflow_dispatch', ['README.md'])).toBe('macos=true');
  });

  test('the macOS job reads that output, and a missing one runs it', () => {
    expect(detect).toContain('macos: ${{ steps.files.outputs.macos }}');
    expect(yaml).toContain("needs.detect.outputs.macos != 'false'");
  });
});

test('every script that reads the platform, and every shell script, counts as platform code', () => {
  const platform = new RegExp(PLATFORM);
  const reads = /process\.platform|os\.platform\(|platform-adapter/;
  const files = fs.readdirSync(path.join(REPO, 'scripts'), { recursive: true, encoding: 'utf-8' }).map((f) => `scripts/${f.replaceAll('\\', '/')}`);
  const missing = files.filter((f) => f.endsWith('.sh') || (f.endsWith('.ts') && !f.endsWith('.test.ts') && reads.test(fs.readFileSync(path.join(REPO, f), 'utf-8')))).filter((f) => !platform.test(f));
  expect(missing).toEqual([]);
  expect(files.filter((f) => platform.test(f)).length).toBeLessThan(files.length / 10);
});
