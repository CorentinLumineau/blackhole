import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hermeticEnv } from './lib/campaign-status/test-host-env.ts';

// What a mode really loads: a preload hook logs each TypeScript module the spawned CLI resolves, so
// a lazy import that every mode still awaits is caught as well as a static one.

const root = path.resolve(import.meta.dir, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-startup-modules-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const PROBE = path.join(dir, 'probe.ts');
fs.writeFileSync(
  PROBE,
  `import { plugin } from 'bun';
import * as fs from 'fs';
plugin({ name: 'module-log', setup(build) {
  build.onLoad({ filter: /\\.ts$/ }, ({ path }) => {
    fs.appendFileSync(process.env.MODULE_LOG as string, path + '\\n');
    return { contents: fs.readFileSync(path, 'utf-8'), loader: 'ts' };
  });
} });
`,
);

const campaign = path.join(dir, '.blackhole');
fs.cpSync(path.join(root, 'fixtures/campaign-status/full'), campaign, { recursive: true });

let runs = 0;
/** The modules one start of `scripts/<script>` loads, relative to `scripts/`. */
function modulesLoadedBy(script: string, ...args: string[]): string[] {
  const log = path.join(dir, `modules-${runs++}.log`);
  fs.writeFileSync(log, '');
  Bun.spawnSync({
    cmd: ['bun', '--preload', PROBE, path.join(root, 'scripts', script), ...args],
    cwd: dir,
    env: hermeticEnv({ ceilingDir: dir, overrides: { MODULE_LOG: log } }),
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const loaded = fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean);
  return loaded.map((file) => path.relative(path.join(root, 'scripts'), file).split(path.sep).join('/'));
}

const REPORT = 'lib/campaign-status/report.ts';
const DASHBOARD = 'lib/campaign-status/dashboard.ts';
const HTML = 'lib/campaign-status/html.ts';
const LAUNCH = 'lib/campaign-status/launch-summary.ts';
const FORGE_ADAPTER = 'lib/forge-adapter/github.ts';
const CLAIM = 'claim.ts';

describe('a mode loads only the modules it needs', () => {
  test.each([
    ['target', ['target']],
    ['activity', ['activity']],
    ['usage-caps', ['usage-caps', '--enabled', 'true']],
    ['release-contract', ['release-contract', '--answer', 'keep']],
    ['--stale-check', ['--stale-check']],
    ['config-summary', ['config-summary']],
  ])('campaign-status %s builds no report', (_mode, args) => {
    const loaded = modulesLoadedBy('campaign-status.ts', ...args);
    expect(loaded).toContain('lib/argv-flags.ts');
    for (const heavy of [REPORT, DASHBOARD, HTML, LAUNCH, FORGE_ADAPTER, CLAIM]) expect(loaded).not.toContain(heavy);
  });

  test('campaign-status --json --no-gh loads the report, but no page, launch gate or forge', () => {
    const loaded = modulesLoadedBy('campaign-status.ts', '--json', '--no-gh');
    expect(loaded).toContain(REPORT);
    for (const heavy of [HTML, LAUNCH, FORGE_ADAPTER, CLAIM]) expect(loaded).not.toContain(heavy);
  });

  test('campaign-status --html loads the page, and --summary the launch gate', () => {
    expect(modulesLoadedBy('campaign-status.ts', '--html', '--no-gh')).toContain(HTML);
    expect(modulesLoadedBy('campaign-status.ts', '--summary', '--no-gh')).toContain(LAUNCH);
  });

  test('wave-plan loads no forge and no claim code, and check-batch no budget', () => {
    const plan = modulesLoadedBy('wave-plan.ts', 'plan');
    const checkBatch = modulesLoadedBy('wave-plan.ts', 'check-batch', '1');
    for (const loaded of [plan, checkBatch]) {
      expect(loaded).toContain('lib/pareto-order.ts');
      for (const heavy of [FORGE_ADAPTER, CLAIM]) expect(loaded).not.toContain(heavy);
    }
    expect(plan).toContain('lib/campaign-status/budget.ts');
    expect(checkBatch).not.toContain('lib/campaign-status/budget.ts');
  });

  test('forge-sync loads the forge adapter, but not the claim CLI or the native stack writer', () => {
    const loaded = modulesLoadedBy('forge-sync.ts', '--no-such-flag');
    expect(loaded).toContain(FORGE_ADAPTER);
    for (const heavy of [CLAIM, 'lib/native-stack.ts']) expect(loaded).not.toContain(heavy);
  });
});
