import { readFileSync } from 'fs';
import { describe, expect, test } from 'bun:test';
import {
  COVERAGE_HEADING,
  findStatusCoverageGaps,
  parseCoverageTable,
  PANEL_ROW_KEYS,
  renderSampleStatusHtml,
  runChecks,
  STATUS_HTML_SECTION_MARKERS,
} from './checks/status-coverage.check.ts';

const FIELDS = [
  '| Field | Required | Description |',
  '|-------|----------|-------------|',
  '| `repo` | yes | owner/name |',
  '| `parallel_max` | no | workers |',
  '| `decisions.mode` | no | park or ask |',
  '| `scratchpad_dir` | no | worktree parent |',
  '',
  'Prose after the table.',
];

const COVERAGE = [
  COVERAGE_HEADING,
  '',
  '| Block | Status page | Row | Reason | Launch summary |',
  '|-------|-------------|-----|--------|----------------|',
  '| `repo` | `links` | — | forge pages | Scope |',
  '| `parallel_max` | `config` | Concurrency | | Budget |',
  '| `decisions` | `run` | Decisions | | Decisions |',
  '| `scratchpad_dir` | none | — | where worktrees live; not run state | Other config |',
  '',
  '## Next section',
];

const HTML = [
  `<p ${STATUS_HTML_SECTION_MARKERS.links}></p>`,
  `<section>${STATUS_HTML_SECTION_MARKERS.config}</h2></section>`,
  `<section>${STATUS_HTML_SECTION_MARKERS.run}</h2></section>`,
].join('');

const doc = (coverage: string[] = COVERAGE): string => ['# Config', '', ...FIELDS, '', ...coverage].join('\n');
const without = (block: string): string[] => COVERAGE.filter((l) => !l.startsWith(`| \`${block}\``));
const replaced = (block: string, row: string): string[] => COVERAGE.map((l) => (l.startsWith(`| \`${block}\``) ? row : l));

