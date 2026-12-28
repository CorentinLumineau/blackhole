import * as fs from 'fs';
import * as path from 'path';
import { templatesDir } from './paths.ts';

/** Authoring source directory relative to `templates/status-dashboard/`. Never shipped in plugin bundles. */
export const STATUS_DASHBOARD_SRC_SUBDIR = 'src';

/** Ordered authoring parts assembled into the self-contained `templates/status-dashboard/index.html`. */
export const STATUS_DASHBOARD_PARTS = [
  'meta.html',
  'styles.css',
  'markup.html',
  'loaders.js',
  'logic.js',
  'render.js',
  'decisions-panel.js',
] as const;

const SCRIPT_PARTS = ['loaders.js', 'logic.js', 'render.js', 'decisions-panel.js'] as const;

const indentBlock = (text: string, prefix = '  '): string =>
  text
    .replace(/\r\n/g, '\n')
    .trimEnd()
    .split('\n')
    .map((line) => (line.length > 0 ? `${prefix}${line}` : ''))
    .join('\n');

/** Text of one authoring part, with LF line ends and without trailing blank space; `caller` opens the error for a missing part. */
export const readPart = (srcDir: string, file: string, caller = 'assembleStatusDashboard'): string => {
  const abs = path.join(srcDir, file);
  if (!fs.existsSync(abs)) {
    throw new Error(`${caller}: missing source part ${abs}`);
  }
  return fs.readFileSync(abs, 'utf-8').replace(/\r\n/g, '\n').trimEnd();
};

/** Assembles the single self-contained `dash-one-writer` HTML template from modular source parts in `srcDir`. */
export const assembleStatusDashboard = (
  srcDir: string = path.join(templatesDir, 'status-dashboard', STATUS_DASHBOARD_SRC_SUBDIR),
): string => {
  const meta = readPart(srcDir, 'meta.html');
  const styles = indentBlock(readPart(srcDir, 'styles.css'));
  const markup = readPart(srcDir, 'markup.html');
  const script = SCRIPT_PARTS.map((file) => indentBlock(readPart(srcDir, file))).join('\n\n');

  return [
    meta,
    '<style>',
    styles,
    '</style>',
    '',
    markup,
    '',
    '<script>',
    script,
    '</script>',
    '',
  ].join('\n');
};

/** Writes the assembled `index.html` into `dashboardDir` from `<dashboardDir>/src/`. */
export const syncStatusDashboardTemplate = (
  dashboardDir: string = path.join(templatesDir, 'status-dashboard'),
): string => {
  const assembled = assembleStatusDashboard(path.join(dashboardDir, STATUS_DASHBOARD_SRC_SUBDIR));
  fs.mkdirSync(dashboardDir, { recursive: true });
  fs.writeFileSync(path.join(dashboardDir, 'index.html'), assembled, 'utf-8');
  return assembled;
};
