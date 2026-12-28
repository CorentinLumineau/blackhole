import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  BUILD_INPUTS,
  DEFAULT_PLUGIN_REL,
  assertPluginBuilt,
  buildReviewerPrompt,
  listAllRecordableFixtures,
  verifyOAuthAvailable,
} from './record-preflight.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

describe('record-preflight', () => {
  it('exports BUILD_INPUTS and DEFAULT_PLUGIN_REL', () => {
    expect(BUILD_INPUTS).toContain('src');
    expect(BUILD_INPUTS).toContain('scripts');
    expect(DEFAULT_PLUGIN_REL).toBe(path.join('plugins', 'blackhole-claude'));
  });

  it('accepts CLAUDE_CODE_OAUTH_TOKEN in verifyOAuthAvailable and throws EvalInfraError when missing', () => {
    expect(() => verifyOAuthAvailable({ CLAUDE_CODE_OAUTH_TOKEN: 'tok-123' })).not.toThrow();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-oauth-preflight-'));
    try {
      expect(() =>
        verifyOAuthAvailable({ PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'none') }),
      ).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'auth' }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists worker, incident, and clean fixtures in sorted order and ignores directories without marker files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-list-fixtures-'));
    try {
      writeFile(dir, 'workers/w-beta/fixture.json', '{}');
      writeFile(dir, 'workers/w-alpha/fixture.json', '{}');
      writeFile(dir, 'workers/w-incomplete/README.md', 'no fixture.json');
      writeFile(dir, 'incidents/inc-1/meta.json', '{}');
      writeFile(dir, 'clean/cln-1/meta.json', '{}');

      const found = listAllRecordableFixtures(dir);
      expect(found.map((f) => ({ id: f.id, kind: f.kind }))).toEqual([
        { id: 'w-alpha', kind: 'worker' },
        { id: 'w-beta', kind: 'worker' },
        { id: 'inc-1', kind: 'reviewer' },
        { id: 'cln-1', kind: 'reviewer' },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds reviewer prompt including optional context.md and diff.patch blocks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-rev-prompt-'));
    try {
      const emptyPrompt = buildReviewerPrompt(dir);
      expect(emptyPrompt).toContain('ReviewerInput JSON');
      expect(emptyPrompt).not.toContain('<PLAN_CONTEXT>');
      expect(emptyPrompt).not.toContain('<DIFF>');

      writeFile(dir, 'context.md', 'Plan details');
      writeFile(dir, 'diff.patch', '+const a = 1;');
      const fullPrompt = buildReviewerPrompt(dir);
      expect(fullPrompt).toContain('<PLAN_CONTEXT>\nPlan details\n</PLAN_CONTEXT>');
      expect(fullPrompt).toContain('<DIFF>\n+const a = 1;\n</DIFF>');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('assertPluginBuilt is a no-op when scripts/build.ts is absent and detects stale builds when present', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-build-preflight-'));
    try {
      const pluginDir = path.join(dir, DEFAULT_PLUGIN_REL);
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
