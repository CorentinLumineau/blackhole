import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { applyClaimLabels, claimLabelsOrCampaign } from './lib/claim-release.ts';
import { claimExitCode, runClaimLabels, UsageError } from './claim-labels.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { realDeps, type RegistryDeps } from './peer-campaigns.ts';
import { spawnSync } from 'child_process';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-labels-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (config: Record<string, unknown>): void =>
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...config }));

const fake = (failOn: number[] = []) => {
  const calls: unknown[][] = [];
  const adapter = {
    labelAdd: async (e: { number: number }, l: unknown) => {
      if (failOn.includes(e.number)) throw new Error(`forge down for ${e.number}`);
      calls.push(['labelAdd', e, l]);
    },
  } as unknown as ForgeAdapter;
  return { adapter, calls };
};

describe('runClaimLabels', () => {
  test('claim_labels set: one labelAdd on the issue and the claim is reported', async () => {
    write({ claim_labels: ['in-progress:claude'] });
    const f = fake();
    const report = await runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: f.adapter });
    expect(report).toEqual({ claimed: [{ issue: 10, label: 'in-progress:claude' }], failed: [] });
    expect(f.calls).toEqual([['labelAdd', { type: 'issue', number: 10 }, ['in-progress:claude']]]);
  });

  test('no claim_labels: no adapter call and empty sets', async () => {
    write({});
    const f = fake();
    expect(await runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: f.adapter })).toEqual({ claimed: [], failed: [] });
    expect(f.calls).toEqual([]);
  });

  test('claim_labels wins over issue_labels.campaign: only claim_labels are added', async () => {
    write({ claim_labels: ['in-progress:claude'], issue_labels: { campaign: 'blackhole/backlog' } });
    const f = fake();
    const report = await runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: f.adapter });
    expect(report.claimed).toEqual([{ issue: 10, label: 'in-progress:claude' }]);
    expect(f.calls).toEqual([['labelAdd', { type: 'issue', number: 10 }, ['in-progress:claude']]]);
  });

  test('no claim_labels: the campaign label is added once', async () => {
    write({ issue_labels: { campaign: 'blackhole/backlog' } });
    const f = fake();
    const report = await runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: f.adapter });
    expect(report).toEqual({ claimed: [{ issue: 10, label: 'blackhole/backlog' }], failed: [] });
    expect(f.calls).toEqual([['labelAdd', { type: 'issue', number: 10 }, ['blackhole/backlog']]]);
  });

  test('neither configured: empty sets, no adapter call and one stderr line naming the issue', async () => {
    write({});
    const f = fake();
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      expect(await runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: f.adapter })).toEqual({ claimed: [], failed: [] });
    } finally {
      console.error = orig;
    }
    expect(f.calls).toEqual([]);
    expect(lines).toEqual(['claim-labels: no claim_labels and no issue_labels.campaign configured: #10 not claimed']);
  });

  test('a malformed issue_labels.campaign throws with the key path', async () => {
    write({ issue_labels: { campaign: 5 } });
    await expect(runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: fake().adapter })).rejects.toThrow('issue_labels.campaign');
  });

  test('a forge error fails open: it lands in failed and the call returns', async () => {
    write({ claim_labels: ['in-progress:claude'] });
    const f = fake([10]);
    const report = await runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: f.adapter });
    expect(report).toEqual({ claimed: [], failed: [{ issue: 10, label: 'in-progress:claude', error: 'forge down for 10' }] });
  });

  test.each([
    [['--campaign-dir', '.']],
    [['--issue', 'abc']],
    [['--issue', '0']],
    [['--issue', '5', '--nope', 'x']],
    [['--issue']],
    [['--issue', '10', '--campaign-dir', '']],
    [['--issue', '10', '--campaign-dir', '   ']],
    [['--issue', '10', '--campaign-dir']],
  ])(
    'bad usage %p is a UsageError',
    async (argv) => {
      write({ claim_labels: ['a'] });
      const f = fake();
      await expect(runClaimLabels(argv, { adapter: f.adapter })).rejects.toBeInstanceOf(UsageError);
      expect(f.calls).toEqual([]);
    },
  );

  test('a malformed claim_labels throws with the key name', async () => {
    write({ claim_labels: 'in-progress:claude' });
    await expect(runClaimLabels(['--issue', '10', '--campaign-dir', dir], { adapter: fake().adapter })).rejects.toThrow('claim_labels');
  });

  test('exit code is 1 when any claim failed, 0 otherwise', () => {
    expect(claimExitCode({ claimed: [], failed: [{ issue: 1, label: 'l', error: 'e' }] })).toBe(1);
    expect(claimExitCode({ claimed: [{ issue: 1, label: 'l' }], failed: [] })).toBe(0);
  });
});

