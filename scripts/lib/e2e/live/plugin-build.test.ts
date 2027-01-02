import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../../test-fixtures.ts';
import { BUILD_INPUTS, assertPluginBuilt } from './plugin-build.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

describe('plugin-build', () => {
  it('exports BUILD_INPUTS covering build sources', () => {
    expect(BUILD_INPUTS).toContain('src');
    expect(BUILD_INPUTS).toContain('scripts');
  });

  it('assertPluginBuilt is a no-op when scripts/build.ts is absent and detects stale builds when present', () => {
    withTempDir('bh-e2e-build-preflight-', (dir) => {
      const pluginDir = path.join(dir, 'plugins', 'blackhole-claude');
      expect(() => assertPluginBuilt(dir, pluginDir)).not.toThrow();

      writeFile(dir, 'src/agents/implementer.md', '# New\n');
      writeFile(
        dir,
        'scripts/build.ts',
        [
          "import * as fs from 'node:fs';",
          "import * as path from 'node:path';",
          "process.chdir(path.join(import.meta.dirname, '..'));",
          "fs.mkdirSync('plugins/blackhole-claude/agents', { recursive: true });",
          "fs.copyFileSync('src/agents/implementer.md', 'plugins/blackhole-claude/agents/implementer.md');",
        ].join('\n'),
      );
      writeFile(dir, 'plugins/blackhole-claude/agents/implementer.md', '# Old\n');

      expect(() => assertPluginBuilt(dir, pluginDir)).toThrow(/out of sync with src\//);

      writeFile(dir, 'plugins/blackhole-claude/agents/implementer.md', '# New\n');
      expect(() => assertPluginBuilt(dir, pluginDir)).not.toThrow();
    });
  });
});
