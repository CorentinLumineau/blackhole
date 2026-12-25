import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { templatesDir } from './paths.ts';
import {
  assembleStatusDashboard,
  STATUS_DASHBOARD_PARTS,
  STATUS_DASHBOARD_SRC_SUBDIR,
  syncStatusDashboardTemplate,
} from './status-dashboard.ts';
import { copyTemplatesDir } from './trees.ts';
import { missingBundledTemplateErrors } from './bundled-templates.ts';

const DASHBOARD_DIR = path.join(templatesDir, 'status-dashboard');
const DASHBOARD_SRC_DIR = path.join(DASHBOARD_DIR, STATUS_DASHBOARD_SRC_SUBDIR);

describe('assembleStatusDashboard', () => {
  test('assembles deterministically and matches committed templates/status-dashboard/index.html', () => {
    const first = assembleStatusDashboard(DASHBOARD_SRC_DIR);
    const second = assembleStatusDashboard(DASHBOARD_SRC_DIR);
    expect(first).toBe(second);

    const committed = fs.readFileSync(path.join(DASHBOARD_DIR, 'index.html'), 'utf-8');
    expect(first).toBe(committed);
  });

  test('fails with a clear error when any required source part is missing', () => {
    for (const missingPart of STATUS_DASHBOARD_PARTS) {
      withTempDir('status-dash-missing-', (dir) => {
        for (const part of STATUS_DASHBOARD_PARTS) {
          if (part === missingPart) continue;
          fs.writeFileSync(path.join(dir, part), `/* ${part} */\n`, 'utf-8');
        }
        expect(() => assembleStatusDashboard(dir)).toThrow(`missing source part ${path.join(dir, missingPart)}`);
      });
    }
  });

  test('syncStatusDashboardTemplate writes index.html and is idempotent', () => {
    withTempDir('status-dash-sync-', (dir) => {
      const srcDir = path.join(dir, STATUS_DASHBOARD_SRC_SUBDIR);
      fs.cpSync(DASHBOARD_SRC_DIR, srcDir, { recursive: true });
      const first = syncStatusDashboardTemplate(dir);
      const second = syncStatusDashboardTemplate(dir);
      expect(first).toBe(second);
      expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf-8')).toBe(first);
    });
  });

  test('normalizes CRLF line endings cleanly and preserves empty lines without trailing spaces', () => {
    withTempDir('status-dash-crlf-', (dir) => {
      fs.writeFileSync(path.join(dir, 'meta.html'), '<meta name="dash-one-writer">\r\n<meta name="bh-template-version" content="15">\r\n');
      fs.writeFileSync(path.join(dir, 'styles.css'), '.a { color: inherit; }\r\n\r\n.b { margin: 0; }\r\n');
      fs.writeFileSync(path.join(dir, 'markup.html'), '<div class="cd"></div>\r\n');
      fs.writeFileSync(path.join(dir, 'loaders.js'), '// loaders\r\n');
      fs.writeFileSync(path.join(dir, 'logic.js'), 'function a() {}\r\n\r\nfunction b() {}\r\n');
      fs.writeFileSync(path.join(dir, 'render.js'), '// render\r\n');
      fs.writeFileSync(path.join(dir, 'decisions-panel.js'), '// decisions\r\n');

      const out = assembleStatusDashboard(dir);
      expect(out).not.toContain('\r');
      expect(out).not.toMatch(/ +$/m);
      expect(out).toContain('<style>\n  .a { color: inherit; }\n\n  .b { margin: 0; }\n</style>');
      expect(out).toContain('<script>\n  // loaders\n\n  function a() {}\n\n  function b() {}\n\n  // render\n\n  // decisions\n</script>\n');
    });
  });
});

describe('status-dashboard bundle isolation', () => {
  test('copyTemplatesDir ships only assembled index.html and excludes authoring src/ parts', () => {
    withTempDir('status-dash-bundle-', (destRoot) => {
      copyTemplatesDir(destRoot);
      const bundledDir = path.join(destRoot, 'templates', 'status-dashboard');
      expect(fs.readdirSync(bundledDir)).toEqual(['index.html']);
      expect(fs.existsSync(path.join(bundledDir, STATUS_DASHBOARD_SRC_SUBDIR))).toBe(false);
      expect(fs.readFileSync(path.join(bundledDir, 'index.html'), 'utf-8')).toBe(
        assembleStatusDashboard(DASHBOARD_SRC_DIR),
      );
      expect(missingBundledTemplateErrors(destRoot, 'Test bundle', path.resolve(templatesDir, '..'))).toEqual([]);
    });
  });
});
