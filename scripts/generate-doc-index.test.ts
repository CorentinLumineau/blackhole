import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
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
