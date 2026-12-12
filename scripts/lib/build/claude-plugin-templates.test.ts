import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  rewriteBundledTemplatePaths,
  unrewrittenTemplatePathErrors,
} from './claude-plugin-runtime.ts';
import { CLAUDE_PLUGIN_ROOT_TOKEN } from './paths.ts';

describe('rewriteBundledTemplatePaths', () => {
  test('rewrites bare companion-files and status-dashboard paths and leaves templates/hooks/ untouched', () => {
    const input = [
      'Read `templates/companion-files/{name}.template` and `templates/status-dashboard/index.html`.',
      'Dir: `templates/companion-files/`.',
      'Link: [templates/companion-files/README.md](../../templates/companion-files/README.md).',
      'Unbundled: `templates/hooks/subagent-stop-validate.json`.',
    ].join('\n');

    const out = rewriteBundledTemplatePaths(input, CLAUDE_PLUGIN_ROOT_TOKEN);
    expect(out).toContain('`${CLAUDE_PLUGIN_ROOT}/templates/companion-files/{name}.template`');
    expect(out).toContain('`${CLAUDE_PLUGIN_ROOT}/templates/status-dashboard/index.html`');
    expect(out).toContain('`${CLAUDE_PLUGIN_ROOT}/templates/companion-files/`');
    expect(out).toContain('[${CLAUDE_PLUGIN_ROOT}/templates/companion-files/README.md](../../templates/companion-files/README.md)');
    expect(out).toContain('`templates/hooks/subagent-stop-validate.json`');
    expect(out).not.toContain('${CLAUDE_PLUGIN_ROOT}/templates/hooks/');
  });

  test('is idempotent and does not double-prefix already-prefixed paths', () => {
    const once = rewriteBundledTemplatePaths(
      'See `templates/companion-files/README.md` and `${CLAUDE_PLUGIN_ROOT}/templates/status-dashboard/index.html`.',
      CLAUDE_PLUGIN_ROOT_TOKEN,
    );
    expect(rewriteBundledTemplatePaths(once, CLAUDE_PLUGIN_ROOT_TOKEN)).toBe(once);
  });
});

describe('unrewrittenTemplatePathErrors', () => {
  test('flags bare bundled template paths and passes after rewrite or for templates/hooks/', () => {
    withTempDir('claude-template-errors', (dir) => {
      const file = path.join(dir, 'doc.md');
      fs.writeFileSync(
        file,
        'Use `templates/companion-files/ARCHITECTURE.md.template`, `templates/status-dashboard/index.html`, and `templates/hooks/README.md`.\n',
        'utf-8',
      );
      expect(unrewrittenTemplatePathErrors(dir)).toEqual([
        'Claude bundle: doc.md:1 cites bare templates/companion-files/ARCHITECTURE.md.template',
        'Claude bundle: doc.md:1 cites bare templates/status-dashboard/index.html',
      ]);

      const rewritten = rewriteBundledTemplatePaths(fs.readFileSync(file, 'utf-8'), CLAUDE_PLUGIN_ROOT_TOKEN);
      fs.writeFileSync(file, rewritten, 'utf-8');
      expect(unrewrittenTemplatePathErrors(dir)).toEqual([]);
    });
  });

  test('scans .mdc and .yaml files as well as .md files', () => {
    withTempDir('bundled-template-exts', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'doc-governance.mdc'),
        'Template: `templates/companion-files/journeys.md.template`.\n',
        'utf-8',
      );
      fs.writeFileSync(
        path.join(dir, 'coordinator.yaml'),
        'instructions: |\n  Read `templates/status-dashboard/index.html`.\n',
        'utf-8',
      );
      const errors = unrewrittenTemplatePathErrors(dir, 'Test bundle');
      expect(errors).toEqual([
        'Test bundle: coordinator.yaml:2 cites bare templates/status-dashboard/index.html',
        'Test bundle: doc-governance.mdc:1 cites bare templates/companion-files/journeys.md.template',
      ]);
    });
  });

  test('returns errors in deterministic lexicographical path order across filesystems', () => {
    withTempDir('bundled-template-order', (dir) => {
      for (const name of ['z.yaml', 'a.mdc', 'm.md', 'b.yaml', 'c.mdc']) {
        fs.writeFileSync(
          path.join(dir, name),
          'Read `templates/status-dashboard/index.html`.\n',
          'utf-8',
        );
      }
      expect(unrewrittenTemplatePathErrors(dir, 'Test bundle')).toEqual([
        'Test bundle: a.mdc:1 cites bare templates/status-dashboard/index.html',
        'Test bundle: b.yaml:1 cites bare templates/status-dashboard/index.html',
        'Test bundle: c.mdc:1 cites bare templates/status-dashboard/index.html',
        'Test bundle: m.md:1 cites bare templates/status-dashboard/index.html',
        'Test bundle: z.yaml:1 cites bare templates/status-dashboard/index.html',
      ]);
    });
  });
});
