import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  assembleStatusDashboard,
  STATUS_DASHBOARD_PARTS,
  STATUS_DASHBOARD_SRC_SUBDIR,
} from '../build/status-dashboard.ts';
import { fixtureReport } from './data-fixture.ts';
import { buildStatusData, DATASET_META, STATUS_DATASET_IDS, type StatusDatasetId } from './data.ts';
import { isStateStale, STALE_AFTER_HOURS } from './staleness.ts';

/** The marker in the template must equal this value; bump both together when the template changes. */
const TEMPLATE_VERSION = 15;

const DASHBOARD_DIR = path.join(import.meta.dir, '../../../templates/status-dashboard');
const SRC_DIR = path.join(DASHBOARD_DIR, STATUS_DASHBOARD_SRC_SUBDIR);
const readSrc = (file: string): string => fs.readFileSync(path.join(SRC_DIR, file), 'utf8');

const TEMPLATE = fs.readFileSync(path.join(DASHBOARD_DIR, 'index.html'), 'utf8');
const STYLES = readSrc('styles.css');
const MARKUP = readSrc('markup.html');
const LOADERS = readSrc('loaders.js');
const LOGIC = readSrc('logic.js');
const RENDER = readSrc('render.js');
const DECISIONS_PANEL = readSrc('decisions-panel.js');
const SCRIPT = [LOADERS, LOGIC, RENDER, DECISIONS_PANEL].join('\n\n');

type FakeEl = {
  tag: string;
  className: string;
  textContent: string;
  href?: string;
  target?: string;
  rel?: string;
  hidden: boolean;
  value: string;
  type: string;
  open?: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  kids: FakeEl[];
  on: Record<string, (e: unknown) => void>;
  attrs: Record<string, string>;
  classList: { toggle: (cls: string, on?: boolean) => void };
  append: (...k: FakeEl[]) => void;
  replaceChildren: (...k: FakeEl[]) => void;
  addEventListener: (ev: string, fn: (x: unknown) => void) => void;
  setAttribute: (k: string, v: string) => void;
};

function createFakeEl(tag: string, className = '', textContent = ''): FakeEl {
  const el: FakeEl = {
    tag,
    className,
    textContent,
    hidden: false,
    value: '',
    type: '',
    dataset: {},
    style: {},
    kids: [],
    on: {},
    attrs: {},
    classList: { toggle: () => {} },
    append: (...k: FakeEl[]) => { el.kids.push(...k); },
    replaceChildren: (...k: FakeEl[]) => { el.kids = k; },
    addEventListener: (ev: string, fn: (x: unknown) => void) => { el.on[ev] = fn; },
    setAttribute: (k: string, v: string) => { el.attrs[k] = v; },
  };
  return el;
}

const textOf = (e: FakeEl): string => e.textContent + e.kids.map(textOf).join('');

/** Evaluates `src/loaders.js` directly against a stub `dash`. */
function loadLoaders(): Record<string, (ctx: unknown) => unknown> {
  const out: Record<string, (ctx: unknown) => unknown> = {};
  new Function('dash', LOADERS)({
    loader: (id: string, def: { fn: (ctx: unknown) => unknown }) => { out[id] = def.fn; },
  });
  return out;
}

/** Evaluates `src/logic.js` directly with zero DOM or `dash` dependencies. */
function loadLogic(): {
  bhState: (overview: Record<string, unknown> | null, nowMs: number) => { kind: string; stale: boolean; ageMs: number | null };
  bhAgo: (ageMs: number) => string;
  bhFreshness: (overview: Record<string, unknown> | null, nowMs: number) => { changed: string; refreshed: string };
  bhFilter: (current: string, names: string[]) => string;
  bhIssuesOf: (row: Record<string, unknown>) => number[];
  bhDecisionView: (
    rows: Array<Record<string, unknown>>,
    opts: { kind?: string; issue?: unknown; limit?: unknown },
  ) => { items: Array<{ r: Record<string, unknown>; i: number }>; total: number; kind: string; issue: number | null };
  bhDecisionHash: (hash: string) => { kind: string; issue: number | null } | null;
  bhDecisionHref: (kind: string, issue: number | null) => string;
  BH_DEC_KINDS: string[];
} {
  return new Function(
    `${LOGIC}\nreturn { bhState, bhAgo, bhFreshness, bhFilter, bhIssuesOf, bhDecisionView, bhDecisionHash, bhDecisionHref, BH_DEC_KINDS };`,
  )();
}

type DatasetState = { status: string; data?: Array<Record<string, unknown>> };

