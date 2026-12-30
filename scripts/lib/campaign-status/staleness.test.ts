import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildStatusReport } from './report.ts';
import { computeStatusAlerts, newestStateWrite, readPublishState, readStatusAlerts, STALE_AFTER_HOURS, stateAgeHours } from './staleness.ts';
import { loadCampaignState } from './state.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const NOW = '2026-11-12T12:00:00.000Z';
const OLD = '2026-11-11T19:00:00.000Z'; // 17 h before NOW

describe('staleness helper', () => {
  test('the threshold is 2 hours', () => {
    expect(STALE_AFTER_HOURS).toBe(2);
  });

  test('newestStateWrite picks the latest parseable timestamp and ignores garbage', () => {
    expect(newestStateWrite('2026-11-11T10:00:00Z', '2026-11-12T01:00:00Z', 'nope', null)).toBe('2026-11-12T01:00:00Z');
    expect(newestStateWrite(undefined, 'nope')).toBeNull();
  });

  test('stateAgeHours rounds to one decimal and is null without a timestamp', () => {
    expect(stateAgeHours(OLD, NOW)).toBe(17);
    expect(stateAgeHours('2026-11-12T10:15:00.000Z', NOW)).toBe(1.8);
    expect(stateAgeHours(null, NOW)).toBeNull();
  });
});

describe('computeStatusAlerts', () => {
  const base = { checkpointRefreshedAt: OLD, queueRefreshedAt: null, nowIso: NOW };

  test('a 17 h-old checkpoint yields the stale alert naming the age and threshold', () => {
    const alerts = computeStatusAlerts(base);
    expect(alerts.map((a) => a.kind)).toEqual(['stale_state']);
    expect(alerts[0].message).toContain('17h ago');
    expect(alerts[0].message).toContain(`${STALE_AFTER_HOURS}h`);
  });

  test('a fresh checkpoint yields nothing', () => {
    expect(computeStatusAlerts({ ...base, checkpointRefreshedAt: '2026-11-12T11:30:00.000Z' })).toEqual([]);
  });

  test('the newer of checkpoint and queue decides staleness, same as the banner', () => {
    expect(computeStatusAlerts({ ...base, queueRefreshedAt: '2026-11-12T11:59:00.000Z' })).toEqual([]);
  });

  test('no state write time at all is reported as stale, never silent', () => {
    const alerts = computeStatusAlerts({ ...base, checkpointRefreshedAt: null });
    expect(alerts[0].kind).toBe('stale_state');
    expect(alerts[0].message).toContain('no write time');
  });

  test('corrupt state files emit corrupt_state alerts', () => {
    const fresh = { ...base, checkpointRefreshedAt: '2026-11-12T11:59:00.000Z' };
    const runCtxAlerts = computeStatusAlerts({
      ...fresh,
      corruptFiles: [{ file: 'run-context.json', error: 'Unexpected end of JSON' }],
    });
    expect(runCtxAlerts.map((a) => a.kind)).toEqual(['corrupt_state']);
    expect(runCtxAlerts[0].message).toContain('run-context.json');
  });
});

describe('readStatusAlerts and the report against a campaign directory', () => {
  const dirs: string[] = [];
  function campaign(opts: { checkpointAt: string; statusPage?: boolean; host?: string }): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-stale-'));
    dirs.push(dir);
    const config = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'fixtures/config.example.json'), 'utf-8'));
    if (opts.statusPage !== undefined) config.status_page = { enabled: opts.statusPage };
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
    const queue = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'fixtures/queue.example.json'), 'utf-8'));
    queue.refreshed_at = opts.checkpointAt;
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(queue));
    fs.copyFileSync(path.join(REPO_ROOT, 'fixtures/findings-ledger.example.json'), path.join(dir, 'findings-ledger.json'));
    fs.writeFileSync(
      path.join(dir, 'campaign-checkpoint.md'),
      `---\nrefreshed_at: ${opts.checkpointAt}\norchestrator_turn_id: 4\n---\n\n## Notes\n\nx\n`,
    );
    if (opts.host) fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: opts.host } } }));
    return dir;
  }
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  test('17 h-old checkpoint: the helper and --json both expose the stale line; schema_version unchanged', () => {
    const dir = campaign({ checkpointAt: OLD, host: 'claude' });
    const state = loadCampaignState(dir);
    expect(readStatusAlerts(dir, state, NOW).map((a) => a.kind)).toEqual(['stale_state']);
    const report = buildStatusReport({
      ...state,
      forge: { openIssues: 0, openPrs: 0, ok: true },
      paceLine: null,
      hostNotes: [],
      generatedAt: NOW,
      publish: { corruptFiles: [] },
    });
    expect(report.schema_version).toBe(1);
    expect(report.alerts.map((a) => a.kind)).toEqual(['stale_state']);
    expect(report.state.kind).toBe('stale');
  });

  test('missing run-context.json produces no alerts when fresh', () => {
    const dir = campaign({ checkpointAt: '2026-11-12T11:59:00.000Z' });
    expect(readPublishState(dir)).toEqual({ corruptFiles: [] });
    expect(readStatusAlerts(dir, loadCampaignState(dir), NOW)).toEqual([]);
  });

  test('corrupt run-context.json surfaces a corrupt_state alert', () => {
    const dir = campaign({ checkpointAt: '2026-11-12T11:59:00.000Z', host: 'claude' });
    fs.writeFileSync(path.join(dir, 'run-context.json'), '{not valid json');
    const publish = readPublishState(dir);
    expect(publish.corruptFiles.map((c) => c.file)).toEqual(['run-context.json']);
    const alerts = readStatusAlerts(dir, loadCampaignState(dir), NOW);
    expect(alerts.map((a) => a.kind)).toEqual(['corrupt_state']);
    expect(alerts[0].message).toContain('run-context.json');
  });

  describe('the CLI output contract', () => {
    const run = (dir: string, ...args: string[]) => {
      const r = Bun.spawnSync(['bun', 'run', path.join(REPO_ROOT, 'scripts/campaign-status.ts'), '--campaign-dir', dir, '--no-gh', ...args], {
        cwd: dir,
      });
      return { out: r.stdout.toString(), err: r.stderr.toString() };
    };

    test('text dashboard prints the alert lines on stdout, before the dashboard', () => {
      const dir = campaign({ checkpointAt: OLD, host: 'claude' });
      const { out } = run(dir);
      expect(out).toContain('Campaign state last written');
      expect(out.indexOf('Campaign state last written')).toBeLessThan(out.indexOf('Queue'));
    });

    test('--html keeps stdout to the page path and sends the alerts to stderr', () => {
      const dir = campaign({ checkpointAt: OLD, host: 'claude' });
      const target = path.join(dir, 'page.html');
      const { out, err } = run(dir, '--html', '--out', target);
      expect(out.trim()).toBe(target);
      expect(err).toContain('Campaign state last written');
      expect(fs.existsSync(target)).toBe(true);
    });

    test('--json keeps stdout parseable and exposes the alerts', () => {
      const dir = campaign({ checkpointAt: OLD, host: 'claude' });
      const { out } = run(dir, '--json');
      const parsed = JSON.parse(out);
      expect(parsed.alerts.map((a: { kind: string }) => a.kind)).toEqual(['stale_state']);
      expect(parsed.schema_version).toBe(1);
    });
  });
});
