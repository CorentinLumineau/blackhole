import { read, type CheckResult } from './check-utils.ts';
import { parseConfigTemplateKeys } from './config-registration.check.ts';
import { budgetRows, NOT_PROBED } from '../lib/campaign-status/budget.ts';
import { renderStatusHtml } from '../lib/campaign-status/html.ts';
import { LAUNCH_ROW_CLAIMS, LAUNCH_ROW_LABELS } from '../lib/campaign-status/launch-config-rows.ts';
import type { LaunchRowKey } from '../lib/campaign-status/types.ts';
import { buildConfigRows } from '../lib/campaign-status/overview.ts';
import { buildStatusReport } from '../lib/campaign-status/report.ts';
import { RUN_ROW_KEYS } from '../lib/campaign-status/run-state.ts';

// V-CONFIG-03: every top-level block registered in config-template.md's field table declares,
// in its `## Status page coverage` table, the static `--html` status-page section that shows it —
// or `none` with a reason. A run feature that adds config cannot ship invisible on the status page:
// removing a row, naming an unknown section, a row the section does not emit, or a section
// `scripts/lib/campaign-status/html.ts` does not render all fail verify. A sub-block
// (`usage_budget.coordination`) may add its own row when another section shows it; the top-level
// block still needs its own. The Launch summary column holds the same promise for the launch gate
// (`launch-config-rows.ts`), so no new block reaches a run without the owner seeing it first.

export const COVERAGE_HEADING = '## Status page coverage';
const NONE = 'none';

/** Sections rendered by `scripts/lib/campaign-status/html.ts` (`--html`), paired with the HTML marker each emits. */
export const STATUS_HTML_SECTION_MARKERS: Readonly<Record<string, string>> = {
  overview: 'class="overview"',
  moves: '<h2>Your move',
  blockers: '<h2>Blocking the run',
  board: '<h2>Stage board',
  streams: '<h2>Workstreams',
  scope: '<h2>Scope',
  config: '<h2>Config',
  decisions: '<section id="decisions">',
  links: 'class="links"',
  budget: '<h2>Usage budget',
  run: '<h2>Run',
  pending: '<h2>Decisions waiting for you',
};

/** Valid section ids accepted in `config-template.md`'s Status page coverage table (derived from `STATUS_HTML_SECTION_MARKERS`). */
export const STATUS_PAGE_SECTIONS: readonly string[] = Object.keys(STATUS_HTML_SECTION_MARKERS);

export type CoverageRow = { block: string; section: string; rows: string[]; reason: string; launch: string[] };

const cell = (c: string | undefined): string => (c ?? '').trim().replace(/^`+|`+$/g, '').trim();

const list = (c: string | undefined): string[] => {
  const named = cell(c);
  return named && named !== '—' ? named.split(',').map((k) => k.trim()).filter(Boolean) : [];
};

/** The rows of the `| Block | Status page | Row | Reason | Launch summary |` table under `COVERAGE_HEADING`. */
export const parseCoverageTable = (doc: string): CoverageRow[] => {
  const lines = doc.split('\n');
  const start = lines.findIndex((l) => l.trimEnd() === COVERAGE_HEADING);
  if (start < 0) return [];
  const rows: CoverageRow[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    if (!line.startsWith('|') || /^\|[-| ]+\|$/.test(line.trim()) || /^\|\s*Block\s*\|/.test(line)) continue;
    const cols = line.split('|').slice(1, -1);
    rows.push({ block: cell(cols[0]), section: cell(cols[1]), rows: list(cols[2]), reason: cell(cols[3]), launch: list(cols[4]) });
  }
  return rows;
};

/** Top-level config blocks: the first segment of every registered field. */
export const registeredBlocks = (templateKeys: Set<string>): string[] => [...new Set([...templateKeys].map((k) => k.split('.')[0]))];

// A budget panel with every optional part present: its rows plus the not-probed ones are every key
// `budgetRows` can emit, read from the renderer itself rather than restated.
const FULL_BUDGET = {
  ...NOT_PROBED,
  probed: true,
  reason: null,
  age_seconds: 60,
  five_hour_pct: 10,
  five_hour_resets_at: '2026-01-01T00:00:00.000Z',
  weekly_pct: 20,
  resets_at: '2026-01-02T00:00:00.000Z',
  workers_allowed: 2,
  verdict: 'GO' as const,
  forecast: { pct_per_hour: 1, reaches: [{ pct: 80, at: null }] },
  source: 'rate-limit-cache' as const,
  windows: ['five_hour' as const, 'seven_day' as const],
  target_at_reset: 70,
};

/** Row keys of the key/value sections, so a declared row can be checked against what the renderer emits. */
export const PANEL_ROW_KEYS: Record<string, readonly string[]> = {
  config: buildConfigRows({}, null).map((r) => r.key),
  run: RUN_ROW_KEYS,
  budget: [...new Set([...budgetRows(NOT_PROBED), ...budgetRows(FULL_BUDGET)].map((r) => r.key))],
};

/** Sections present in a rendered `--html` page. */
export const htmlSections = (renderedHtml: string): Set<string> =>
  new Set(Object.entries(STATUS_HTML_SECTION_MARKERS).filter(([, marker]) => renderedHtml.includes(marker)).map(([id]) => id));