describe('peer registry capture', () => {
  const hostDeps = (id: string | null): RegistryDeps => ({ ...realDeps, hostSessionId: () => id, hostPid: () => process.pid });
  let repo: string;
  let campaign: string;
  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-labels-repo-'));
    spawnSync('git', ['-C', repo, 'init', '-q']);
    campaign = path.join(repo, '.blackhole');
    fs.mkdirSync(campaign);
    fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', claim_labels: ['in-progress:claude'] }));
    fs.writeFileSync(path.join(campaign, 'queue.json'), JSON.stringify({ issues: { '10': { status: 'in-flight', pr: null }, '11': { status: 'in-flight', pr: null } } }));
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));
  const recordClaims = (session: string): number[] =>
    JSON.parse(fs.readFileSync(path.join(repo, '.git', 'blackhole', 'campaigns', `${session}.json`), 'utf-8')).claims;

  test('a host-scoped session lists the claimed issue in its own record, report unchanged', async () => {
    const report = await runClaimLabels(['--issue', '10', '--campaign-dir', campaign], { adapter: fake().adapter, registryDeps: hostDeps('claim_sess') });
    expect(report).toEqual({ claimed: [{ issue: 10, label: 'in-progress:claude' }], failed: [] });
    expect(recordClaims('claim_sess')).toEqual([10]);
    await runClaimLabels(['--issue', '11', '--campaign-dir', campaign], { adapter: fake().adapter, registryDeps: hostDeps('claim_sess') });
    expect(recordClaims('claim_sess')).toEqual([10, 11]);
  });

  test('token mode writes no registry record', async () => {
    await runClaimLabels(['--issue', '10', '--campaign-dir', campaign], { adapter: fake().adapter, registryDeps: hostDeps(null) });
    expect(fs.existsSync(path.join(repo, '.git', 'blackhole', 'campaigns'))).toBe(false);
  });
});

describe('claimLabelsOrCampaign', () => {
  test('claim_labels first, else the campaign label, else none', () => {
    expect(claimLabelsOrCampaign({ claim_labels: ['a', 'a'], issue_labels: { campaign: 'c' } })).toEqual(['a']);
    expect(claimLabelsOrCampaign({ issue_labels: { campaign: 'c' } })).toEqual(['c']);
    expect(claimLabelsOrCampaign({ issue_labels: {} })).toEqual([]);
    expect(claimLabelsOrCampaign({})).toEqual([]);
  });

  test('an empty claim_labels array falls back to the campaign label', () => {
    expect(claimLabelsOrCampaign({ claim_labels: [], issue_labels: { campaign: 'c' } })).toEqual(['c']);
  });

  test.each([[5], [''], ['  '], [['x']]])('issue_labels.campaign %p throws with the key path', (campaign) => {
    expect(() => claimLabelsOrCampaign({ issue_labels: { campaign } })).toThrow('issue_labels.campaign');
  });
});

describe('applyClaimLabels', () => {
  test('one failing label does not stop the next', async () => {
    const calls: string[] = [];
    const adapter = {
      labelAdd: async (_e: unknown, l: string[]) => {
        if (l[0] === 'a') throw new Error('nope');
        calls.push(l[0]);
      },
    };
    expect(await applyClaimLabels(adapter, 7, ['a', 'b'])).toEqual({ claimed: [{ issue: 7, label: 'b' }], failed: [{ issue: 7, label: 'a', error: 'nope' }] });
    expect(calls).toEqual(['b']);
  });
});

describe('claim-labels CLI', () => {
  const runCli = (...argv: string[]) =>
    spawnSync('bun', ['run', path.join(import.meta.dirname, 'claim-labels.ts'), ...argv], { encoding: 'utf8' });

  test.each([
    [['--issue', '10', '--campaign-dir', '']],
    [['--issue', '10', '--campaign-dir', '   ']],
    [['--issue', '10', '--campaign-dir']],
  ])('rejects empty or valueless --campaign-dir %p with exit 2', (argv) => {
    const r = runCli(...argv);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--campaign-dir needs a value');
    expect(r.stderr).toContain('usage: claim-labels.ts');
    expect(r.stdout).toBe('');
  });
});
