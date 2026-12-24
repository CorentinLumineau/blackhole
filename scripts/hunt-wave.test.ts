import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { runStageDocument } from './stage-document.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('hunt-wave CLI', () => {
  let repo: string;
  let dir: string;
  const run = (script: string, args: string[]) => {
    const proc = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts', script), ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    return { code: proc.exitCode, stdout: proc.stdout.toString().trim(), stderr: proc.stderr.toString() };
  };
  const next = (kind = 'coverage') => {
    const out = run('hunt-wave.ts', ['--campaign-dir', dir, '--kind', kind]);
    expect(out).toMatchObject({ code: 0, stderr: '' });
    return JSON.parse(out.stdout) as { wave: number; waves_at_reset: number };
  };
  const reset = () => run('hunt-reset.ts', ['--campaign-dir', dir]).stdout;
  const notePath = (wave: number, kind = 'coverage') => path.join(dir, 'plans', `hunt-${kind}-wave-${wave}.md`);
  const note = (wave: number, text: string, kind = 'coverage') => fs.writeFileSync(notePath(wave, kind), text);
  const ledgerPath = () => path.join(dir, 'findings-ledger.json');
  const writeKinds = (kinds: Record<string, unknown>) =>
    fs.writeFileSync(ledgerPath(), JSON.stringify({ refreshed_at: 'x', next_id: 1, findings: [], next_routing_id: 1, routing_decisions: [], hunt_state: { kinds } }));
  const coverage = () => JSON.parse(fs.readFileSync(ledgerPath(), 'utf-8')).hunt_state.kinds.coverage;

  beforeEach(() => {
    repo = makeTempDir('hunt-wave');
    dir = path.join(repo, '.blackhole');
    fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ kaizen: { enabled: true, kinds: ['coverage'] } }));
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  test('the first wave after a reset leaves the earlier note as it is, and stages its own', () => {
    writeKinds({ coverage: { bands_done: ['src'], waves: 1, dry_waves: 0, exhausted: true, last_wave_at: null } });
    note(1, '# Old campaign\n');
    expect(reset()).toBe('hunt state reset: coverage');
    const { wave, waves_at_reset } = next();
    expect({ wave, waves_at_reset }).toEqual({ wave: 2, waves_at_reset: 1 });
    note(wave, '# New campaign\n');
    const staged = runStageDocument(['hunt-report', '--issue', '7', '--kind', 'coverage', '--wave', String(wave), '--campaign-dir', dir]);
    expect(staged.target_path).toBe('documentation/audits/hunt-coverage-wave-2.md');
    expect(fs.readFileSync(path.join(repo, staged.staged_path), 'utf-8')).toContain('# New campaign');
    expect(fs.readFileSync(notePath(1), 'utf-8')).toBe('# Old campaign\n');
  });

  test('a ledger that counts from 0 again starts above the notes on disk, and its cap still counts from 0', () => {
    writeKinds({ coverage: { bands_done: [], waves: 0, dry_waves: 0, exhausted: false, last_wave_at: null } });
    for (const wave of [1, 2, 10]) note(wave, '# Old campaign\n');
    note(12, '# Other kind\n', 'bug');
    const before = fs.readFileSync(ledgerPath(), 'utf-8');
    expect(next()).toEqual({ wave: 11, waves_at_reset: 10 });
    expect(fs.readFileSync(ledgerPath(), 'utf-8')).toBe(before);
    expect(reset()).toBe('hunt state: nothing to reset');
  });

  test('a campaign already under way keeps its own count when old notes push the number up', () => {
    writeKinds({ coverage: { waves: 2 } });
    note(6, '# Old campaign\n');
    const { wave, waves_at_reset } = next();
    expect(wave).toBe(7);
    expect(wave - waves_at_reset).toBe(3);
  });

  test('the number goes on from the ledger when the notes are gone, over several campaigns', () => {
    writeKinds({ coverage: { waves: 5, waves_at_reset: 3 } });
    expect(next()).toEqual({ wave: 6, waves_at_reset: 3 });
    expect(reset()).toBe('hunt state reset: coverage');
    expect(coverage()).toMatchObject({ waves: 5, waves_at_reset: 5 });
    expect(next()).toEqual({ wave: 6, waves_at_reset: 5 });
  });

  test('a kind that never ran starts at 1, also without a ledger or a plans directory', () => {
    writeKinds({});
    expect(next()).toEqual({ wave: 1, waves_at_reset: 0 });
    fs.rmSync(ledgerPath());
    fs.rmSync(path.join(dir, 'plans'), { recursive: true });
    expect(next()).toEqual({ wave: 1, waves_at_reset: 0 });
  });

  test('refuses an unreadable ledger with exit 1 and a wrong call with exit 2', () => {
    fs.writeFileSync(ledgerPath(), '{');
    const bad = run('hunt-wave.ts', ['--campaign-dir', dir, '--kind', 'coverage']);
    expect(bad).toMatchObject({ code: 1, stdout: '' });
    expect(bad.stderr).toContain('hunt-wave:');
    expect(run('hunt-wave.ts', ['--campaign-dir', dir]).code).toBe(2);
    expect(run('hunt-wave.ts', ['--campaign-dir', dir, '--kind', '../x']).code).toBe(2);
  });
});
