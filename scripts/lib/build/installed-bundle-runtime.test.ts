import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runGit, withTempDir } from '../test-fixtures.ts';
import { buildAntigravity, buildClaude, buildCursor, runInConsumer } from './installed-bundle-fixtures.ts';
import { pluginUpdateStep } from '../plugin-update.ts';

// What a bundled script reports or prints when it runs from an install.

describe('plugin update signal', () => {
  const signalFrom = (bundle: string, tmp: string) => {
    const origin = path.join(tmp, 'origin');
    fs.mkdirSync(origin);
    runGit(origin, ['init', '-q']);
    runGit(origin, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'x']);
    runGit(origin, ['tag', 'v99.0.0']);
    return runInConsumer(path.join(tmp, 'consumer'), [path.join(bundle, 'scripts', 'plugin-update-signal.ts'), '--remote', origin]).stdout.trim();
  };

  test('#3020 an Antigravity bundle reports the update and says how to take it', () => {
    withTempDir('bh-bundle-update', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildAntigravity(bundle);
      const out = signalFrom(bundle, tmp);
      expect(out).toContain('update available: 1.0.0 -> 99.0.0; run git pull');
      expect(out).not.toContain('/plugin update');
    });
  });

  test('#3020 a Cursor bundle is told to copy again, a skills.sh install to re-add', () => {
    for (const [dir, expected] of [['.cursor', 'README § Cursor'], [path.join('skills', 'blackhole'), 'npx skills add']] as const) {
      withTempDir('bh-bundle-update-host', (tmp) => {
        const bundle = path.join(tmp, dir);
        buildCursor(bundle);
        fs.writeFileSync(path.join(bundle, 'package.json'), JSON.stringify({ version: '1.0.0' }));
        expect(signalFrom(bundle, tmp)).toContain(expected);
      });
    }
  });

  test('#3020 a global skills.sh install is re-added with -g, a project one without', () => {
    withTempDir('bh-bundle-update-global', (tmp) => {
      const install = path.join(tmp, '.agents', 'skills', 'blackhole');
      expect(pluginUpdateStep(install, tmp)).toEndWith('--skill blackhole -y -g');
      expect(pluginUpdateStep(path.join(tmp, 'proj', '.agents', 'skills', 'blackhole'), tmp)).toEndWith('--skill blackhole -y');
    });
  });

  test('#3020 the Antigravity step covers a copied install', () => {
    withTempDir('bh-bundle-update-copy', (tmp) => {
      fs.writeFileSync(path.join(tmp, 'plugin.json'), '{}');
      expect(pluginUpdateStep(tmp)).toContain('copy plugins/blackhole again');
    });
  });

  test('#3020 an unreadable running version is `unknown`, not `current`', () => {
    withTempDir('bh-bundle-update-unknown', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildCursor(bundle);
      expect(signalFrom(bundle, tmp)).toStartWith('plugin_update=unknown running=unknown');
    });
  });
});

describe('printed follow-up commands', () => {
  test('#3020 the stale-check refresh command names a script that exists in the bundle', () => {
    withTempDir('bh-bundle-printed', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildClaude(bundle);
      const consumer = path.join(tmp, 'consumer');
      fs.mkdirSync(path.join(consumer, '.blackhole'), { recursive: true });
      const r = runInConsumer(consumer, [path.join(bundle, 'scripts', 'campaign-status.ts'), '--stale-check']);
      const script = /Refresh: bun run "([^"]+)"/.exec(r.stdout)?.[1] ?? r.stdout;
      expect(script).toBe(path.join(fs.realpathSync(bundle), 'scripts', 'campaign-status.ts'));
    });
  });

  test('#3020 status page data holds no path to the bundled scripts', () => {
    withTempDir('bh-bundle-page', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildClaude(bundle);
      const consumer = path.join(tmp, 'consumer');
      fs.mkdirSync(path.join(consumer, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(consumer, '.blackhole', 'queue.json'), JSON.stringify({ issues: {} }));
      fs.writeFileSync(path.join(consumer, '.blackhole', 'config.json'), JSON.stringify({ repo: 'o/r' }));
      fs.writeFileSync(path.join(consumer, '.blackhole', 'findings-ledger.json'), JSON.stringify({ findings: [] }));
      const out = path.join(tmp, 'data');
      const r = runInConsumer(consumer, [path.join(bundle, 'scripts', 'campaign-status.ts'), '--data', out, '--no-gh']);
      expect(r.status).toBe(0);
      const data = fs.readdirSync(out, { recursive: true, encoding: 'utf-8' })
        .filter((f) => fs.statSync(path.join(out, f)).isFile())
        .map((f) => fs.readFileSync(path.join(out, f), 'utf-8'))
        .join('');
      expect(data).toContain('run-context.ts');
      expect(data).not.toContain(path.join(fs.realpathSync(bundle), 'scripts'));
    });
  });

  test('#3020 no shipped script prints a repo-relative command for the agent to run', () => {
    withTempDir('bh-bundle-printed-scan', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildClaude(bundle);
      const offenders: string[] = [];
      for (const rel of ['lib/campaign-status/stale-check.ts', 'stack-check.ts', 'lib/pr-dependencies.ts']) {
        const printed = fs.readFileSync(path.join(bundle, 'scripts', rel), 'utf-8')
          .split('\n').filter((l) => /bun (run )?scripts\//.test(l) && !/^\s*(\/\/|\*|\/\*)|Usage:|usage:|^\s*'\s+bun/.test(l));
        offenders.push(...printed.map((l) => `${rel}: ${l.trim().slice(0, 60)}`));
      }
      expect(offenders).toEqual([]);
    });
  });
});