/** Renders a minimal sample status page with `renderStatusHtml` so `checkStatusCoverage` tests the live `--html` renderer. */
export const renderSampleStatusHtml = (): string =>
  renderStatusHtml(
    buildStatusReport({
      config: { repo: 'owner/repo' },
      queue: { issues: {} },
      ledger: { findings: [] },
      checkpoint: {},
      forge: { openIssues: 0, openPrs: 0, ok: false, error: 'skipped' },
      paceLine: null,
      hostNotes: [],
      generatedAt: '2026-01-01T00:00:00.000Z',
    }),
  );

const rowGaps = (r: CoverageRow, drawn: Set<string>): string[] => {
  if (r.section === NONE) return r.reason ? [] : [`${r.block}: status page none needs a reason`];
  if (!STATUS_PAGE_SECTIONS.includes(r.section)) return [`${r.block}: "${r.section}" is not a status page section (STATUS_PAGE_SECTIONS)`];
  const gaps: string[] = [];
  if (!drawn.has(r.section)) gaps.push(`${r.block}: section "${r.section}" is not rendered by scripts/lib/campaign-status/html.ts`);
  const keys = PANEL_ROW_KEYS[r.section];
  for (const row of keys ? r.rows : []) {
    if (!keys!.includes(row)) gaps.push(`${r.block}: "${row}" is not a row of the ${r.section} section (${keys!.join(', ')})`);
  }
  return gaps;
};

const OTHER_CONFIG = LAUNCH_ROW_LABELS.other_config;
const LABEL_KEYS = new Map(Object.entries(LAUNCH_ROW_LABELS).map(([key, label]) => [label, key as LaunchRowKey]));

/** Whether a launch row's claims cover a top-level block (whole or keyed), or a `block.key` sub-block (whole, or keyed with that key). */
const rowClaims = (row: LaunchRowKey, block: string): boolean => {
  const [top, key] = block.split('.');
  return LAUNCH_ROW_CLAIMS[row].some((c) => (typeof c === 'string' ? c === top : c.block === top && (key === undefined || c.keys.includes(key))));
};
const claimingLabels = (block: string): string[] =>
  (Object.keys(LAUNCH_ROW_CLAIMS) as LaunchRowKey[]).filter((k) => rowClaims(k, block)).map((k) => LAUNCH_ROW_LABELS[k]);

/** The launch summary leg: the Launch summary cell names exactly the rows whose claims cover the block, or Other config. A sub-block may use —. */
const launchGaps = (r: CoverageRow): string[] => {
  const top = !r.block.includes('.');
  if (!r.launch.length) return top ? [`${r.block}: declares no launch summary row or Other config (${COVERAGE_HEADING})`] : [];
  const claimed = claimingLabels(r.block);
  const gaps: string[] = [];
  for (const label of new Set(r.launch.filter((l, i) => r.launch.indexOf(l) !== i))) {
    gaps.push(`${r.block}: "${label}" is named twice in its Launch summary cell`);
  }
  for (const label of new Set(r.launch)) {
    const key = LABEL_KEYS.get(label);
    if (key === undefined) gaps.push(`${r.block}: "${label}" is not a launch summary row (LAUNCH_ROW_LABELS)`);
    else if (label === OTHER_CONFIG) {
      if (claimed.length) gaps.push(`${r.block}: Other config, but the ${claimed.join(', ')} row shows it (LAUNCH_ROW_CLAIMS)`);
    } else if (!rowClaims(key, r.block)) gaps.push(`${r.block}: the ${label} row does not claim it (LAUNCH_ROW_CLAIMS)`);
  }
  for (const label of top ? claimed : []) {
    if (!r.launch.includes(label)) gaps.push(`${r.block}: claimed by the ${label} row (LAUNCH_ROW_CLAIMS) but its Launch summary cell does not name it`);
  }
  return gaps;
};

const isRegistered = (block: string, keys: Set<string>): boolean => [...keys].some((k) => k === block || k.startsWith(`${block}.`));

export const findStatusCoverageGaps = (configTemplate: string, renderedHtml: string): string[] => {
  const templateKeys = parseConfigTemplateKeys(configTemplate);
  const blocks = registeredBlocks(templateKeys);
  const rows = parseCoverageTable(configTemplate);
  const drawn = htmlSections(renderedHtml);
  const gaps: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.block)) gaps.push(`${r.block}: listed twice in ${COVERAGE_HEADING}`);
    seen.add(r.block);
    if (!isRegistered(r.block, templateKeys)) gaps.push(`${r.block}: listed in ${COVERAGE_HEADING} but registered in no field row`);
    gaps.push(...rowGaps(r, drawn), ...launchGaps(r));
  }
  for (const b of blocks) if (!seen.has(b)) gaps.push(`${b}: registered in config-template.md but declares no status section or none (${COVERAGE_HEADING})`);
  return gaps;
};

export const checkStatusCoverage = (): CheckResult => {
  const gaps = findStatusCoverageGaps(read('src/references/config-template.md'), renderSampleStatusHtml());
  return gaps.length ? { id: 'V-CONFIG-03', ok: false, detail: gaps.join('; ') } : { id: 'V-CONFIG-03', ok: true };
};

// Domain entrypoint: see agents.check.ts's runChecks doc comment for the shared contract.
export const runChecks = (): CheckResult[] => [checkStatusCoverage()];