describe('V-CONFIG-03 status page coverage', () => {
  test('a block mapped to a rendered --html section, or to none with a reason, passes', () => {
    expect(findStatusCoverageGaps(doc(), HTML)).toEqual([]);
  });

  test('parses the table: section, row (— is none) and reason', () => {
    expect(parseCoverageTable(doc())).toEqual([
      { block: 'repo', section: 'links', rows: [], reason: 'forge pages', launch: ['Scope'] },
      { block: 'parallel_max', section: 'config', rows: ['Concurrency'], reason: '', launch: ['Budget'] },
      { block: 'decisions', section: 'run', rows: ['Decisions'], reason: '', launch: ['Decisions'] },
      { block: 'scratchpad_dir', section: 'none', rows: [], reason: 'where worktrees live; not run state', launch: ['Other config'] },
    ]);
  });

  test('removing a section mapping fails: the block declares nothing', () => {
    expect(findStatusCoverageGaps(doc(without('decisions')), HTML)).toEqual([
      `decisions: registered in config-template.md but declares no status section or none (${COVERAGE_HEADING})`,
    ]);
  });

  test('no coverage section at all fails every registered block', () => {
    expect(findStatusCoverageGaps(doc([]), HTML)).toHaveLength(4);
  });

  test('removing a section from rendered --html output fails the block that names it', () => {
    expect(findStatusCoverageGaps(doc(), HTML.replace(STATUS_HTML_SECTION_MARKERS.run, ''))).toEqual([
      'decisions: section "run" is not rendered by scripts/lib/campaign-status/html.ts',
    ]);
  });

  test('none without a reason fails', () => {
    expect(findStatusCoverageGaps(doc(replaced('scratchpad_dir', '| `scratchpad_dir` | none | — | | Other config |')), HTML)).toEqual([
      'scratchpad_dir: status page none needs a reason',
    ]);
  });

  test('a section the plugin does not define fails', () => {
    expect(findStatusCoverageGaps(doc(replaced('repo', '| `repo` | `forge_panel` | — | | Scope |')), HTML)).toEqual([
      'repo: "forge_panel" is not a status page section (STATUS_PAGE_SECTIONS)',
    ]);
  });

  test('a row the section does not emit fails', () => {
    const gaps = findStatusCoverageGaps(doc(replaced('parallel_max', '| `parallel_max` | `config` | Parallelism | | Budget |')), HTML);
    expect(gaps).toEqual([`parallel_max: "Parallelism" is not a row of the config section (${PANEL_ROW_KEYS.config.join(', ')})`]);
  });

  test('a stale row for an unregistered block, and a block listed twice, fail', () => {
    const coverage = [...COVERAGE.slice(0, -2), '| `gone_block` | `config` | — | | Other config |', '| `repo` | `links` | — | twice | Scope |', '', '## Next section'];
    expect(findStatusCoverageGaps(doc(coverage), HTML)).toEqual([
      `gone_block: listed in ${COVERAGE_HEADING} but registered in no field row`,
      `repo: listed twice in ${COVERAGE_HEADING}`,
    ]);
  });

  test('budget rows are checked against what budgetRows emits, several per cell', () => {
    expect(PANEL_ROW_KEYS.budget).toEqual(expect.arrayContaining(['Usage', 'Weekly', 'Weekly target', 'Workers allowed', 'Forecast']));
    const ok = '| `parallel_max` | `budget` | Workers allowed, Weekly target | | Budget |';
    const withBudget = `${HTML}<section>${STATUS_HTML_SECTION_MARKERS.budget}</h2></section>`;
    expect(findStatusCoverageGaps(doc(replaced('parallel_max', ok)), withBudget)).toEqual([]);
    const bad = '| `parallel_max` | `budget` | Weekly target, Monthly | | Budget |';
    expect(findStatusCoverageGaps(doc(replaced('parallel_max', bad)), withBudget)).toEqual([
      `parallel_max: "Monthly" is not a row of the budget section (${PANEL_ROW_KEYS.budget.join(', ')})`,
    ]);
  });

  test('a registered sub-block may add its own row; an unregistered one fails', () => {
    const sub = [...COVERAGE.slice(0, -2), '| `decisions.mode` | `run` | Decisions | |', '| `decisions.ghost` | `run` | — | |', '', '## Next section'];
    expect(findStatusCoverageGaps(doc(sub), HTML)).toEqual([`decisions.ghost: listed in ${COVERAGE_HEADING} but registered in no field row`]);
  });

  describe('launch summary leg', () => {
    test('a top-level block with no launch summary cell fails; a sub-block may use —', () => {
      expect(findStatusCoverageGaps(doc(replaced('parallel_max', '| `parallel_max` | `config` | Concurrency | | |')), HTML)).toEqual([
        `parallel_max: declares no launch summary row or Other config (${COVERAGE_HEADING})`,
      ]);
      const sub = [...COVERAGE.slice(0, -2), '| `decisions.mode` | `run` | Decisions | | — |', '', '## Next section'];
      expect(findStatusCoverageGaps(doc(sub), HTML)).toEqual([]);
    });

    test('a label that is no launch summary row fails', () => {
      expect(findStatusCoverageGaps(doc(replaced('parallel_max', '| `parallel_max` | `config` | Concurrency | | Workers |')), HTML)).toEqual([
        'parallel_max: "Workers" is not a launch summary row (LAUNCH_ROW_LABELS)',
        'parallel_max: claimed by the Budget row (LAUNCH_ROW_CLAIMS) but its Launch summary cell does not name it',
      ]);
    });

    test('a label repeated within one cell fails', () => {
      expect(findStatusCoverageGaps(doc(replaced('parallel_max', '| `parallel_max` | `config` | Concurrency | | Budget, Budget |')), HTML)).toEqual([
        'parallel_max: "Budget" is named twice in its Launch summary cell',
      ]);
    });

    test('a row that does not claim the block fails', () => {
      expect(findStatusCoverageGaps(doc(replaced('repo', '| `repo` | `links` | — | forge pages | Merge, Scope |')), HTML)).toEqual([
        'repo: the Merge row does not claim it (LAUNCH_ROW_CLAIMS)',
      ]);
    });

    test('Other config on a claimed block fails, and so does a claim the cell leaves out', () => {
      expect(findStatusCoverageGaps(doc(replaced('decisions', '| `decisions` | `run` | Decisions | | Other config |')), HTML)).toEqual([
        'decisions: Other config, but the Decisions row shows it (LAUNCH_ROW_CLAIMS)',
        'decisions: claimed by the Decisions row (LAUNCH_ROW_CLAIMS) but its Launch summary cell does not name it',
      ]);
    });

    test('a sub-block row is checked against keyed claims', () => {
      const fields = doc().replace('| `scratchpad_dir` | no |', '| `usage_budget.coordination` | no | peers |\n| `usage_budget.enabled` | no | pacing |\n| `scratchpad_dir` | no |');
      const ok = [...COVERAGE.slice(0, -2), '| `usage_budget` | `run` | Decisions | | Pacing, Peers |', '| `usage_budget.coordination` | `run` | Decisions | | Peers |', '', '## Next section'].join('\n');
      const base = fields.split(COVERAGE_HEADING)[0];
      expect(findStatusCoverageGaps(`${base}${ok}`, HTML)).toEqual([]);
      const bad = ok.replace('| `usage_budget.coordination` | `run` | Decisions | | Peers |', '| `usage_budget.coordination` | `run` | Decisions | | Pacing |');
      expect(findStatusCoverageGaps(`${base}${bad}`, HTML)).toEqual(['usage_budget.coordination: the Pacing row does not claim it (LAUNCH_ROW_CLAIMS)']);
    });
  });

  test('the live config-template.md and --html renderer pass', () => {
    expect(renderSampleStatusHtml()).toContain('<!doctype html>');
    expect(runChecks()).toEqual([{ id: 'V-CONFIG-03', ok: true }]);
  });

  test('the live template declares catchup as none, with a reason', () => {
    const rows = parseCoverageTable(readFileSync('src/references/config-template.md', 'utf-8'));
    const row = rows.find((r) => r.block === 'catchup');
    expect(row).toMatchObject({ section: 'none', rows: [] });
    expect(row?.reason).not.toBe('');
  });
});
