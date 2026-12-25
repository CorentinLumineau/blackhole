import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkDocIndexContent } from './generate-doc-index.ts';
import { MERCURE_CONTRACT_RELATIVE_PATH, defaultMercureContractPaths } from './lib/doc-contract.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');

// Spawns the CLI against the live tree, so only the read-only `--check` mode is ever run here.
describe('generate-doc-index --check — own-tree contract resolution', () => {
  test('an installed mercure contract does not change the archive rule', () => {
    withTempDir('generate-doc-index-mercure', (configDir) => {
      const contract = path.join(configDir, 'mercure', MERCURE_CONTRACT_RELATIVE_PATH);
      fs.mkdirSync(path.dirname(contract), { recursive: true });
      fs.writeFileSync(contract, JSON.stringify({ schema_version: 1, archive: { segment: 'plans', legacy_prefixes: [] } }));
      fs.mkdirSync(path.join(configDir, 'plugins'));
      const installed = { plugins: { 'mercure@mercure': [{ installPath: path.join(configDir, 'mercure'), version: '1.0.0' }] } };
      fs.writeFileSync(path.join(configDir, 'plugins', 'installed_plugins.json'), JSON.stringify(installed));
      const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
      // Guards against a vacuous pass: the fixture must be where default resolution looks.
      expect(defaultMercureContractPaths(REPO_ROOT, env)).toContain(contract);

      const run = Bun.spawnSync([process.execPath, 'run', 'scripts/generate-doc-index.ts', '--check'], { cwd: REPO_ROOT, env });

      expect(run.stdout.toString()).toContain('generate-doc-index --check: OK');
      expect(run.exitCode).toBe(0);
    });
  });
});

describe('checkDocIndexContent — title block check (#3240)', () => {
  const ROW = '| audits/foo.md | An audit doc | audit | current | on release |';
  const BLACKHOLE_HEADER =
    '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|';

  test('passes on a blackhole-generated index with a title block', () => {
    expect(checkDocIndexContent(`# Documentation Index\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
  });

  test('fails on a blackhole-generated index without a title line', () => {
    expect(checkDocIndexContent(`${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({
      ok: false,
      reason: 'missing-title',
    });
  });

  test('fails on a blackhole-generated index whose heading has no blank line', () => {
    expect(checkDocIndexContent(`# Documentation Index\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({
      ok: false,
      reason: 'missing-title',
    });
  });

  test('leaves a foreign index without a title line alone', () => {
    const foreignHeader = '| Path | Summary | Type | Status | Review trigger |\n|------|---------|------|--------|----------------|';
    expect(checkDocIndexContent(`${foreignHeader}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`Hand-written intro.\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`# Docs\n## Subtitle\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`\n# Custom Index\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`#tag intro\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
  });

  test('fails with row-mismatch on a double-header corrupted index', () => {
    const corrupted = `${BLACKHOLE_HEADER}\n${BLACKHOLE_HEADER}\n${ROW}\n`;
    expect(checkDocIndexContent(corrupted, ROW)).toMatchObject({ ok: false, reason: 'row-mismatch' });
  });
});
