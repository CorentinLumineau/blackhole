import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  auditKey,
  buildCreateArgs,
  buildCreateArgsWithCampaignLabel,
  buildListArgs,
  issueMatchesScope,
  loadConfig,
  openAuditIssue,
  readScope,
  resolveConfigPath,
  type CampaignScope,
  type ForgeIssue,
} from './forge-scope';
import { makeTempDir } from './lib/fs.ts';
import { GH_CMD_STUB_UNRESOLVED, IS_WINDOWS, writeBunCliStub } from './lib/test-fixtures.ts';

const SCRIPT_PATH = path.join(import.meta.dir, 'forge-scope.ts');

const runCli = (
  cmd: string,
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {},
) => {
  const proc = Bun.spawnSync({
    cmd: ['bun', SCRIPT_PATH, cmd],
    cwd: opts.cwd ?? import.meta.dir,
    env: { ...process.env, ...opts.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    status: proc.exitCode,
    stdout: proc.stdout.toString('utf-8'),
    stderr: proc.stderr.toString('utf-8'),
  };
};

const writeCampaignConfig = (
  dir: string,
  config: Record<string, unknown>,
  relPath = '.blackhole/config.json',
): string => {
  const configPath = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8');
  return configPath;
};

describe('buildListArgs', () => {
  test('milestone only', () => {
    const args = buildListArgs({ milestone: 'v0.4.0' });
    expect(args).toContain('--milestone');
    expect(args).toContain('v0.4.0');
  });

  test('labels only', () => {
    const args = buildListArgs({ labels: ['a', 'b'] });
    expect(args.filter((a) => a === '--label')).toHaveLength(2);
    expect(args).toContain('a');
    expect(args).toContain('b');
  });

  test('milestone and labels', () => {
    const args = buildListArgs({ milestone: 'v0.4.0', labels: ['blackhole/backlog'] });
    expect(args).toContain('--milestone');
    expect(args).toContain('v0.4.0');
    expect(args).toContain('--label');
    expect(args).toContain('blackhole/backlog');
  });

  test('empty scope', () => {
    const args = buildListArgs({});
    expect(args).toEqual([]);
  });
});

describe('buildCreateArgs', () => {
  test('mirrors list args', () => {
    const scope: CampaignScope = { milestone: 'v0.4.0', labels: ['size:m'] };
    const args = buildCreateArgs(scope);
    expect(args).toContain('--milestone');
    expect(args).toContain('v0.4.0');
    expect(args).toContain('--label');
    expect(args).toContain('size:m');
  });
});

describe('buildCreateArgsWithCampaignLabel', () => {
  test('appends campaign label when not already in scope_labels', () => {
    const args = buildCreateArgsWithCampaignLabel({
      scope_milestone: 'v0.4.0',
      scope_labels: ['blackhole/backlog'],
      issue_labels: { campaign: 'blackhole/campaign' },
    });
    expect(args).toEqual([
      '--milestone',
      'v0.4.0',
      '--label',
      'blackhole/backlog',
      '--label',
      'blackhole/campaign',
    ]);
  });

  test('does not duplicate campaign label when already in scope_labels', () => {
    const args = buildCreateArgsWithCampaignLabel({
      scope_labels: ['blackhole/campaign', 'size:s'],
      issue_labels: { campaign: 'blackhole/campaign' },
    });
    expect(args.filter((a) => a === 'blackhole/campaign')).toHaveLength(1);
    expect(args).toEqual(['--label', 'blackhole/campaign', '--label', 'size:s']);
  });

  test('omits campaign label when issue_labels.campaign is unset', () => {
    const args = buildCreateArgsWithCampaignLabel({
      scope_milestone: 'v0.4.0',
      scope_labels: ['blackhole/backlog'],
    });
    expect(args).toEqual(['--milestone', 'v0.4.0', '--label', 'blackhole/backlog']);
  });

  test('adds only campaign label when scope is empty', () => {
    const args = buildCreateArgsWithCampaignLabel({
      issue_labels: { campaign: 'blackhole/campaign' },
    });
    expect(args).toEqual(['--label', 'blackhole/campaign']);
  });
});

describe('issueMatchesScope', () => {
  const issue = (milestone: string | null, labels: string[]): ForgeIssue => ({
    milestone: milestone ? { title: milestone } : null,
    labels: labels.map((name) => ({ name })),
  });

  test('no scope matches all', () => {
    expect(issueMatchesScope(issue('v0.4.0', ['a']), {})).toBe(true);
  });

  test('milestone match', () => {
    expect(issueMatchesScope(issue('v0.4.0', []), { milestone: 'v0.4.0' })).toBe(true);
    expect(issueMatchesScope(issue('v0.3.0', []), { milestone: 'v0.4.0' })).toBe(false);
  });

  test('labels require all (AND)', () => {
    expect(issueMatchesScope(issue(null, ['a', 'b']), { labels: ['a', 'b'] })).toBe(true);
    expect(issueMatchesScope(issue(null, ['a']), { labels: ['a', 'b'] })).toBe(false);
  });

  test('milestone and labels combined', () => {
    const scope = { milestone: 'v0.4.0', labels: ['blackhole/backlog'] };
    expect(issueMatchesScope(issue('v0.4.0', ['blackhole/backlog']), scope)).toBe(true);
    expect(issueMatchesScope(issue('v0.4.0', []), scope)).toBe(false);
  });
});

describe('readScope', () => {
  test('reads milestone and labels', () => {
    const scope = readScope({
      scope_milestone: 'v0.4.0',
      scope_labels: ['blackhole/backlog', 'size:m'],
    });
    expect(scope.milestone).toBe('v0.4.0');
    expect(scope.labels).toEqual(['blackhole/backlog', 'size:m']);
  });

  test('empty scope_labels treated as unset', () => {
    const scope = readScope({ scope_milestone: 'v0.4.0', scope_labels: [] });
    expect(scope.milestone).toBe('v0.4.0');
    expect(scope.labels).toBeUndefined();
  });

  test('unset fields', () => {
    expect(readScope({})).toEqual({ auditLabels: ['audit'] });
  });
});

describe('resolveConfigPath', () => {
  const originalCampaignConfig = process.env.CAMPAIGN_CONFIG;

  afterEach(() => {
    if (originalCampaignConfig === undefined) delete process.env.CAMPAIGN_CONFIG;
    else process.env.CAMPAIGN_CONFIG = originalCampaignConfig;
  });

  test('returns CAMPAIGN_CONFIG when set', () => {
    process.env.CAMPAIGN_CONFIG = '/tmp/custom-config.json';
    expect(resolveConfigPath()).toBe('/tmp/custom-config.json');
  });

  test('defaults to .blackhole/config.json under cwd when CAMPAIGN_CONFIG unset', () => {
    delete process.env.CAMPAIGN_CONFIG;
    expect(resolveConfigPath()).toBe(path.join(process.cwd(), '.blackhole/config.json'));
  });
});

describe('loadConfig', () => {
  const originalCampaignConfig = process.env.CAMPAIGN_CONFIG;

  afterEach(() => {
    if (originalCampaignConfig === undefined) delete process.env.CAMPAIGN_CONFIG;
    else process.env.CAMPAIGN_CONFIG = originalCampaignConfig;
  });

  test('reads config from CAMPAIGN_CONFIG path', () => {
    const fixtureDir = makeTempDir('forge-scope-config');
    try {
      const configPath = writeCampaignConfig(fixtureDir, {
        scope_milestone: 'v0.5.0',
        scope_labels: ['blackhole/backlog'],
        issue_labels: { campaign: 'blackhole/campaign' },
      });
      process.env.CAMPAIGN_CONFIG = configPath;
      expect(loadConfig()).toEqual({
        scope_milestone: 'v0.5.0',
        scope_labels: ['blackhole/backlog'],
        issue_labels: { campaign: 'blackhole/campaign' },
      });
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});

describe('forge-scope CLI', () => {
  test('list-args prints scope flags from default config path', () => {
    const fixtureDir = makeTempDir('forge-scope-cli');
    try {
      writeCampaignConfig(fixtureDir, {
        scope_milestone: 'v0.4.0',
        scope_labels: ['blackhole/backlog'],
      });
      const result = runCli('list-args', { cwd: fixtureDir, env: { CAMPAIGN_CONFIG: undefined } });
      expect(result.status).toBe(0);
      expect(result.stdout.trim().split('\n')).toEqual(['--milestone', 'v0.4.0', '--label', 'blackhole/backlog']);
      expect(result.stderr).toBe('');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('create-args merges campaign label via CAMPAIGN_CONFIG override', () => {
    const fixtureDir = makeTempDir('forge-scope-cli');
    try {
      const configPath = writeCampaignConfig(fixtureDir, {
        scope_milestone: 'v0.4.0',
        scope_labels: ['blackhole/backlog'],
        issue_labels: { campaign: 'blackhole/campaign' },
      });
      const result = runCli('create-args', {
        cwd: fixtureDir,
        env: { CAMPAIGN_CONFIG: configPath },
      });
      expect(result.status).toBe(0);
      expect(result.stdout.trim().split('\n')).toEqual(['--milestone', 'v0.4.0', '--label', 'blackhole/backlog', '--label', 'blackhole/campaign']);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('unknown subcommand prints usage and exits 1', () => {
    const result = runCli('not-a-command');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage: bun scripts/forge-scope.ts <list|create>');
    expect(result.stdout).toBe('');
  });
});

describe('readScope — audit_scope_labels', () => {
  test('defaults to ["audit"]', () => {
    expect(readScope({ scope_labels: ['a'] }).auditLabels).toEqual(['audit']);
  });

  test('an empty array disables the bypass', () => {
    expect(readScope({ audit_scope_labels: [] }).auditLabels).toEqual([]);
  });

  test('a configured list replaces the default', () => {
    expect(readScope({ audit_scope_labels: ['kaizen-audit'] }).auditLabels).toEqual(['kaizen-audit']);
  });

  test('a wrong type throws with the key path', () => {
    expect(() => readScope({ audit_scope_labels: 'audit' as unknown as string[] })).toThrow('audit_scope_labels must be a string array');
    expect(() => readScope({ audit_scope_labels: [1] as unknown as string[] })).toThrow('audit_scope_labels must be a string array');
  });

  test('list-args and create-args ignore the audit labels', () => {
    const scope = readScope({ scope_labels: ['a'] });
    expect(buildListArgs(scope)).toEqual(['--label', 'a']);
    expect(buildCreateArgs(scope)).toEqual(['--label', 'a']);
  });
});

describe('issueMatchesScope — audit bypass', () => {
  const issue = (milestone: string | null, labels: string[]): ForgeIssue => ({
    milestone: milestone ? { title: milestone } : null,
    labels: labels.map((name) => ({ name })),
  });
  const labelScope = readScope({ scope_labels: ['blackhole/backlog', 'size:m'] });
  const milestoneScope = readScope({ scope_milestone: 'v1' });

  test('an audit-labelled issue passes the label AND filter and the milestone filter', () => {
    expect(issueMatchesScope(issue(null, ['audit']), labelScope)).toBe(true);
    expect(issueMatchesScope(issue(null, ['audit']), milestoneScope)).toBe(true);
  });

  test('a non-audit issue still needs every scope label', () => {
    expect(issueMatchesScope(issue(null, ['blackhole/backlog']), labelScope)).toBe(false);
    expect(issueMatchesScope(issue(null, ['blackhole/backlog', 'size:m']), labelScope)).toBe(true);
    expect(issueMatchesScope(issue('v2', ['bug']), milestoneScope)).toBe(false);
  });

  test('audit_scope_labels: [] restores the filter for an audit-labelled issue', () => {
    const off = readScope({ scope_labels: ['blackhole/backlog'], audit_scope_labels: [] });
    expect(issueMatchesScope(issue(null, ['audit']), off)).toBe(false);
  });
});

describe('auditKey', () => {
  test('lowercases, collapses whitespace and drops the run suffix', () => {
    expect(auditKey('[audit] x-analyze  Full — Blackhole (run après 12 PRs)')).toBe('x-analyze full|blackhole');
    expect(auditKey('[audit] x-analyze full — blackhole (run après 40 PRs)')).toBe('x-analyze full|blackhole');
  });

  test('a different mode or repo gives a different key', () => {
    expect(auditKey('[audit] x-analyze coverage — blackhole (run après 3 PRs)')).not.toBe(auditKey('[audit] x-analyze full — blackhole (run après 3 PRs)'));
    expect(auditKey('[audit] x-analyze full — mercure (run après 3 PRs)')).not.toBe(auditKey('[audit] x-analyze full — blackhole (run après 3 PRs)'));
  });

  test('null without the [audit] prefix or the dash separator', () => {
    expect(auditKey('Fix the audit page')).toBeNull();
    expect(auditKey('[audit] no separator here')).toBeNull();
  });
});

describe('openAuditIssue', () => {
  const key = 'x-analyze full|blackhole';
  const t = (n: number) => `[audit] x-analyze full — blackhole (run après ${n} PRs)`;

  test('returns the lowest-numbered open issue with the key', () => {
    expect(openAuditIssue(key, [{ number: 11, title: t(2), state: 'OPEN' }, { number: 10, title: t(1), state: 'OPEN' }])).toBe(10);
  });

  test('ignores closed issues and other keys', () => {
    expect(openAuditIssue(key, [{ number: 9, title: t(1), state: 'CLOSED' }, { number: 12, title: '[audit] x-analyze full — mercure (run après 1 PRs)', state: 'OPEN' }])).toBeNull();
    expect(openAuditIssue(key, [{ number: 9, title: t(1), state: 'CLOSED' }, { number: 11, title: t(2), state: 'OPEN' }])).toBe(11);
  });
});

// A real shell parses the playbook line, so word splitting is the shell's own, not a simulation.
describe('forge-scope list/create run the forge CLI with one argument per value (#2905)', () => {
  const milestone = `Release "2" o'neil`;
  const label = 'good first issue';
  const shells = ['bash', 'zsh'].filter((shell) => Bun.which(shell) !== null);

  const inShell = (shell: string, line: string, config: object) => {
    const dir = makeTempDir('forge-scope-run');
    const argvFile = path.join(dir, 'argv.json');
    const stdinFile = path.join(dir, 'stdin.txt');
    for (const cli of ['gh', 'glab', 'gt']) {
      writeBunCliStub(
        path.join(dir, 'bin'),
        cli,
        `const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('gitea.com/gitea/cli'); process.exit(0); }
require('fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(argv));
require('fs').writeFileSync(${JSON.stringify(stdinFile)}, require('fs').readFileSync(0, 'utf-8'));
console.log('out');
console.error('err');
process.exit(argv.includes('--boom') ? 4 : 0);`,
      );
    }
    const proc = Bun.spawnSync({
      cmd: [shell, '-c', `bun '${SCRIPT_PATH}' ${line}`],
      cwd: dir,
      env: {
        ...process.env,
        CAMPAIGN_CONFIG: writeCampaignConfig(dir, config),
        PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`,
      },
    });
    return {
      status: proc.exitCode,
      stdout: proc.stdout.toString('utf-8'),
      stderr: proc.stderr.toString('utf-8'),
      stdin: fs.existsSync(stdinFile) ? fs.readFileSync(stdinFile, 'utf-8') : null,
      argv: fs.existsSync(argvFile) ? (JSON.parse(fs.readFileSync(argvFile, 'utf-8')) as string[]) : null,
    };
  };

  const scoped = { scope_milestone: milestone, scope_labels: [label], issue_labels: { campaign: 'blackhole/campaign' } };

  test.skipIf(IS_WINDOWS || GH_CMD_STUB_UNRESOLVED).each(shells)('%s: scope values with spaces and quotes arrive whole', (shell) => {
    for (const cli of ['gh', 'glab', 'gt']) {
      const run = inShell(shell, `list ${cli} issue list --state open`, scoped);
      expect(run.argv).toEqual(['issue', 'list', '--state', 'open', '--milestone', milestone, '--label', label]);
      expect(run.status).toBe(0);
    }
    const created = inShell(shell, `create gh issue create --title 'a b' --body 'line 1\nline 2'`, scoped);
    expect(created.argv).toEqual([
      'issue', 'create', '--title', 'a b', '--body', 'line 1\nline 2',
      '--milestone', milestone, '--label', label, '--label', 'blackhole/campaign',
    ]);
  });

  test.skipIf(IS_WINDOWS || GH_CMD_STUB_UNRESOLVED).each(shells)('%s: an empty scope adds no argument', (shell) => {
    expect(inShell(shell, 'list gh issue list', {}).argv).toEqual(['issue', 'list']);
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED)('the CLI exit status and both streams pass through', () => {
    const run = inShell('bash', 'list gh issue list --boom', {});
    expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({ status: 4, stdout: 'out\n', stderr: 'err\n' });
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED).each(['--body-file -', '--body-file=-', '-F -', '-F-', '-F=-'])(
    'gh create reads the caller stdin for %s',
    (form) => {
      expect(inShell('bash', `create gh issue create ${form} <<< 'from stdin'`, {}).stdin).toBe('from stdin\n');
    },
  );

  test.skipIf(GH_CMD_STUB_UNRESOLVED).each(['gt', 'glab'])('%s is refused a stdin body it would receive empty', (cli) => {
    const run = inShell('bash', `create ${cli} issue create --body-file=- <<< 'from stdin'`, {});
    expect({ status: run.status, argv: run.argv }).toEqual({ status: 1, argv: null });
    expect(run.stderr).toContain('stdin');
  });

  test('list-args prints one argument per line', () => {
    const dir = makeTempDir('forge-scope-lines');
    const run = runCli('list-args', { cwd: dir, env: { CAMPAIGN_CONFIG: writeCampaignConfig(dir, scoped) } });
    expect(run.stdout).toBe(`--milestone\n${milestone}\n--label\n${label}\n`);
  });

  test('a command that is not a forge CLI is refused', () => {
    const run = inShell('bash', 'list echo hi', {});
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Usage:');
  });
});

test('a boundary the session is outside refuses the call before the forge CLI starts', () => {
  const dir = makeTempDir('forge-scope-boundary');
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    writeBunCliStub(bin, 'gh', `require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'called'))}, '1')`);
    const config = path.join(dir, '.blackhole', 'config.json');
    fs.mkdirSync(path.dirname(config));
    const create = (boundary: object) => {
      fs.writeFileSync(config, JSON.stringify({ repo: 'acme/widgets', boundary }));
      const r = Bun.spawnSync(['bun', SCRIPT_PATH, 'create', 'gh', 'issue', 'create', '--title', 't'], { env: { ...process.env, CAMPAIGN_CONFIG: config, PATH: `${bin}${path.delimiter}${process.env.PATH}`, BLACKHOLE_ACCOUNT: 'work' }, stdout: 'pipe', stderr: 'pipe' });
      return { code: r.exitCode, err: r.stderr.toString() };
    };
    expect(create({ ai_accounts: ['home'] })).toEqual({ code: 1, err: expect.stringContaining('"work" is not an allowed AI account') });
    expect(create({ forge_hosts: ['forge.work.example'] })).toEqual({ code: 1, err: expect.stringContaining('boundary.forge_hosts') });
    expect(fs.existsSync(path.join(dir, 'called'))).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
