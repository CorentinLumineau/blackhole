import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { resetHuntKinds } from './hunt-reset.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const LAST = '2026-12-01T00:00:00.000Z';
const spent = () => ({ bands_done: ['src'], waves: 6, dry_waves: 3, exhausted: true, last_wave_at: LAST });
const fresh = { bands_done: [], waves: 6, waves_at_reset: 6, dry_waves: 0, exhausted: false, last_wave_at: LAST };

describe('resetHuntKinds', () => {
  test('reopens an exhausted enabled kind and keeps when its last wave ran', () => {
    const { ledger, reset } = resetHuntKinds({ hunt_state: { loop_counter: 4, kinds: { coverage: spent() } } }, ['coverage']);
    expect(reset).toEqual(['coverage']);
    expect(ledger.hunt_state).toEqual({ loop_counter: 4, kinds: { coverage: fresh } });
  });

  test('leaves a kind the config does not enable, and an enabled kind with no state, as they are', () => {
    const { ledger, reset } = resetHuntKinds({ hunt_state: { kinds: { bug: spent() } } }, ['coverage']);
    expect(reset).toEqual([]);
    expect(ledger.hunt_state).toEqual({ kinds: { bug: spent() } });
  });

  test('a config with no kinds list enables every kind', () => {
    expect(resetHuntKinds({ hunt_state: { kinds: { bug: spent(), docs: spent() } } }, null).reset).toEqual(['bug', 'docs']);
  });

  test('a kind is spent again only after a wave of the new campaign', () => {
    const once = resetHuntKinds({ hunt_state: { kinds: { bug: spent() } } }, null).ledger;
    expect(resetHuntKinds(once, null)).toEqual({ ledger: once, reset: [] });
    const { ledger, reset } = resetHuntKinds({ hunt_state: { kinds: { bug: { ...fresh, waves: 7 } } } }, null);
    expect(reset).toEqual(['bug']);
    expect(ledger.hunt_state).toEqual({ kinds: { bug: { ...fresh, waves: 7, waves_at_reset: 7 } } });
  });

  test('a kind already at its start, and a ledger with no hunt state, are not a change', () => {
    expect(resetHuntKinds({ hunt_state: { kinds: { bug: { bands_done: [], waves: 0, exhausted: false, last_wave_at: null } } } }, null).reset).toEqual([]);
    expect(resetHuntKinds({ findings: [] }, null)).toEqual({ ledger: { findings: [] }, reset: [] });
  });
});

describe('hunt-reset CLI', () => {
  let dir: string;
  const ledgerPath = () => path.join(dir, 'findings-ledger.json');
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const run = (args: string[] = ['--campaign-dir', dir]) => {
    const proc = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts/hunt-reset.ts'), ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    return { code: proc.exitCode, stdout: proc.stdout.toString().trim(), stderr: proc.stderr.toString() };
  };

  beforeEach(() => {
    dir = makeTempDir('hunt-reset');
    write('config.json', { kaizen: { enabled: true, kinds: ['coverage'] } });
    write('findings-ledger.json', {
      refreshed_at: 'x', next_id: 2, findings: [{ id: 'F-00001', status: 'open' }], next_routing_id: 1, routing_decisions: [],
      hunt_state: { kinds: { coverage: spent(), bug: spent() } },
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('resets the enabled kinds only, keeps the findings, and a second run writes nothing', () => {
    expect(run()).toMatchObject({ code: 0, stdout: 'hunt state reset: coverage' });
    const text = fs.readFileSync(ledgerPath(), 'utf-8');
    const ledger = JSON.parse(text);
    expect(ledger.hunt_state.kinds).toEqual({ coverage: fresh, bug: spent() });
    expect(ledger.findings).toHaveLength(1);
    expect(ledger.refreshed_at).not.toBe('x');
    expect(run()).toMatchObject({ code: 0, stdout: 'hunt state: nothing to reset' });
    expect(fs.readFileSync(ledgerPath(), 'utf-8')).toBe(text);
  });

  test('writes nothing while kaizen is off, or before the first ledger exists', () => {
    const before = fs.readFileSync(ledgerPath(), 'utf-8');
    write('config.json', { kaizen: { enabled: false, kinds: ['coverage'] } });
    expect(run()).toMatchObject({ code: 0, stdout: 'hunt state: nothing to reset' });
    expect(fs.readFileSync(ledgerPath(), 'utf-8')).toBe(before);
    write('config.json', { kaizen: { enabled: true } });
    fs.rmSync(ledgerPath());
    expect(run()).toMatchObject({ code: 0, stdout: 'hunt state: nothing to reset' });
    expect(fs.existsSync(ledgerPath())).toBe(false);
  });

  test('refuses an unreadable ledger with exit 1 and a missing directory with exit 2', () => {
    fs.writeFileSync(ledgerPath(), '{');
    const bad = run();
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('hunt-reset:');
    expect(fs.readFileSync(ledgerPath(), 'utf-8')).toBe('{');
    expect(run([]).code).toBe(2);
  });
});

describe('the playbooks reset a kind and never count a no-op wave as dry', () => {
  const phaseLoop = read('src/references/phase-loop.md');
  const section = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from) + from.length));

  test('the launch form resets the hunt state of a new campaign', () => {
    const form = read('src/agents/coordinator.md');
    const step6 = section(form, '\n6. Copy the committed template', '\n### ');
    expect(step6).toContain('scripts/hunt-reset.ts --campaign-dir .blackhole');
    expect(step6).toContain('condition 2');
    expect(section(phaseLoop, 'campaign?"', '## Improvement loop dispatch')).toContain('hunt-reset.ts');
  });

  test('the dry-wave counter skips a wave the hunter returned as degraded', () => {
    const counter = section(phaseLoop, '**Dry-wave counter.**', '### Stop conditions');
    expect(counter).toMatch(/`degraded: true`[^.]*unchanged/);
  });

  test('max_waves is compared at dispatch and never stored as exhausted, so a raised cap reopens the kind', () => {
    const stop = section(phaseLoop, '**`max_waves` reached (per-kind)**', '**3 consecutive dry waves');
    expect(stop).not.toMatch(/forces that kind `exhausted: true`/);
    expect(stop).toContain('never written as `exhausted`');
  });

  test('every count compared with max_waves, or multiplied by the issue cap, leaves out the earlier campaigns', () => {
    const compared = [phaseLoop, read('src/references/campaign-audit.md'), read('src/agents/coordinator.md')].join('\n').match(/[^\n]*(?:[<>]=? |\/ )`?kaizen\.max_waves[^\n]*/g) ?? [];
    expect(compared).toHaveLength(5);
    for (const line of compared) expect(line).toContain('waves - waves_at_reset');
    expect(read('src/references/campaign-audit.md')).toContain('`(waves - waves_at_reset) * 10`');
    expect(read('src/references/findings-ledger.md')).toContain('| `hunt_state.kinds.<kind>.waves_at_reset` |');
  });

  test('a wave takes its number from the script, and the watermark writes the two counts it printed', () => {
    const protocol = section(phaseLoop, '### 5-step wave protocol', '### Stop conditions');
    expect(section(protocol, '1. **Spawn.**', '2. **Dedup.**')).toContain('scripts/hunt-wave.ts --campaign-dir');
    expect(section(protocol, '5. **Keep the report', '- **Dry-wave counter.**')).toMatch(/`waves` to `wave` and `waves_at_reset`/);
    expect(protocol).not.toContain('increment `waves`');
  });
});