/** Evaluates `src/logic.js` + `src/render.js` directly against a fake DOM and stub `dash`. */
function mountRender(datasets: Record<string, DatasetState> = {}) {
  const draws: Record<string, (el: FakeEl) => void> = {};
  const picked: unknown[][] = [];
  const dash = {
    draw: (name: string, def?: ((el: FakeEl) => void) | { update: (el: FakeEl) => void }) => {
      if (typeof def === 'function') { draws[name] = def; return; }
      if (def && typeof def === 'object') { draws[name] = def.update; return; }
    },
    data: (id: string) => datasets[id] ?? { status: 'ok', data: [] },
  };
  const doc = {
    createElement: (t: string) => createFakeEl(t),
    createTextNode: (t: string) => createFakeEl('#text', '', t),
    querySelector: () => null,
    getElementById: () => null,
  };
  const api = new Function(
    'dash',
    'document',
    'setDecisionView',
    `${LOGIC}\n${RENDER}\nreturn { card, setFilter, getFilter: () => streamFilter };`,
  )(dash, doc, (...args: unknown[]) => { picked.push(args); }) as {
    card: (r: Record<string, unknown>, i: number) => FakeEl;
    setFilter: (name: string) => void;
    getFilter: () => string;
  };
  return { draws, card: api.card, setFilter: api.setFilter, getFilter: api.getFilter, picked };
}

describe('status dashboard template — modular source assembly', () => {
  test('committed index.html matches assembleStatusDashboard() verbatim and assembly is idempotent', () => {
    const assembled = assembleStatusDashboard(SRC_DIR);
    expect(assembled).toBe(TEMPLATE);
    expect(assembleStatusDashboard(SRC_DIR)).toBe(assembled);
  });

  test('every modular source file under templates/status-dashboard/src/ stays at or under 300 lines', () => {
    for (const part of STATUS_DASHBOARD_PARTS) {
      const lines = readSrc(part).trimEnd().split('\n').length;
      expect(lines, `${part} exceeds 300 lines (${lines})`).toBeLessThanOrEqual(300);
    }
  });

  test('assembled script parses and registers all 12 loaders and 25 draw handlers without throwing', () => {
    const scriptMatch = TEMPLATE.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const loaders: string[] = [];
    const draws: string[] = [];
    const dash = {
      loader: (id: string) => { loaders.push(id); },
      draw: (name: string) => { draws.push(name); },
      data: () => ({ status: 'ok', data: [] }),
    };
    const doc = {
      createElement: (t: string) => createFakeEl(t),
      createTextNode: (t: string) => createFakeEl('#text', '', t),
      querySelector: () => null,
      getElementById: () => null,
    };
    const win = { addEventListener: () => {}, location: { hash: '' } };
    new Function('dash', 'document', 'window', 'history', scriptMatch![1])(dash, doc, win, { replaceState: () => {} });
    expect(loaders.sort()).toEqual([...STATUS_DATASET_IDS].sort());
    expect(draws).toHaveLength(25);
  });
});

