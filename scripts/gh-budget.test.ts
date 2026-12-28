import { describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { IS_WINDOWS, withTempDir } from './lib/test-fixtures.ts';
import { DEFAULT_GH_BUDGET, GH_BUDGET_CONSUMER_TIMEOUT_ENV, GH_BUDGET_CONSUMER_TIMEOUT_MS, evaluateGhBudget, findConsumerVerdict, parseRateLimit } from './lib/gh-budget.ts';
import { USAGE, main } from './gh-budget.ts';

const script = path.resolve(import.meta.dir, 'gh-budget.ts');
const RESET = 1800000000;
const rateJson = (remaining: number, limit = 5000) => JSON.stringify({ resources: { core: { limit, remaining, reset: RESET } } });

// A stub `gh` first on PATH: prints `stdout` and exits `code`; a marker file records each call.
const stubGh = (dir: string, stdout: string, code = 0): string => {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ntouch "${dir}/gh-called"\ncat <<'EOF_STUB'\n${stdout}\nEOF_STUB\nexit ${code}\n`, { mode: 0o755 });
  return bin;
};

const run = (dir: string, bin: string, args: string[] = [], extraEnv: Record<string, string> = {}) => {
  const bunDir = path.dirname(process.execPath);
  return spawnSync('bun', ['run', script, '--repo-root', dir, ...args], {
    encoding: 'utf-8',
    env: { PATH: `${bin}:${bunDir}:/usr/bin:/bin`, ...extraEnv },
  });
};

const verdictFor = (remaining: number, config?: object) => {
  let out: { verdict: string; reset: number | null; pct: number | null } | null = null;
  withTempDir('gh-budget', (dir) => {
    if (config) {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify(config));
    }
    const r = run(dir, stubGh(dir, rateJson(remaining)));
    expect(r.status).toBe(0);
    out = JSON.parse(r.stdout);
  });
  return out!;
};

// POSIX-only: uses a #!/bin/sh gh stub on PATH (Windows runners resolve real gh.exe instead of .cmd shims).
describe.skipIf(IS_WINDOWS)('evaluateGhBudget boundaries', () => {
  test('ok at 100% and exactly 30%', () => {
    expect(verdictFor(5000).verdict).toBe('ok');
    expect(verdictFor(1500).verdict).toBe('ok');
  });
  test('back-off just below 30% and exactly 10%', () => {
    expect(verdictFor(1499).verdict).toBe('back-off');
    expect(verdictFor(500).verdict).toBe('back-off');
  });
  test('stop just below 10% and at 0 remaining', () => {
    expect(verdictFor(499).verdict).toBe('stop');
    expect(verdictFor(0).verdict).toBe('stop');
  });
  test('reset epoch and pct are echoed', () => {
    const v = verdictFor(2500);
    expect(v.reset).toBe(RESET);
    expect(v.pct).toBe(50);
  });
  test('a retired resource_policy.gh_budget block in config leaves the fixed thresholds in force', () => {
    expect(verdictFor(2500, { resource_policy: { gh_budget: { back_off_pct: 60, stop_pct: 55 } } }).verdict).toBe('ok');
    expect(verdictFor(499, { resource_policy: { gh_budget: { back_off_pct: 5, stop_pct: 2 } } }).verdict).toBe('stop');
    expect(verdictFor(499, { resource_policy: { gh_budget: { stop_pct: 'x' } } }).verdict).toBe('stop');
  });
  test('invoking without --repo-root uses process.cwd()', () => {
    withTempDir('gh-budget-cwd', (dir) => {
      const bin = stubGh(dir, rateJson(2500));
      const bunDir = path.dirname(process.execPath);
      const r = spawnSync('bun', ['run', script], {
        cwd: dir,
        encoding: 'utf-8',
        env: { PATH: `${bin}:${bunDir}:/usr/bin:/bin` },
      });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).verdict).toBe('ok');
    });
  });
});

// POSIX-only: uses a #!/bin/sh gh stub on PATH.
describe.skipIf(IS_WINDOWS)('unavailable is never ok', () => {
  const unavailable = (stdout: string, code: number) => {
    let r!: ReturnType<typeof run>;
    withTempDir('gh-budget', (dir) => {
      r = run(dir, stubGh(dir, stdout, code));
    });
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout);
  };
  test('gh non-zero exit', () => expect(unavailable(rateJson(5000), 1).verdict).toBe('unavailable'));
  test('invalid JSON', () => expect(unavailable('not json', 0).verdict).toBe('unavailable'));
  test('missing resources.core', () => expect(unavailable('{"resources":{}}', 0).verdict).toBe('unavailable'));
  test('limit 0', () => expect(unavailable(rateJson(0, 0), 0).verdict).toBe('unavailable'));
  test('lib returns unavailable with null reset for a null rate', () => {
    const v = evaluateGhBudget(null, DEFAULT_GH_BUDGET);
    expect(v.verdict).toBe('unavailable');
    expect(v.reset).toBeNull();
  });
});

// POSIX-only: spawns sh to test scripts/gh-budget.sh with a #!/bin/sh gh stub.
describe.skipIf(IS_WINDOWS)('consumer scripts/gh-budget.sh', () => {
  const withConsumer = (body: string, extraEnv: Record<string, string> = {}) => {
    let result!: { r: ReturnType<typeof run>; ghCalled: boolean; calls: string[] };
    withTempDir('gh-budget', (dir) => {
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'scripts', 'gh-budget.sh'), body);
      const r = run(dir, stubGh(dir, rateJson(5000), 1), [], extraEnv);
      const callsFile = path.join(dir, 'scripts', 'calls');
      const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf-8').split('\n').filter(Boolean) : [];
      result = { r, ghCalled: fs.existsSync(path.join(dir, 'gh-called')), calls };
    });
    return result;
  };
  test('wins over gh, which is never called', () => {
    const { r, ghCalled } = withConsumer(`echo '{"verdict":"back-off","remaining":10,"limit":100,"reset":${RESET}}'\n`);
    const v = JSON.parse(r.stdout);
    expect(v.verdict).toBe('back-off');
    expect(v.source).toBe('consumer');
    expect(ghCalled).toBe(false);
  });
  test('garbage output is unavailable', () => {
    const { r } = withConsumer('echo garbage\n');
    expect(JSON.parse(r.stdout).verdict).toBe('unavailable');
  });
  // Each run of the consumer appends its arguments (`args:` alone for a bare call) as one line to scripts/calls.
  const recordCall = `echo "args:$*" >> "$(dirname "$0")/calls"\n`;
  const verdictLine = (verdict: string) => `echo '{"verdict":"${verdict}","remaining":10,"limit":100,"reset":${RESET}}'`;
  test('passes --json to the consumer script', () => {
    const { r } = withConsumer(`echo '{"verdict":"ok","reason":"args:'"$*"'"}'\n`);
    expect(JSON.parse(r.stdout).reason).toBe('args:--json');
  });
  test.each([['back-off', 3], ['stop', 1]])('non-zero exit with a %s JSON verdict line is honoured', (verdict, code) => {
    const { r } = withConsumer(`${verdictLine(verdict)}\nexit ${code}\n`);
    const v = JSON.parse(r.stdout);
    expect(v.verdict).toBe(verdict);
    expect(v.source).toBe('consumer');
  });
  test('a single run when --json yields a verdict', () => {
    const { calls } = withConsumer(`${recordCall}${verdictLine('ok')}\n`);
    expect(calls).toEqual(['args:--json']);
  });
  test('two runs, --json then bare, when --json yields no verdict', () => {
    const { r, calls } = withConsumer(`${recordCall}if [ "$#" -gt 0 ]; then exit 2; fi\n${verdictLine('ok')}\n`);
    expect(JSON.parse(r.stdout).verdict).toBe('ok');
    expect(calls).toEqual(['args:--json', 'args:']);
  });
  test('exit 0 with an unknown verdict falls through to the bare call and ends unavailable', () => {
    const { r, calls } = withConsumer(`${recordCall}echo '{"verdict":"bogus"}'\n`);
    expect(JSON.parse(r.stdout).verdict).toBe('unavailable');
    expect(calls).toEqual(['args:--json', 'args:']);
  });
  test('falls back to a bare call when --json yields no JSON', () => {
    const { r } = withConsumer(`if [ "$#" -gt 0 ]; then echo "unknown argument: $1" >&2; exit 2; fi\n${verdictLine('back-off')}\n`);
    expect(JSON.parse(r.stdout).verdict).toBe('back-off');
  });
  test('a hung consumer is killed at the timeout and ends unavailable naming it', () => {
    const started = Date.now();
    const { r } = withConsumer('sleep 20\n', { [GH_BUDGET_CONSUMER_TIMEOUT_ENV]: '300' });
    const v = JSON.parse(r.stdout);
    expect(v.verdict).toBe('unavailable');
    expect(v.source).toBe('consumer');
    expect(v.reason).toContain('timed out after 300ms');
    expect(v.reason).toContain('--json');
    expect(v.reason).toContain('bare');
    expect(Date.now() - started).toBeLessThan(10000);
  });
  test('the consumer timeout defaults to 30 seconds', () => {
    expect(GH_BUDGET_CONSUMER_TIMEOUT_MS).toBe(30000);
  });
  test('unavailable names both attempts when neither call yields a verdict', () => {
    const { r } = withConsumer('echo nope >&2\nexit 2\n');
    const v = JSON.parse(r.stdout);
    expect(v.verdict).toBe('unavailable');
    expect(v.reason).toContain('--json');
    expect(v.reason).toContain('bare');
  });
});

describe('thresholds and parsing', () => {
  test('parseRateLimit reads resources.core', () => {
    expect(parseRateLimit(rateJson(7))).toEqual({ limit: 5000, remaining: 7, reset: RESET });
  });
});

describe('findConsumerVerdict and unreadable rate limits', () => {
  test('reads the verdict on the last stdout line, keeping only typed fields', () => {
    const line = JSON.stringify({ verdict: 'stop', remaining: 3, limit: 'x', pct: 0.06, reset: RESET, reason: 'low' });
    expect(findConsumerVerdict(`noise\n${line}\n`)).toEqual({ verdict: 'stop', remaining: 3, limit: null, pct: 0.06, reset: RESET, source: 'consumer', reason: 'low' });
    expect(findConsumerVerdict('{"verdict":"ok"}')).toEqual({ verdict: 'ok', remaining: null, limit: null, pct: null, reset: null, source: 'consumer' });
  });

  test.each(['', 'not json', 'null', '{"verdict":"maybe"}', '{"verdict":1}'])('%j is no verdict', (stdout) => {
    expect(findConsumerVerdict(stdout)).toBeNull();
  });

  test('a missing or zero-limit rate limit is unavailable with its reason', () => {
    expect(parseRateLimit('nope')).toBeNull();
    expect(parseRateLimit(rateJson(0, 0))).toBeNull();
    expect(evaluateGhBudget(null, DEFAULT_GH_BUDGET)).toEqual({ verdict: 'unavailable', remaining: null, limit: null, pct: null, reset: null, source: 'gh', reason: 'rate limit unavailable' });
  });
});

describe('import.meta.main guard and CLI flag validation (#3669)', () => {
  test('importing scripts/gh-budget.ts has no side effects and does not run CLI or subprocesses', () => {
    withTempDir('gh-budget-import', (dir) => {
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      const marker = path.join(dir, 'ran');
      fs.writeFileSync(path.join(dir, 'scripts', 'gh-budget.sh'), `#!/bin/sh\ntouch "${marker}"\necho '{"verdict":"ok"}'\n`, { mode: 0o755 });
      const r = spawnSync(
        process.execPath,
        ['-e', 'const mod = await import(process.env.GH_BUDGET_SCRIPT!); console.log(typeof mod.main);', '--', '--bogus'],
        {
          cwd: dir,
          encoding: 'utf-8',
          env: { ...process.env, GH_BUDGET_SCRIPT: script },
        },
      );
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe('function');
      expect(r.stderr).toBe('');
      expect(fs.existsSync(marker)).toBe(false);
    });
  });

  test.each([
    ['unknown misspelled flag', ['--repo_root', 'other-repo']],
    ['unknown bare flag', ['--bogus']],
    ['retired --config flag', ['--config', 'config.json']],
    ['valueless --repo-root', ['--repo-root']],
    ['--repo-root followed by another flag', ['--repo-root', '--bogus']],
    ['empty --repo-root', ['--repo-root', '']],
    ['whitespace --repo-root', ['--repo-root', '   ']],
    ['tab/newline --repo-root', ['--repo-root', '\t\n']],
    ['empty --repo-root hidden by a later good one', ['--repo-root', '', '--repo-root', '.']],
    ['valueless --repo-root hidden by a later good one', ['--repo-root', '--repo-root', '.']],
    ['unexpected positional arg', ['extra']],
    ['trailing positional arg after --repo-root', ['--repo-root', 'some-dir', 'extra']],
    ['short flag', ['-r', 'some-dir']],
    ['bare end-of-options marker', ['--']],
    ['args after end-of-options marker', ['--', '--repo-root', 'some-dir']],
  ])('CLI exits 2 with usage on stderr for %s', (_label, argv) => {
    withTempDir('gh-budget-bad-flags', (dir) => {
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      const marker = path.join(dir, 'ran');
      fs.writeFileSync(path.join(dir, 'scripts', 'gh-budget.sh'), `#!/bin/sh\ntouch "${marker}"\necho '{"verdict":"ok"}'\n`, { mode: 0o755 });
      const r = spawnSync(process.execPath, ['run', script, '--', ...argv], {
        cwd: dir,
        encoding: 'utf-8',
      });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe(`${USAGE}\n`);
      expect(fs.existsSync(marker)).toBe(false);
    });
  });

  test('exported main() returns 2 on invalid args without exiting the process', () => {
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(main(['--repo_root', 'other-repo'])).toBe(2);
      expect(main(['--repo-root'])).toBe(2);
      expect(main(['--repo-root', ''])).toBe(2);
      expect(main(['--repo-root', '   '])).toBe(2);
      expect(main(['extra'])).toBe(2);
      expect(main(['--'])).toBe(2);
      expect(main(['--', '--repo-root', 'some-dir'])).toBe(2);
      expect(errSpy).toHaveBeenCalledTimes(7);
      expect(errSpy).toHaveBeenLastCalledWith(USAGE);
    } finally {
      errSpy.mockRestore();
    }
  });
});