describe('status dashboard template — store-kind dataset loaders', () => {
  test('12 literal top-level dash.loader calls, one per STATUS_DATASET_IDS id, none in a loop', () => {
    const ids = [...TEMPLATE.matchAll(/^\s*dash\.loader\('([^']+)'/gm)].map((m) => m[1]);
    expect(ids).toHaveLength(12);
    expect([...ids].sort()).toEqual([...STATUS_DATASET_IDS].sort());
    expect(LOADERS).not.toMatch(/\.forEach\([^)]*dash\.loader|for \([^)]*\)\s*\{?\s*dash\.loader/);
  });

  test('a loader reads the store answer array-wrapped or bare and throws on a missing or malformed document', () => {
    const loaders = loadLoaders();
    expect(Object.keys(loaders).sort()).toEqual([...STATUS_DATASET_IDS].sort());
    for (const id of STATUS_DATASET_IDS) {
      expect(loaders[id]({ answer: [{ id, rows: '[{"a":1}]', n: 1, at: 'x' }] })).toEqual([{ a: 1 }]);
      expect(loaders[id]({ answer: { rows: '[{"a":1}]' } })).toEqual([{ a: 1 }]);
      expect(() => loaders[id]({ answer: [{ rows: '[{' }] })).toThrow();
      expect(() => loaders[id]({ answer: [] })).toThrow(/missing/);
      expect(() => loaders[id]({ answer: {} })).toThrow(/missing/);
    }
  });

  test('each loader description equals the description its datasets document carries', () => {
    const found = Object.fromEntries([...LOADERS.matchAll(/^dash\.loader\('([^']+)', \{ description: '([^']*)'/gm)].map((m) => [m[1], m[2]]));
    for (const id of STATUS_DATASET_IDS) expect(found[id]).toBe(DATASET_META[id].description);
  });
});

describe('status dashboard template — the Data type page contract', () => {
  test('opens with the one-writer meta line', () => {
    expect(TEMPLATE.trimStart().startsWith('<meta name="dash-one-writer">')).toBe(true);
  });

  test('carries an integer template version marker', () => {
    expect(TEMPLATE).toMatch(/<meta name="bh-template-version" content="\d+">/);
    expect(TEMPLATE.match(/name="bh-template-version"/g)).toHaveLength(1);
    expect(TEMPLATE).toContain(`<meta name="bh-template-version" content="${TEMPLATE_VERSION}">`);
  });

  test('writes values with textContent only: no innerHTML, no inline handlers', () => {
    expect(TEMPLATE).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|\.html\(/);
    expect(TEMPLATE).not.toMatch(/\son[a-z]+\s*=/i);
    expect(TEMPLATE).toContain('textContent');
  });

  test('loads nothing from the network', () => {
    expect(TEMPLATE).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(TEMPLATE).not.toMatch(/<link[^>]*\shref=/i);
    expect(TEMPLATE).not.toMatch(/\b(fetch|XMLHttpRequest|localStorage|sessionStorage)\b|@import/);
  });

  test('colours are page tokens with fallbacks: a literal colour appears only as a var() fallback or a --cd-* token', () => {
    const stripped = STYLES
      .replace(/var\(--[\w-]+,\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))\)/g, '')
      .replace(/--cd-[\w-]+:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))/g, '');
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\brgba?\(/);
    const outside = TEMPLATE.replace(/<style>[\s\S]*?<\/style>/, '');
    expect(outside).not.toMatch(/#[0-9a-fA-F]{6}\b|\brgba?\(/);
  });

  test('declares the light and the dark palette, the dark one for the media query and data-theme="dark"', () => {
    expect(STYLES).toMatch(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\) \.cd \{/);
    expect(STYLES).toMatch(/:root\[data-theme="dark"\] \.cd \{/);
  });

  test('none of the decoration the owner rejected: pills, uppercase spaced labels, gradients, shadows, coloured edge borders, emoji', () => {
    expect(TEMPLATE).not.toMatch(/text-transform:\s*uppercase|letter-spacing/);
    expect(TEMPLATE).not.toMatch(/gradient\(|box-shadow|text-shadow/);
    // A one-side border is only ever the neutral 1px row line, never a coloured accent edge.
    const edges = [...STYLES.matchAll(/border-(?:left|top|right|bottom)\s*:\s*([^;}]+)/g)].map((m) => m[1].trim());
    expect(edges.filter((e) => e !== '1px solid var(--cd-line)')).toEqual([]);
    expect(STYLES).not.toMatch(/border-radius:\s*(999|50%)/);
    expect(TEMPLATE).not.toMatch(/\p{Emoji_Presentation}/u);
  });

  test('controls are real buttons and links, keyboard-reachable, with a visible focus ring', () => {
    expect(STYLES).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid/);
    expect(RENDER).toContain("mk('button'");
    expect(RENDER).toContain("b.type = 'button'");
    expect(RENDER).toContain('aria-pressed');
    expect(TEMPLATE).not.toMatch(/tabIndex|tabindex/);
    expect(RENDER).toMatch(/a\.target = '_blank'; a\.rel = 'noopener'/);
  });

  test('reads every dataset the plugin writes and no other', () => {
    const used = new Set<string>();
    for (const m of MARKUP.matchAll(/data-source="([^"]+)"/g)) for (const id of m[1].split(/\s+/)) used.add(id);
    for (const m of SCRIPT.matchAll(/dash\.data\('([^']+)'\)/g)) used.add(m[1]);
    const calcs = new Set([...SCRIPT.matchAll(/dash\.calc\('([^']+)'/g)].map((m) => m[1]));
    expect([...used].filter((id) => !calcs.has(id)).sort()).toEqual([...STATUS_DATASET_IDS].sort());
  });

  test('links are http(s) only', () => {
    expect(RENDER).toMatch(/\^https\?:/);
  });

  test('holds the sections of the approved layout, top to bottom', () => {
    const ids = ['state', 'your-move', 'blocking', 'pending', 'board', 'decisions', 'streams', 'scope', 'config', 'run'];
    const at = ids.map((id) => MARKUP.indexOf(`id="${id}"`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test('the board has five columns, four cards each, the rest in a native details', () => {
    expect([...RENDER.matchAll(/\{ key: '(\w+)', label: '([^']+)'/g)].map((m) => m[2])).toEqual(['in review', 'blocked', 'not started', 'parked', 'done']);
    expect(RENDER).toContain('const CARDS_SHOWN = 4;');
    expect(RENDER).toContain("mk('details', 'cd-more'");
  });

  test('every column folds every board stage the generator emits, each exactly once', () => {
    const stages = [...RENDER.matchAll(/stages: \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]));
    expect(stages.sort()).toEqual(['active', 'blocked', 'done', 'parked', 'ready', 'review', 'todo', 'you']);
  });

  test('every list has a plain empty line, and an absent scope says "Scope not recorded"', () => {
    const lists = [...MARKUP.matchAll(/data-draw="(links|moves|blockers|streams|scope|config|decisions|run|pending)"/g)].map((m) => m[1]);
    expect(lists.sort()).toEqual(['blockers', 'config', 'decisions', 'links', 'moves', 'pending', 'run', 'scope', 'streams']);
    for (const name of lists) expect(MARKUP).toMatch(new RegExp(`data-empty="${name}" hidden>[^<]+<`));
    expect(MARKUP).toContain('data-empty="scope" hidden>Scope not recorded.<');
    expect(RENDER).toContain("'Nothing here.'");
  });

  test('a scope row with no date does not print " · since"', () => {
    expect(RENDER).toMatch(/if \(r\.date\) dd\.append\(mk\('span', 'cd-muted', ' · since '/);
  });

  test('has no second staleness constant: the threshold comes from the summary row', () => {
    expect(LOGIC).toContain('stale_after_hours');
    expect(TEMPLATE).not.toMatch(/STALE_AFTER|\b(?:2|3|4|6|12|24)\s*\*\s*3600/);
  });
});

// WCAG 2 contrast of the palette the page falls back to, light and dark: every text colour on every
// surface it is drawn on clears 4.5:1. The page's own tokens, when present, are the host's to keep.
describe('status dashboard template — text contrast of the fallback palette', () => {
  const palette = (block: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const m of block.matchAll(/--cd-([\w-]+):\s*(?:var\(--[\w-]+,\s*)?(#[0-9a-fA-F]{6}|rgba\([^)]*\))/g)) out[m[1]] = m[2];
    return out;
  };
  const light = palette(STYLES.match(/\.cd \{([\s\S]*?)\}/)![1]);
  const darkMedia = palette(STYLES.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\) \.cd \{([\s\S]*?)\}/)![1]);
  const dark = palette(STYLES.match(/:root\[data-theme="dark"\] \.cd \{([\s\S]*?)\}/)![1]);
  const rgb = (c: string, under?: number[]): number[] => {
    if (c.startsWith('#')) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const [r, g, b, a] = c.match(/[\d.]+/g)!.map(Number);
    return [r, g, b].map((v, k) => v * a + (under ?? [0, 0, 0])[k] * (1 - a));
  };
  const lum = (c: number[]): number => {
    const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]): number => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const PAIRS: Array<[string, string[]]> = [
    ['fg', ['panel', 'card', 'bg', 'move-bg', 'done-bg']],
    ['muted', ['panel', 'card', 'bg', 'move-bg', 'done-bg']],
    ['ok', ['panel', 'card', 'bg', 'done-bg']],
    ['warn', ['panel', 'card', 'bg']],
    ['bad', ['panel', 'card', 'bg']],
    ['info', ['panel', 'card', 'bg']],
    ['move-fg', ['move-bg']],
    ['bg', ['fg']],
  ];

  test('dark media-query palette stays identical to data-theme="dark" palette', () => {
    expect(darkMedia).toEqual(dark);
  });

  for (const [name, p] of [['light', light], ['dark', dark]] as const) {
    test(`${name}: every text colour on every surface clears 4.5:1`, () => {
      const panel = rgb(p.panel);
      for (const [text, surfaces] of PAIRS) {
        for (const s of surfaces) {
          const value = ratio(rgb(p[text], panel), rgb(p[s], panel));
          expect(`${text} on ${s}: ${value >= 4.5}`).toBe(`${text} on ${s}: true`);
        }
      }
    });
  }
});

describe('status dashboard template — client-side staleness', () => {
  const { bhState, bhAgo } = loadLogic();
  const HOUR = 3_600_000;
  const last = Date.parse('2026-11-11T10:00:00.000Z');
  const row = (over: Record<string, unknown> = {}) => ({
    state_kind: 'running',
    last_activity_at: '2026-11-11T10:00:00.000Z',
    stale_after_hours: STALE_AFTER_HOURS,
    ...over,
  });

  test('a fresh state keeps its own kind', () => {
    expect(bhState(row(), last + 10 * 60_000)).toMatchObject({ kind: 'running', stale: false });
  });

  test('older than the threshold at open time shows STALE whatever state_kind says', () => {
    for (const kind of ['running', 'waiting_on_you', 'idle', 'done']) {
      const s = bhState(row({ state_kind: kind }), last + STALE_AFTER_HOURS * HOUR + 60_000);
      expect(s).toMatchObject({ kind: 'stale', stale: true });
    }
  });

  test('exactly the threshold is not stale, one minute more is', () => {
    expect(bhState(row(), last + STALE_AFTER_HOURS * HOUR).stale).toBe(false);
    expect(bhState(row(), last + STALE_AFTER_HOURS * HOUR + 60_000).stale).toBe(true);
  });

  test('uses the threshold carried in the row, not a constant of its own', () => {
    expect(bhState(row({ stale_after_hours: 10 }), last + 5 * HOUR).stale).toBe(false);
    expect(bhState(row({ stale_after_hours: 1 }), last + 2 * HOUR).stale).toBe(true);
  });

  test('an unknown last activity is stale, like the server-side check', () => {
    expect(bhState(row({ last_activity_at: null }), last).stale).toBe(true);
    expect(isStateStale(null)).toBe(true);
    expect(bhState(null, last).stale).toBe(true);
  });

  test('agrees with isStateStale on whole-hour ages around the threshold', () => {
    for (const hours of [0, 1, STALE_AFTER_HOURS, STALE_AFTER_HOURS + 1, 30]) {
      expect(bhState(row(), last + hours * HOUR).stale).toBe(isStateStale(hours));
    }
  });

  test('relative age text', () => {
    expect(bhAgo(5 * 60_000)).toBe('5 min ago');
    expect(bhAgo(3 * HOUR)).toBe('3 h ago');
    expect(bhAgo(72 * HOUR)).toBe('3 d ago');
    expect(bhAgo(-5000)).toBe('0 min ago');
  });
});

describe('status dashboard template — header freshness line', () => {
  const { bhFreshness } = loadLogic();
  const now = Date.parse('2026-11-11T10:30:00.000Z');
  const minutesBefore = (n: number) => new Date(now - n * 60_000).toISOString();
  const overview = (over: Record<string, unknown>) => ({
    state_kind: 'running',
    stale_after_hours: STALE_AFTER_HOURS,
    last_activity_at: minutesBefore(4),
    generated_at: minutesBefore(1),
    ...over,
  });

  test('state age and refresh age come from different fields', () => {
    expect(bhFreshness(overview({}), now)).toEqual({ changed: '4 min ago', refreshed: '1 min ago' });
    expect(bhFreshness(overview({ last_activity_at: minutesBefore(30) }), now)).toEqual({
      changed: '30 min ago',
      refreshed: '1 min ago',
    });
  });

  test('no overview gives a dash for both ages', () => {
    expect(bhFreshness(null, now)).toEqual({ changed: '—', refreshed: '—' });
  });

  test('an unparseable generated_at blanks only the refresh age', () => {
    expect(bhFreshness(overview({ generated_at: 'not a date' }), now)).toEqual({ changed: '4 min ago', refreshed: '—' });
  });

  test('the header names both ages and no longer says "updated"', () => {
    const meta = MARKUP.match(/<p class="cd-meta">[\s\S]*?<\/p>/);
    expect(meta).not.toBeNull();
    expect(meta![0]).toContain('state changed <span data-draw="activity"');
    expect(meta![0]).toContain('page refreshed <span data-draw="refreshed"');
    expect(meta![0]).not.toContain('updated <span');
  });
});

describe('status dashboard template — every field it reads is a field the plugin writes', () => {
  const data = buildStatusData({ ...fixtureReport(), concept_approvals: [{ id: 'PD-7', issue: 2, title: 'motion', url: null }] });
  const fieldsOf = (id: string): Set<string> => new Set(data[id as StatusDatasetId]?.flatMap((row) => Object.keys(row)));
  const isDataset = (id: string): boolean => (STATUS_DATASET_IDS as readonly string[]).includes(id);

  test('the fixture populates every dataset, so a missing field is a real gap', () => {
    for (const id of STATUS_DATASET_IDS) expect(data[id].length).toBeGreaterThan(0);
  });

  test('the fixture rows carry every optional field the page reads (scope reason)', () => {
    expect(fieldsOf('scope').has('reason')).toBe(true);
  });

  test('every data-source + data-field pair in the HTML names an emitted column', () => {
    const pairs = [...MARKUP.matchAll(/<[^>]*\bdata-source="([^"]+)"[^>]*\bdata-field="([^"]+)"/g)];
    expect(pairs.length).toBeGreaterThan(4);
    for (const [, source, field] of pairs) {
      expect(isDataset(source) ? fieldsOf(source).has(field) : false).toBe(true);
    }
  });

  test('every { source, field } mark built in the script names an emitted column', () => {
    const marks = [...SCRIPT.matchAll(/source:\s*'([a-z_]+)',\s*field:\s*'([a-z_]+)'/g)];
    expect(marks.length).toBeGreaterThan(5);
    for (const [, source, field] of marks) expect(fieldsOf(source).has(field)).toBe(true);
    const all = new Set(STATUS_DATASET_IDS.flatMap((id) => [...fieldsOf(id)]));
    const literals = [...SCRIPT.matchAll(/field:\s*'([a-z_]+)'/g)];
    expect(literals.length).toBeGreaterThan(10);
    for (const [, field] of literals) expect(all.has(field)).toBe(true);
  });

  test('every row field a drawing or calc reads exists in its datasets', () => {
    const chunks = SCRIPT.split(/(?=dash\.(?:draw|calc)\(')/).slice(1);
    let reads = 0;
    for (const chunk of chunks) {
      const [, kind, name] = chunk.match(/^dash\.(draw|calc)\('([a-z_]+)'/)!;
      const sources =
        kind === 'calc'
          ? [...(chunk.match(/inputs:\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
          : [...(MARKUP.match(new RegExp(`data-draw="${name}"[^>]*data-source="([^"]+)"`))?.[1] ?? '').split(/\s+/)];
      const known = new Set(sources.filter(isDataset).flatMap((id) => [...fieldsOf(id)]));
      if (known.size === 0) continue;
      const vars = kind === 'calc' ? 's|c' : 'r|c|it';
      for (const m of chunk.matchAll(new RegExp(`\\b(?:${vars})\\.([a-z_]+)\\b`, 'g'))) {
        reads++;
        expect(`${name}.${m[1]}:${known.has(m[1])}`).toBe(`${name}.${m[1]}:true`);
      }
    }
    expect(reads).toBeGreaterThan(15);
  });

  // Helpers outside `dash.draw(` chunks are not checked by the per-drawing loop above;
  // each helper that reads row fields is pinned to the one dataset whose rows it receives.
  const HELPER_DATASETS: Record<string, StatusDatasetId> = { card: 'board', streamNames: 'streams', bhDecisionView: 'decisions' };
  const helpers = [...SCRIPT.matchAll(/^function (\w+)\(/gm)].map((m) => {
    const start = m.index!;
    const rest = SCRIPT.slice(start + 1);
    const end = rest.search(/\n(?:function |const |let |var |dash\.|\/\/)/);
    return { name: m[1], body: end < 0 ? rest : rest.slice(0, end) };
  });

  test('every helper that reads row fields is pinned to its dataset, and reads only that dataset\'s fields', () => {
    let reads = 0;
    for (const { name, body } of helpers) {
      const fields = [...body.matchAll(/\br\.([a-z_]+)\b/g)].map((m) => m[1]);
      if (fields.length === 0) continue;
      expect(`${name}:${name in HELPER_DATASETS}`).toBe(`${name}:true`);
      const known = fieldsOf(HELPER_DATASETS[name]);
      for (const f of fields) {
        reads++;
        expect(`${name}.${f}:${known.has(f)}`).toBe(`${name}.${f}:true`);
      }
    }
    expect(reads).toBeGreaterThanOrEqual(5);
    for (const name of Object.keys(HELPER_DATASETS)) expect(helpers.some((h) => h.name === name)).toBe(true);
  });

  test('a stream filter a refresh made stale is cleared before the filter, board and streams draw', () => {
    const { bhFilter } = loadLogic();
    expect(bhFilter('Payments', ['Payments', 'Search'])).toBe('Payments');
    expect(bhFilter('Payments', ['Search'])).toBe('');
    expect(bhFilter('Payments', [])).toBe('');
    expect(bhFilter('', ['Search'])).toBe('');

    for (const drawName of ['filter', 'board', 'streams'] as const) {
      const datasets: Record<string, DatasetState> = {
        streams: { status: 'ok', data: [{ stream: 'Payments' }, { stream: 'Search' }] },
        board: { status: 'ok', data: [{ stream: 'Search', stage: 'todo', ref: 1, title: 'x' }] },
      };
      const ui = mountRender(datasets);
      ui.setFilter('Payments');
      expect(ui.getFilter()).toBe('Payments');
      datasets.streams = { status: 'ok', data: [{ stream: 'Search' }] };
      ui.draws[drawName](createFakeEl('div'));
      expect(`${drawName}:${ui.getFilter()}`).toBe(`${drawName}:`);
    }
  });

  test('the pending count draws an explicit sentence, never a bare number', () => {
    const draw = (status: string, rows: number): string => {
      const ui = mountRender({ pending: { status, data: Array.from({ length: rows }, () => ({})) } });
      const el = createFakeEl('b');
      ui.draws.pending_count(el);
      return el.textContent;
    };
    expect(draw('ok', 0)).toBe('0 decisions waiting');
    expect(draw('ok', 1)).toBe('1 decision waiting');
    expect(draw('ok', 3)).toBe('3 decisions waiting');
    expect(draw('loading', 0)).toBe('—');
    expect(MARKUP).not.toMatch(/data-draw="pending_count"[^>]*>0<\/b>/);
  });

  test('the staleness functions read only overview columns', () => {
    const fields = [...LOGIC.matchAll(/overview(?: &&|\)?)?\.([a-z_]+)/g)].map((m) => m[1]);
    expect(fields.length).toBeGreaterThan(2);
    for (const f of fields) expect(fieldsOf('overview').has(f)).toBe(true);
  });

  test('every row field the script reads, in a drawing or a helper, is a field some dataset emits', () => {
    const all = new Set(STATUS_DATASET_IDS.flatMap((id) => [...fieldsOf(id)]));
    const reads = [...SCRIPT.matchAll(/\b(?:r|o|x\.r)\.([a-z_]+)\b/g)].map((m) => m[1]);
    expect(reads.length).toBeGreaterThan(25);
    for (const f of reads) expect(`${f}:${all.has(f)}`).toBe(`${f}:true`);
  });

  test('the overview fields the page reads by name are the stage counts the generator writes', () => {
    const segs = [...RENDER.matchAll(/\{ field: '([a-z_]+)', label:/g)].map((m) => m[1]);
    expect(segs).toEqual(['done', 'in_review', 'blocked', 'parked', 'not_started']);
    for (const f of [...segs, 'on_you']) expect(fieldsOf('overview').has(f)).toBe(true);
  });
});

describe('status dashboard template — concept approval rows in the moves drawing', () => {
  const drawRows = (rows: Array<Record<string, unknown>>): FakeEl[] => {
    const ui = mountRender({ moves: { status: 'ok', data: rows } });
    const ol = createFakeEl('ol');
    ol.dataset.draw = 'moves';
    ui.draws.moves(ol);
    return ol.kids;
  };

  test('a concept_head row is an unlinked line, concept rows are linked, plain rows are unchanged', () => {
    const lis = drawRows([
      { text: 'Merge #4', url: 'https://x.test/4', ref: 4 },
      { text: 'awaiting your concept approval: 1', url: null, ref: null, kind: 'concept_head' },
      { text: '#2 motion', url: 'https://x.test/2', ref: 2, kind: 'concept' },
    ]);
    expect(lis.map((l) => l.className)).toEqual(['', 'cd-concept-head', 'cd-concept']);
    expect(lis[1].kids[0].tag).toBe('span');
    expect(lis[1].kids[0].textContent).toBe('awaiting your concept approval: 1');
    expect(lis[2].kids[0].href).toBe('https://x.test/2');
    expect(lis[0].kids[0].href).toBe('https://x.test/4');
  });
});

describe('status dashboard template — the Decisions panel', () => {
  const fns = loadLogic();
  const rows = [
    { id: 'a', kind: 'route', issues: '12' },
    { id: 'b', kind: 'owner', issues: '12,14' },
    { id: 'c', kind: 'impl', issues: '14' },
    { id: 'd', kind: 'owner', issues: '' },
    { id: 'e', kind: 'pareto', issues: '12' },
  ];
  const ids = (v: { items: Array<{ r: Record<string, unknown> }> }) => v.items.map((x) => x.r.id);

  test('the template no longer says "Your decisions" anywhere', () => {
    expect(TEMPLATE).not.toContain('Your decisions');
    expect(MARKUP).toContain('Decisions waiting for you');
  });

  test('the kind links are exactly all, owner, parked, pareto, route, impl', () => {
    expect(fns.BH_DEC_KINDS).toEqual(['all', 'owner', 'parked', 'pareto', 'route', 'impl']);
  });

  test('the default view hides route rows and keeps newest-first order', () => {
    expect(ids(fns.bhDecisionView(rows, { kind: 'all', limit: 10 }))).toEqual(['b', 'c', 'd', 'e']);
  });

  test('kind route shows only route rows, any other kind only its own', () => {
    expect(ids(fns.bhDecisionView(rows, { kind: 'route', limit: 10 }))).toEqual(['a']);
    expect(ids(fns.bhDecisionView(rows, { kind: 'owner', limit: 10 }))).toEqual(['b', 'd']);
  });

  test('the issue filter matches an issue among several, and keeps the dataset index', () => {
    const v = fns.bhDecisionView(rows, { kind: 'all', issue: 14, limit: 10 });
    expect(ids(v)).toEqual(['b', 'c']);
    expect(v.items.map((x) => x.i)).toEqual([1, 2]);
    expect(fns.bhDecisionView(rows, { kind: 'route', issue: 12, limit: 10 }).total).toBe(1);
  });

  test('limit slices the items but total counts every hit', () => {
    const v = fns.bhDecisionView(rows, { kind: 'all', limit: 2 });
    expect(ids(v)).toEqual(['b', 'c']);
    expect(v.total).toBe(4);
  });

  test('an unknown kind reads as all and a bad issue as no filter', () => {
    expect(fns.bhDecisionView(rows, { kind: '<script>', issue: '12', limit: 10 })).toMatchObject({ kind: 'all', issue: null, total: 4 });
  });

  test('the hash parses against the closed kind list and an integer issue, and links are built from validated values', () => {
    expect(fns.bhDecisionHash('#decisions?kind=route&issue=12')).toEqual({ kind: 'route', issue: 12 });
    expect(fns.bhDecisionHash('#decisions?kind=evil&issue=1x')).toEqual({ kind: 'all', issue: null });
    expect(fns.bhDecisionHash('#streams')).toBeNull();
    expect(fns.bhDecisionHref('all', null)).toBe('#decisions');
    expect(fns.bhDecisionHref('route', 12)).toBe('#decisions?kind=route&issue=12');
  });

  // Evaluates `src/logic.js` + `src/decisions-panel.js` directly against a fake DOM.
  function mount(decisionRows: Array<Record<string, unknown>>, overview: Record<string, unknown> | null = null) {
    const els: Record<string, FakeEl> = {};
    const drawFns: Record<string, (el: FakeEl) => void> = {};
    const mk = (tag: string, cls: string, text: string): FakeEl => createFakeEl(tag, cls, text);
    const dash = {
      draw: (name: string, fn?: (el: FakeEl) => void) => {
        if (fn) { drawFns[name] = fn; els[name] ??= mk('div', '', ''); return; }
        drawFns[name](els[name]);
      },
      data: () => ({ status: 'ok' }),
    };
    const fill = (el: FakeEl, _src: string, build: () => FakeEl[]) => { el.kids = build(); };
    const doc = { createElement: (t: string) => mk(t, '', ''), createTextNode: (t: string) => createFakeEl('#text', '', t), getElementById: () => null };
    const win = { addEventListener: () => {}, location: { hash: '' } };
    const run = new Function(
      'dash',
      'fill',
      'rowsOf',
      'firstOf',
      'mk',
      'document',
      'window',
      'history',
      `${LOGIC}\n${DECISIONS_PANEL}\nreturn { view: () => decView };`,
    );
    const api = run(dash, fill, () => decisionRows, () => overview, mk, doc, win, { replaceState: () => {} }) as {
      view: () => { kind: string; issue: number | null; limit: number };
    };
    const redraw = () => Object.keys(drawFns).forEach((n) => dash.draw(n));
    redraw();
    return { els, api, redraw };
  }
  const owners = (n: number, issue = 5) =>
    Array.from({ length: n }, (_, i) => ({ id: `o${i}`, kind: 'owner', at: '2026-12-01', actor: 'owner', issues: String(issue), text: `t${i}`, reason: '', outcome: '' }));

  test('Show more reveals 20 more rows per click and disappears once every hit is shown', () => {
    const p = mount(owners(45));
    expect(p.els.decisions.kids).toHaveLength(10);
    expect(textOf(p.els.decisions_more.kids[0])).toBe('Show more (35 left)');
    p.els.decisions_more.kids[0].on.click({});
    expect(p.els.decisions.kids).toHaveLength(30);
    expect(textOf(p.els.decisions_more.kids[0])).toBe('Show more (15 left)');
    p.els.decisions_more.kids[0].on.click({});
    expect(p.els.decisions.kids).toHaveLength(45);
    expect(p.els.decisions_more.kids).toHaveLength(0);
  });

  test('Show more is absent when every hit already fits the first page', () => {
    expect(mount(owners(10)).els.decisions_more.kids).toHaveLength(0);
  });

  test('applying an issue filters the rows and the count, and clear removes it', () => {
    const decisionRows = [...owners(3, 5), ...owners(2, 9).map((r, i) => ({ ...r, id: `n${i}` }))];
    const p = mount(decisionRows);
    expect(p.els.decisions_count.textContent).toBe('5');
    const [, input, apply] = p.els.decisions_issue.kids;
    input.value = '9';
    apply.on.click({});
    expect(p.api.view().issue).toBe(9);
    expect(p.els.decisions_count.textContent).toBe('2');
    expect(p.els.decisions.kids).toHaveLength(2);
    const clear = p.els.decisions_issue.kids[3];
    expect(clear.textContent).toBe('clear');
    clear.on.click({ preventDefault: () => {} });
    expect(p.api.view().issue).toBeNull();
    expect(p.els.decisions_count.textContent).toBe('5');
    expect(p.els.decisions_issue.kids).toHaveLength(3);
  });

  test('an invalid issue input applies no filter', () => {
    const p = mount(owners(3));
    const [, input, apply] = p.els.decisions_issue.kids;
    input.value = 'abc';
    apply.on.click({});
    expect(p.api.view().issue).toBeNull();
  });

  test('the kind links list every kind, mark the current one, and a click switches the view', () => {
    const decisionRows = [...owners(2), { id: 'r', kind: 'route', at: '2026-12-01', actor: 'router', issues: '5', text: 'route', reason: '', outcome: '' }];
    const p = mount(decisionRows);
    expect(p.els.decisions_kinds.kids.map((k) => k.textContent)).toEqual(fns.BH_DEC_KINDS);
    expect(p.els.decisions_kinds.kids.filter((k) => k.attrs['aria-current'] === 'true').map((k) => k.textContent)).toEqual(['all']);
    const route = p.els.decisions_kinds.kids.find((k) => k.textContent === 'route')!;
    expect(route.href).toBe('#decisions?kind=route');
    route.on.click({ preventDefault: () => {} });
    expect(p.api.view().kind).toBe('route');
    expect(p.els.decisions.kids).toHaveLength(1);
    expect(p.els.decisions_kinds.kids.filter((k) => k.attrs['aria-current'] === 'true').map((k) => k.textContent)).toEqual(['route']);
  });

  test('a filter that matches nothing draws the empty-filter line, not an empty list', () => {
    const p = mount(owners(2, 5));
    const [, input, apply] = p.els.decisions_issue.kids;
    input.value = '99';
    apply.on.click({});
    expect(p.els.decisions.kids.map(textOf)).toEqual(['No decision matches this filter.']);
  });

  test('the skipped note is hidden at zero and says record or records otherwise', () => {
    const skipped = (n: unknown) => mount(owners(1), { decisions_skipped: n }).els.decisions_skipped;
    expect(skipped(0).hidden).toBe(true);
    expect(skipped(0).textContent).toBe('');
    expect(skipped(1).hidden).toBe(false);
    expect(skipped(1).textContent).toBe('1 record skipped: they failed the decision record contract.');
    expect(skipped(3).textContent).toBe('3 records skipped: they failed the decision record contract.');
  });

  test('a board card with decisions draws an in-page link to its issue; a card with none or no issue draws none', () => {
    const ui = mountRender();
    const make = (r: Record<string, unknown>): FakeEl => ui.card(r, 0);
    const withLink = make({ ref: 7, title: 'x', url: 'https://x.test/7', issue: 7, decisions: 3 });
    const a = withLink.kids.find((k) => k.href === '#decisions?issue=7')!;
    expect(a.textContent).toBe('3 decisions');
    a.on.click({ preventDefault: () => {} });
    expect(ui.picked).toEqual([['all', 7, true]]);
    expect(make({ ref: 7, title: 'x', issue: 7, decisions: 1 }).kids.find((k) => k.href === '#decisions?issue=7')!.textContent).toBe('1 decision');
    expect(make({ ref: 7, title: 'x', issue: 7, decisions: 0 }).kids.some((k) => k.href !== undefined && k.href.startsWith('#decisions'))).toBe(false);
    expect(make({ ref: 60, title: 'pr', issue: null, decisions: 2 }).kids.some((k) => k.href !== undefined && k.href.startsWith('#decisions'))).toBe(false);
  });
});
