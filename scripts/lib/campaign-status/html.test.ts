import { describe, expect, test } from 'bun:test';
import { escapeHtml, renderStatusHtml } from './html.ts';
import * as fs from 'fs';
import * as path from 'path';
import { buildDecisionJournal, type DecisionJournal, type DecisionRecord } from '../decision-journal.ts';
import { withTempDir } from '../test-fixtures.ts';
import { FIXTURE_JOURNAL, fixtureReport } from './data-fixture.ts';
import { DECISION_ROWS_CAP } from './decision-rows.ts';
import { buildStatusReport } from './report.ts';
import type { QueueJson, StatusReport } from './types.ts';

const HOSTILE = `<script>alert("x")</script><img src=x onerror=alert(1)> & 'quote'`;

function report(queue: QueueJson, extra: Partial<Parameters<typeof buildStatusReport>[0]> = {}): StatusReport {
  return buildStatusReport({
    config: { repo: 'acme/widgets', scope_milestone: 'v1.0' },
    queue,
    ledger: {
      findings: [{ id: 'F-1', vcode: 'V-SEC-04', severity: 'BLOCK', status: 'open', summary: HOSTILE, issue_ref: 3 }],
    },
    checkpoint: { orchestrator_turn_id: 7, refreshed_at: '2026-11-11T10:00:00.000Z' },
    checkpointBody: `---\norchestrator_turn_id: 7\n---\n\n## Notes\n\nMerged #2 ${HOSTILE}\n`,
    forge: { openIssues: 3, openPrs: 1, ok: true },
    paceLine: 'pace: GO (session 12%)',
    hostNotes: ['host note'],
    generatedAt: '2026-11-11T12:00:00.000Z',
    ...extra,
  });
}

const QUEUE: QueueJson = {
  issues: {
    '1': { title: HOSTILE, status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' },
    '2': { title: 'motion', status: 'in-flight', phase: 'implement', pr: 9 },
    '3': { title: 'dep', status: 'blocked', phase: 'handle', depends_on: [2] },
  },
};

const QUEUE_BENIGN: QueueJson = {
  issues: {
    '1': { title: 'gate', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' },
    '2': { title: 'motion', status: 'in-flight', phase: 'review', pr: 9 },
    '3': { title: 'dep', status: 'blocked', phase: 'handle', depends_on: [2] },
    '4': { title: 'next', status: 'ready', phase: 'handle' },
  },
};

describe('escapeHtml', () => {
  test('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});

describe('renderStatusHtml — hostile state is escaped', () => {
  const html = renderStatusHtml(report(QUEUE));

  test('no raw markup from an issue title, ledger summary or checkpoint note survives', () => {
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('&amp; &#39;quote&#39;');
  });

  test('a hostile repo name cannot break out of the <title>', () => {
    const page = renderStatusHtml(report(QUEUE, { config: { repo: '</title><script>x</script>' } }));
    expect(page).toContain('<title>Blackhole status — &lt;/title&gt;&lt;script&gt;x&lt;/script&gt;</title>');
    expect(page).not.toContain('<script>');
  });
});

describe('renderStatusHtml — findings parked for manual triage', () => {
  const page = (rule?: string) => {
    const findings = ['F-1', 'F-2'].map((id) => ({ id, vcode: 'V-X-01', severity: 'WARN', status: 'open', summary: 's', reconciliation_rule: rule }));
    const r = report(QUEUE_BENIGN, { ledger: { findings } });
    return { count: r.ledger_manual_triage, html: renderStatusHtml(r) };
  };

  test('the report counts them and the page names the count, or stays silent at zero', () => {
    expect(page('manual-triage').count).toBe(2);
    expect(page('manual-triage').html).toContain('2 parked for manual triage');
    expect(page().count).toBe(0);
    expect(page().html).not.toContain('parked for manual triage');
  });
});

describe('renderStatusHtml — self-contained page', () => {
  const html = renderStatusHtml(report(QUEUE));

  test('loads nothing from the network', () => {
    // Benign state: hostile text is escaped but stays readable (e.g. ` src=x`), which would
    // false-match the attribute scan below.
    const benign = renderStatusHtml(
      buildStatusReport({
        config: { repo: 'acme/widgets' },
        queue: QUEUE_BENIGN,
        ledger: { findings: [{ id: 'F-1', vcode: 'V-X', severity: 'WARN', status: 'open', summary: 's' }] },
        checkpoint: { orchestrator_turn_id: 1 },
        checkpointBody: '## Notes\n\nmerged #2\n',
        forge: { openIssues: 0, openPrs: 0, ok: false, error: 'skipped' },
        paceLine: 'pace: GO',
        hostNotes: ['note'],
        generatedAt: '2026-11-11T12:00:00.000Z',
      }),
    );
    // Its only URLs are the quick-link anchors, which open in a new tab and load nothing.
    const anchors = /<a href="https:\/\/[^"]*" target="_blank" rel="noopener">[^<]*<\/a>/g;
    expect((benign.match(anchors) ?? []).length).toBeGreaterThan(0);
    const rest = benign.replace(anchors, '');
    expect(rest).not.toMatch(/https?:\/\//i);
    expect(rest).not.toMatch(/\s(src|href|srcset|action|poster|data)\s*=/i);
    expect(benign).not.toMatch(/@import|url\s*\(/i);
    expect(benign).not.toMatch(/<(script|link|iframe|object|embed|img)\b/i);
    // Hostile state: no tag survives escaping, so nothing can load.
    expect(html.replace(anchors, '')).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/@import|url\s*\(/i);
    expect(html).not.toMatch(/<(script|link|iframe|object|embed|img)\b/i);
  });

  test('a title naming the campaign, inline CSS with theme tokens and a dark-mode block', () => {
    expect(html).toStartWith('<!doctype html>');
    expect(html).toContain('<title>Blackhole status — acme/widgets</title>');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toMatch(/<style>[\s\S]*:root\s*\{[\s\S]*--bg:/);
    expect(html).toContain('@media (prefers-color-scheme: dark)');
  });

  test('sections appear in the required order, after the banner, with details last', () => {
    const order = ['In progress', 'Waiting on you', 'Waiting on something else', 'Up next', 'Recently done', 'Host and environment', 'Recent events'].map((h) =>
      html.indexOf(`<h2>${h}`),
    );
    expect(html.indexOf('class="banner')).toBeLessThan(order[0]);
    expect(html.indexOf('<details>')).toBeGreaterThan(order[4]);
    expect(html.indexOf('<details>')).toBeLessThan(order[5]);
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('owner gates show their next step; other blocked groups show their count and issue numbers', () => {
    expect(html).toContain('Owner: approve the plan');
    expect(html).toMatch(/Dependency \/ upstream[\s\S]{0,80}>1<[\s\S]{0,200}#3/);
    expect(html).toContain('#9');
  });

  test('host notes and pace line are shown', () => {
    expect(html).toContain('pace: GO (session 12%)');
    expect(html).toContain('Issues per merged pull request, last 7 days: not read');
    expect(html).toContain('host note');
  });

  test('an unrecorded scope prints the shared label, never "Scope not recorded"', () => {
    const scopeOf = (config: Record<string, unknown>) => {
      const page = renderStatusHtml(report({ issues: {} }, { config: { repo: 'acme/widgets', ...config } }));
      const from = page.indexOf('<h2>Scope');
      const to = page.indexOf('<h2>', from + 1);
      return page.slice(from, to === -1 ? undefined : to);
    };
    const milestone = scopeOf({ scope_milestone: 'v2' });
    expect(milestone).toContain('milestone v2');
    expect(milestone).not.toContain('Scope not recorded');
    expect(scopeOf({ scope_labels: ['a', 'b'] })).toContain('labels a, b');
    expect(scopeOf({})).toContain('all open issues');
  });

  test('empty campaign still renders every section with an empty-state line', () => {
    const page = renderStatusHtml(report({ issues: {} }, { config: {}, checkpointBody: '', paceLine: null, hostNotes: [] }));
    expect(page).toContain('<title>Blackhole status — all open issues</title>');
    expect((page.match(/class="empty"/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
});

describe('renderStatusHtml — Ready to merge', () => {
  const READY: QueueJson = {
    issues: { '7': { title: HOSTILE, status: 'in-flight', phase: 'review', pr: 21, notes: 'delivered-at-LGTM (leave-open)' } },
  };
  const html = renderStatusHtml(report(READY));

  test('lists the PR with count badge, PR and Files links, title and verdict line', () => {
    expect(html).toMatch(/<h2>Waiting on you <span class="count">1<\/span><\/h2>/);
    expect(html).toContain('acme/widgets#21');
    expect(html).toContain('<a href="https://github.com/acme/widgets/pull/21" target="_blank" rel="noopener">Open PR ↗</a>');
    expect(html).toContain('<a href="https://github.com/acme/widgets/pull/21/files" target="_blank" rel="noopener">Files changed ↗</a>');
    expect(html).toContain('LGTM · CI green · no conflict');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('it sits in Waiting on you, above Up next', () => {
    expect(html.indexOf('<h2>Waiting on you')).toBeLessThan(html.indexOf('acme/widgets#21'));
    expect(html.indexOf('acme/widgets#21')).toBeLessThan(html.indexOf('<h2>Up next'));
  });

  test('anchors are the only links: nothing else loads from the network', () => {
    // Benign title: hostile text is escaped but stays readable (` src=x`) and would false-match the scan.
    const benign: QueueJson = { issues: { '7': { ...READY.issues!['7'], title: 'plain' } } };
    const rest = renderStatusHtml(report(benign, { ledger: { findings: [] }, checkpointBody: '' })).replace(/<a href="[^"]*"[^>]*>[^<]*<\/a>/g, '');
    expect(rest).not.toMatch(/https?:\/\//i);
    expect(rest).not.toMatch(/\s(src|href|srcset|action|poster|data)\s*=/i);
    expect(rest).not.toMatch(/<(script|link|iframe|object|embed|img)\b/i);
  });

  test('empty state', () => {
    expect(renderStatusHtml(report({ issues: {} }))).toContain('Nothing is waiting on you.');
  });

  test('a pull request that closes several issues waits on the owner once, everywhere on the page', () => {
    const shared = (title: string, notes: string) => ({ title, status: 'in-flight', phase: 'review', pr: 50, notes });
    const r = report({ issues: { '1': shared('First', 'delivered-at-LGTM (leave-open)'), '2': shared('Second', 'needs-chef: workflows') } });
    const html = renderStatusHtml(r);
    expect(r.state).toMatchObject({ kind: 'waiting_on_you', reason: '1 waiting on you' });
    expect(r.moves).toHaveLength(1);
    const section = html.slice(html.indexOf('Waiting on you <span class="count">'));
    expect(section).toStartWith('Waiting on you <span class="count">1</span>');
    const row = section.slice(section.indexOf('<li>'), section.indexOf('</li>'));
    expect(row).toContain('First <span class="meta">#1</span>');
    expect(row).toContain('Second <span class="meta">#2</span>');
    expect(row).toContain('workflows');
  });

  test('a non-http(s) or hostile pr_url is never rendered as a link; href values are escaped', () => {
    const base = report(READY);
    const mk = (pr_url: string | null) => renderStatusHtml({ ...base, ready_to_merge: [{ ...base.ready_to_merge[0], pr_url }] });
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x/y', '//evil/x']) {
      const page = mk(bad);
      expect(page).not.toContain(`href="${bad}`);
      expect(page).not.toContain('Open PR ↗');
    }
    const unlinked = mk(null);
    expect(unlinked).not.toContain('Open PR ↗');
    expect(unlinked).not.toContain('Files changed ↗');
    expect(unlinked).toContain(`<span class="num">${base.campaign.repo}#${base.ready_to_merge[0].pr}</span><div>`);
    const quoted = mk('https://github.com/a/b/pull/1"><script>x</script>');
    expect(quoted).not.toContain('<script>');
    expect(quoted).toContain('&quot;&gt;&lt;script&gt;');
  });
});

describe('renderStatusHtml — state banner', () => {
  const NOW = '2026-11-12T12:00:00.000Z';
  const page = (queue: QueueJson, extra: Partial<Parameters<typeof buildStatusReport>[0]> = {}) =>
    renderStatusHtml(
      report(queue, {
        generatedAt: NOW,
        checkpoint: { orchestrator_turn_id: 151, refreshed_at: '2026-11-12T11:56:00.000Z' },
        ...extra,
      }),
    );
  const mainStart = (html: string) => html.slice(html.indexOf('<main>'), html.indexOf('<main>') + 900);

  test('is the first thing in <main>: turn, state, last activity relative and UTC, next action', () => {
    const html = page(
      { refreshed_at: '2026-11-12T11:55:00.000Z', issues: { '2': { title: 'm', status: 'in-flight', phase: 'implement' } } },
      { checkpointBody: '## In-flight workers\n\n- implementer on #2\n- reviewer on #3\n' },
    );
    const top = mainStart(html);
    expect(top).toContain('class="banner state-running"');
    expect(top).toContain('Turn 151');
    expect(top).toContain('acme/widgets');
    expect(top).toContain('RUNNING');
    expect(top).toContain('2 workers active');
    expect(top).toContain('Last activity: 4 min ago (2026-11-12 11:56 UTC)');
    expect(top).toContain('Your next action: Nothing — the campaign is running on its own.');
  });

  test('WAITING ON YOU shows the owner next action', () => {
    const html = page({ issues: { '1': { title: 'gate', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' } } });
    expect(mainStart(html)).toContain('WAITING ON YOU');
    expect(mainStart(html)).toContain('Your next action: Owner: approve the plan (#1)');
  });

  test('STALE overrides RUNNING and says the state is old', () => {
    const html = page(
      { refreshed_at: '2026-11-11T19:00:00.000Z', issues: { '2': { title: 'm', status: 'in-flight', phase: 'implement' } } },
      { checkpoint: { orchestrator_turn_id: 151, refreshed_at: '2026-11-11T18:00:00.000Z' } },
    );
    const top = mainStart(html);
    expect(top).toContain('state-stale');
    expect(top).toContain('STALE');
    expect(top).not.toContain('RUNNING —');
    expect(top).toContain('state last written 17h ago, so what follows may be out of date');
  });

  test('every state kind gets a class that the stylesheet defines', () => {
    const cases: Array<[string, QueueJson, Partial<Parameters<typeof buildStatusReport>[0]>]> = [
      ['state-running', { issues: { '2': { title: 'm', status: 'in-flight', phase: 'plan' } } }, {}],
      ['state-waiting-on-you', { issues: { '1': { title: 'g', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' } } }, {}],
      ['state-idle', { issues: { '4': { title: 'n', status: 'ready' } } }, {}],
      ['state-done', { issues: { '4': { title: 'n', status: 'merged', pr: 1 } } }, {}],
      ['state-stale', { issues: { '2': { title: 'm', status: 'in-flight' } } }, { checkpoint: { orchestrator_turn_id: 1, refreshed_at: '2026-11-01T00:00:00.000Z' } }],
    ];
    for (const [cls, queue, extra] of cases) {
      const html = page(queue, extra);
      expect(html).toContain(`class="banner ${cls}"`);
      expect(html).toContain(`.${cls} `);
    }
  });

  test('the last-activity UTC time is formatted from the parsed date', () => {
    const html = page({ issues: {} }, { checkpoint: { orchestrator_turn_id: 1, refreshed_at: '2026-11-12T11:56:00+02:00' } });
    expect(html).toContain('(2026-11-12 09:56 UTC)');
  });

  test('IDLE and DONE render their own banners', () => {
    expect(mainStart(page({ issues: { '4': { title: 'n', status: 'ready', phase: 'handle' } } }))).toContain('IDLE');
    expect(mainStart(page({ issues: { '4': { title: 'n', status: 'merged', pr: 1 } } }))).toContain('DONE');
  });

  test('a hostile repo name or note cannot break out of the banner', () => {
    const html = page(
      { issues: { '1': { title: 'g', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' } } },
      { config: { repo: '<script>x</script>' } },
    );
    expect(html).not.toContain('<script>');
  });
});

describe('renderStatusHtml — section content', () => {
  const Q: QueueJson = {
    issues: {
      '1': { title: 'gate', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' },
      '2': { title: 'motion', status: 'in-flight', phase: 'implement', pr: 9 },
      '3': { title: 'rev', status: 'in-flight', phase: 'review', pr: 10 },
      '4': { title: 'next', status: 'ready', phase: 'handle' },
      '5': { title: 'odd', status: 'blocked', phase: 'handle', notes: 'needs vendor answer <b>x</b>' },
      '6': { title: 'old', status: 'merged', pr: 50 },
    },
  };
  const html = renderStatusHtml(report(Q));
  const between = (a: string, b: string) => html.slice(html.indexOf(a), html.indexOf(b));

  test('In progress lists in-flight and in-review issues with their next step', () => {
    const s = between('<h2>In progress', '<h2>Waiting on you');
    expect(s).toContain('#2');
    expect(s).toContain('#3');
    expect(s).toContain('Implement: update PR #9');
  });

  test('Waiting on you lists the owner gate', () => {
    expect(between('<h2>Waiting on you', '<h2>Waiting on something else')).toContain('Owner: approve the plan');
  });

  test('Waiting on something else shows the note of an `other` blocked item, escaped', () => {
    const s = between('<h2>Waiting on something else', '<h2>Up next');
    expect(s).toContain('#5');
    expect(s).toContain('needs vendor answer &lt;b&gt;x&lt;/b&gt;');
    expect(s).not.toContain('awaiting-plan-approval');
  });

  test('Up next lists the ready set and Recently done the merged items', () => {
    expect(between('<h2>Up next', '<h2>Recently done')).toContain('#4');
    expect(between('<h2>Recently done', '<details>')).toContain('#6');
  });

  test('details is a native element and the page still ships no script', () => {
    expect(html).toContain('<details>');
    expect(html).toContain('<summary>Details</summary>');
    expect(html).not.toMatch(/<script/i);
  });
});

describe('renderStatusHtml — owner items and workers', () => {
  const NOTE = 'PR #4872 (MCP-8 write path) needs your approving review; standing auth does not cover it';
  const q: QueueJson = {
    issues: { '4206': { title: 'MCP-8', status: 'blocked', phase: 'review', pr: 4872, notes: `awaiting-owner-review: ${NOTE}` } },
  };

  test('an owner item shows its note as the detail, not the generic gate line', () => {
    const html = renderStatusHtml(report(q, { generatedAt: '2026-11-11T12:00:00.000Z' }));
    const owner = html.slice(html.indexOf('<h2>Waiting on you'), html.indexOf('<h2>Waiting on something else'));
    expect(owner).toContain('needs your approving review');
    expect(owner).not.toContain('Owner: clear awaiting-owner-review');
    expect(html).toContain(`Your next action: ${NOTE} (#4206)`);
  });

  test('a bare `none` under In-flight workers shows no worker line in Details', () => {
    const html = renderStatusHtml(report(q, { checkpointBody: '## In-flight workers\n\nnone\n' }));
    expect(html).not.toContain('Active workers');
    expect(html).not.toContain('RUNNING');
  });
});

describe('renderStatusHtml — Waiting on something else is grouped by reason class', () => {
  const lane = { status: 'blocked', labels: ['in-progress:cursor'], notes: 'cursor lane: not ours, skipped' };
  const issues: QueueJson['issues'] = {};
  for (let n = 100; n < 110; n++) issues[String(n)] = { ...lane, title: `cursor ${n}` };
  for (let n = 200; n < 204; n++) issues[String(n)] = { title: `track ${n}`, status: 'blocked', notes: 'tracking issue, stays open' };
  issues['300'] = { title: 'hostile <b>x</b>', status: 'blocked', notes: '<script>alert(1)</script>' };
  issues['301'] = { title: 'dep', status: 'blocked', notes: 'upstream: waits for a release' };
  issues['302'] = { title: 'seq', status: 'blocked', notes: 'phases run in sequence' };
  const html = renderStatusHtml(report({ issues }));
  const s = html.slice(html.indexOf('<h2>Waiting on something else'), html.indexOf('<h2>Up next'));

  test('one visible summary line per class, 5 at most, before any details is opened', () => {
    const summaries = s.match(/<summary[^>]*>[\s\S]*?<\/summary>/g) ?? [];
    expect(summaries).toHaveLength(5);
    expect(s.match(/<details/g)).toHaveLength(5);
    expect(s).not.toMatch(/<details[^>]* open/);
  });

  test('each summary carries the class label, its count and only the first 3 items', () => {
    const lane = (s.match(/<summary[^>]*>[\s\S]*?<\/summary>/g) ?? []).find((x) => x.includes('Another lane')) ?? '';
    expect(lane).toContain('>10<');
    expect(lane).toContain('#100');
    expect(lane).toContain('#102');
    expect(lane).not.toContain('#103');
    expect(lane).toContain('7 more');
  });

  test('the full list is inside the details, so no item is dropped', () => {
    for (let n = 100; n < 110; n++) expect(s).toContain(`#${n}`);
    for (let n = 200; n < 204; n++) expect(s).toContain(`#${n}`);
    expect(s).toContain('#300');
  });

  test('all values are escaped and no script is added', () => {
    expect(s).not.toContain('<script>');
    expect(s).not.toContain('<b>x</b>');
    expect(s).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toMatch(/<script/i);
  });
});

describe('renderStatusHtml — class rows', () => {
  const html = renderStatusHtml(
    report({
      issues: {
        '1': { title: 'a', status: 'blocked', notes: 'owner: pick a vendor' },
        '2': { title: 'b', status: 'blocked', notes: 'tracking issue' },
      },
    }),
  );
  const s = html.slice(html.indexOf('<h2>Waiting on something else'), html.indexOf('<h2>Up next'));

  test('a class whose note addresses the owner is rendered open, the others folded', () => {
    expect(s).toMatch(/<details class="cls" open><summary><span class="wait">Other/);
    expect(s).toMatch(/<details class="cls"><summary><span class="wait">Tracking issue/);
  });
  test('class rows reset the global details rule and indent their list', () => {
    expect(html).toMatch(/details\.cls \{[^}]*margin-top: 0/);
    expect(html).toMatch(/details\.cls > ul \{[^}]*margin-left/);
  });
});

describe('renderStatusHtml — the Page layout sections', () => {
  const issues: QueueJson['issues'] = {
    '1': { title: 'gate', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' },
    '2': { title: 'motion', status: 'in-flight', phase: 'review', pr: 9 },
    '6': { title: 'old', status: 'merged', pr: 50 },
  };
  for (let n = 10; n < 16; n++) issues[String(n)] = { title: `todo ${n}`, status: 'ready', phase: 'handle' };
  const r = report({ issues }, { checkpointBody: '## Blocking the run\n\n- Waiting on the vendor <b>API</b>\n' });
  const html = renderStatusHtml(r);
  const between = (a: string, b: string) => html.slice(html.indexOf(a), html.indexOf(b));

  test('Your move, Blocking the run, the stage board and Workstreams come before Scope, in that order', () => {
    const order = ['Your move', 'Blocking the run', 'Stage board', 'Decisions <span', 'Workstreams', 'Scope', 'Config', 'In progress'].map((h) =>
      html.indexOf(`<h2>${h}`),
    );
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('Your move lists every move of the report, each a link when it has one', () => {
    const s = between('<h2>Your move', '<h2>Blocking the run');
    expect(r.moves.length).toBeGreaterThan(0);
    for (const m of r.moves) expect(s).toContain(escapeHtml(m.text));
    expect(s).toContain('<ol');
  });

  test('Blocking the run shows the checkpoint lines, escaped', () => {
    const s = between('<h2>Blocking the run', '<h2>Stage board');
    expect(s).toContain('Waiting on the vendor &lt;b&gt;API&lt;/b&gt;');
  });

  test('the board has five columns with the report counts, four cards each and the rest folded', () => {
    const s = between('<h2>Stage board', '<h2>Workstreams');
    const c = r.stage_counts;
    for (const [n, label] of [[c.in_review, 'in review'], [c.blocked, 'blocked'], [c.not_started, 'not started'], [c.parked, 'parked'], [c.done, 'done']] as const) {
      expect(s).toContain(`<h3><b>${n}</b> ${label}</h3>`);
    }
    expect(c.not_started).toBe(7);
    expect(s).toContain('<summary>3 more</summary>');
    for (const card of r.board) expect(s).toContain(`#${card.ref}`);
    expect(s).toContain('Nothing here.');
  });

  test('Workstreams has one row per stream with its counts and next card', () => {
    const s = between('<h2>Workstreams', '<h2>Scope');
    for (const row of r.streams) {
      expect(s).toContain(`<th scope="row">${escapeHtml(row.stream)}</th>`);
      expect(s).toContain(escapeHtml(row.next));
    }
  });

  test('empty campaign: each new section has its empty line', () => {
    const page = renderStatusHtml(report({ issues: {} }, { checkpointBody: '## Blocking the run\n\nnone\n' }));
    expect(page).toContain('Nothing is waiting on you.');
    expect(page).toContain('Nothing blocks the run.');
    expect(page).toContain('No workstream yet: the queue is empty.');
  });
});

describe('Your move — concept approvals', () => {
  const CONCEPTS = [
  { id: 'PD-7', issue: 2, title: 'motion', url: 'https://github.com/acme/widgets/issues/2' },
  { id: 'PD-8', issue: 9, title: 'next <b>', url: null },
];
  const withConcepts = { ...fixtureReport(), concept_approvals: CONCEPTS };
  const panel = (r: StatusReport): string => {
    const h = renderStatusHtml(r);
    const start = h.indexOf('<h2>Your move');
    return h.slice(start, h.indexOf('</section>', start));
  };

  test('the count line and one row per approval follow the moves, each a link when it has a url', () => {
    const s = panel(withConcepts);
    expect(s).toContain('awaiting your concept approval: 2');
    expect(s.indexOf('</ol>')).toBeLessThan(s.indexOf('awaiting your concept approval: 2'));
    expect(s).toContain('href="https://github.com/acme/widgets/issues/2"');
    expect(s.match(/<a [^>]*href=/g)!.length).toBe(fixtureReport().moves.filter((m) => m.url).length + 1);
    expect(s).toContain('#9 next &lt;b&gt;');
  });

  test('at zero nothing is added and the panel equals the pre-change panel', () => {
    const s = panel(fixtureReport());
    expect(s).not.toContain('concept approval');
    expect(s).not.toContain('class="concepts"');
  });

  test('only concept approvals pending still hides the empty line', () => {
    const s = panel({ ...fixtureReport(), moves: [], concept_approvals: CONCEPTS });
    expect(s).not.toContain('Nothing is waiting on you.');
    expect(s).toContain('awaiting your concept approval: 2');
  });

  test('the rows add no new section, pill or uppercase label', () => {
    const s = panel(withConcepts);
    expect(s).not.toContain('<section');
    expect(s).not.toContain('<h2>awaiting');
    expect(s).not.toContain('pill');
  });
});

describe('renderStatusHtml — the Decisions panel below the stage board', () => {
  const owner = (n: number, text: string, issues: number[] = [], kind = 'owner'): DecisionRecord => ({
    id: `${kind}:${n}`, kind, at: `2026-11-${String(10 + (n % 15)).padStart(2, '0')}T00:00:00Z`, actor: 'owner', repo: 'acme/widgets',
    refs: { issues, prs: [] }, text, reason: null, outcome: null, pareto: null, source: { store: 'fixture', locator: String(n) },
  });
  const withJournal = (journal: DecisionJournal) => renderStatusHtml(report(QUEUE_BENIGN, { decisionJournal: journal }));
  const panelOf = (html: string) => html.slice(html.indexOf('<section id="decisions">'), html.indexOf('</section>', html.indexOf('<section id="decisions">')));

  test('Decisions sits between the Stage board and Workstreams, and "Your decisions" is gone', () => {
    const html = renderStatusHtml(fixtureReport());
    const at = ['<h2>Stage board', '<section id="decisions">', '<h2>Workstreams'].map((h) => html.indexOf(h));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toContain('Your decisions');
  });

  test('the default view leaves route records out and keeps every other kind', () => {
    const panel = panelOf(renderStatusHtml(fixtureReport()));
    expect(panel).not.toContain('needs_design: false, plan_mode: quick');
    for (const text of ['Reuse the existing cache', 'Defer the cosmetic cleanup', 'Ship the gate as a draft?', 'Leave every PR open for review']) expect(panel).toContain(text);
  });

  test('a record text carrying markup renders as text only', () => {
    const panel = panelOf(withJournal({ skipped: 0, records: [owner(1, '<script>alert(1)</script><img src=x onerror=alert(2)>', [1])] }));
    expect(panel).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(panel).not.toContain('<script>');
    expect(panel).not.toContain('<img');
  });

  test('ten rows show, the rest fold into a native details, and a skipped count is stated only above zero', () => {
    const many = Array.from({ length: 13 }, (_, i) => owner(i, `row ${i}`));
    const panel = panelOf(withJournal({ skipped: 2, records: many }));
    expect(panel).toContain('<details class="more"><summary>3 more</summary>');
    expect(panel).toContain('2 records skipped');
    expect(panelOf(withJournal({ skipped: 0, records: many.slice(0, 2) }))).not.toContain('skipped');
    expect(panelOf(withJournal({ skipped: 0, records: [] }))).toContain('No decision recorded yet.');
  });

  test('a board card with records links to the panel with its count, and a card with none shows nothing', () => {
    const html = renderStatusHtml(fixtureReport());
    expect(html).toContain('<a href="#decisions">2 decisions</a>');
    expect(html).toContain('<a href="#decisions">1 decision</a>');
    expect(html.match(/<a href="#decisions">/g)).toHaveLength(3);
  });

  test('a board card count equals the capped rows its link opens, once the cap is exceeded', () => {
    const over = DECISION_ROWS_CAP + 5;
    const r = report(QUEUE_BENIGN, { decisionJournal: { skipped: 0, records: Array.from({ length: over }, (_, i) => owner(i, `row ${i}`, [4])) } });
    const shown = r.decisions.filter((d) => d.kind !== 'route' && d.issues.includes(4));
    expect(shown).toHaveLength(DECISION_ROWS_CAP);
    expect(r.board.find((c) => c.issue === 4)?.decisions).toBe(shown.length);
  });

  test('the page never carries the text of a security finding the journal omits', () => {
    withTempDir('html-sec', (root) => {
      const dir = path.join(root, '.blackhole');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme/widgets' }));
      fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ findings: [
        { id: 'F-1', vcode: 'V-SEC-03', summary: 'unique-secret-summary-xyz', reason: 'unique-secret-reason-xyz', issue_ref: 4, status: 'deferred', gain: 5, effort: 5, priority: 30, updated_at: '2026-11-27T00:00:00Z' },
      ] }));
      const journal = buildDecisionJournal(dir);
      expect(journal.records.some((r) => r.kind === 'pareto')).toBe(true);
      const html = withJournal(journal);
      expect(html).not.toContain('unique-secret-summary-xyz');
      expect(html).not.toContain('unique-secret-reason-xyz');
    });
  });

  test('the fixture journal holds a route record, so the route exclusion above is exercised', () => {
    expect(FIXTURE_JOURNAL.records.some((r) => r.kind === 'route')).toBe(true);
  });

  test('status collection and HTML rendering accept pace-log.jsonl rows without a pace field (ADR-148 step 1)', async () => {
    const { collectStatusReport } = await import('./collect.ts');
    const { decideScale } = await import('../scale.ts');
    await withTempDir('html-no-pace-log', async (root) => {
      const dir = path.join(root, '.blackhole');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', merge_mode: 'immediate' }));
      fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: {} }));
      fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ findings: [] }));
      fs.writeFileSync(path.join(dir, 'campaign-checkpoint.md'), '---\norchestrator_turn_id: 1\n---\n');
      const scale = decideScale({ live: 0, ready: 3, parallel_max: 4 });
      fs.writeFileSync(
        path.join(dir, 'pace-log.jsonl'),
        `${JSON.stringify({
          at: '2026-12-29T10:00:00.000Z',
          planned: 3,
          resource: { verdict: 'go', batch_size: 3, reasons: [] },
          usage: { verdict: 'GO', workers: 3, five_hour_pct: 20, weekly_pct: 30, wake_at: null },
          scale,
          effective: 3,
          rate_limit_stop: false,
          reasons: ['stop lines clear'],
        })}\n`,
      );
      const { report: collected, host } = await collectStatusReport(dir, true, '2026-12-29T10:05:00.000Z');
      expect(host.pace).toContain('usage GO');
      expect(collected.host.pace).toContain('usage GO');
      const html = renderStatusHtml(collected);
      expect(html).toContain('usage GO');
      expect(html).not.toContain('Pace: no record yet');
    });
  });

  test('the Decisions footnote points to scripts/decision-journal.ts --include-archives and --kind route, not --json', () => {
    const panel = panelOf(renderStatusHtml(fixtureReport()));
    expect(panel).toContain('scripts/decision-journal.ts --include-archives');
    expect(panel).toContain('--kind route');
    expect(panel).toContain('--since');
    expect(panel).not.toContain('full journal');
    expect(panel).not.toContain('campaign-status.ts --json');
  });
});

describe('renderStatusHtml — R-006 layout, visual rules, and snapshot freshness', () => {
  const html = renderStatusHtml(fixtureReport());
  const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

  test('header carries one progress bar with done/total width, fill rule, count colours, and render timestamp', () => {
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    expect(header.match(/class="progress"/g)).toHaveLength(1);
    expect(html.match(/class="progress"/g)).toHaveLength(1);
    // FIXTURE_QUEUE has 1 merged out of 10 items = 10%.
    expect(header).toContain('class="progress-fill" style="width:10%"');
    expect(style).toMatch(/\.progress-fill\s*\{[^}]*display:\s*block[^}]*height:\s*100%[^}]*background:\s*var\(--ok\)/);
    expect(style).toMatch(/\.counts\s+b\.t-ok\s*\{\s*color:\s*var\(--ok\);?\s*\}/);
    expect(style).toMatch(/\.counts\s+b\.t-info\s*\{\s*color:\s*var\(--info\);?\s*\}/);
    expect(style).toMatch(/\.counts\s+b\.t-warn\s*\{\s*color:\s*var\(--warn\);?\s*\}/);
    expect(header).toContain('<b class="t-ok">');
    expect(header).toContain('<b class="t-info">');
    expect(header).toContain('<b class="t-warn">');
    expect(header).toContain('Rendered: 2026-11-11 12:00 UTC (stale after 2h)');
    const emptyHeader = renderStatusHtml(report({ issues: {} })).match(/<header[\s\S]*?<\/header>/)?.[0] ?? '';
    expect(emptyHeader).toContain('class="progress-fill" style="width:0%"');
  });

  test('Your move sits beside Blocking the run in a two-column container and sections are pale panels', () => {
    const twoColStart = html.indexOf('<div class="two-col">');
    const twoColEnd = html.indexOf('</div>', twoColStart);
    expect(twoColStart).toBeGreaterThan(0);
    const twoCol = html.slice(twoColStart, twoColEnd);
    expect(twoCol).toContain('<section class="panel-move"><h2>Your move');
    expect(twoCol).toContain('<section><h2>Blocking the run');
    expect(style).toContain('.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr))');
    expect(style).toMatch(/(?:^|\n)\s*section\s*\{[^}]*background:\s*var\(--panel\)[^}]*border:\s*1px solid var\(--border\)[^}]*border-radius:\s*8px/);
    expect(style).toMatch(/\.panel-move\s*\{\s*background:\s*var\(--move-bg\);?\s*\}/);
  });

  test('stage board uses a five-column grid, pale panel columns, and plain bordered cards', () => {
    expect(style).toContain('.board { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr))');
    expect(style).toMatch(/\.col \{[^}]*background: var\(--panel\)[^}]*border: 1px solid var\(--border\)[^}]*border-radius: 8px/);
    expect(style).toMatch(/\.cards > li \{[^}]*background: var\(--card\)[^}]*border: 1px solid var\(--border\)[^}]*border-radius: 6px/);
    expect(html.match(/class="col col-/g)).toHaveLength(5);
  });

  test('enforces R-006 bans: no coloured borders on any edge, pill radii, uppercase letter-spacing, dashed outlines, gradients, shadows, emoji, or status-coloured links', () => {
    // Every border declaration (shorthand or single edge) may only be the neutral 1px var(--border) line or 0.
    const borders = [...style.matchAll(/(?<![-\w])border(?:-(?:top|right|bottom|left))?(?:-(?:color|width|style))?\s*:\s*([^;}]+)/g)]
      .map((m) => m[1].trim());
    expect(borders.length).toBeGreaterThan(0);
    expect(borders.filter((b) => b !== '1px solid var(--border)' && b !== '0')).toEqual([]);
    expect(style).not.toContain('border-left');

    // Small radii only (<= 8px): refuse pill radii (999px, 9999px, 50%, 9px+).
    expect(style).not.toMatch(/border-radius\s*:\s*(?:999\d*|50%)/);
    const radii = [...style.matchAll(/border-radius\s*:\s*([^;}]+)/g)].map((m) => m[1].trim());
    expect(radii.length).toBeGreaterThan(0);
    expect(radii.filter((r) => !/^(?:0|[1-8]px)$/.test(r))).toEqual([]);

    // Status colours sit on numbers and status words only, never on links or generic next-step lines.
    expect(style).toMatch(/(?:^|\n)\s*a\s*\{[^}]*color:\s*inherit/);
    expect(style).not.toMatch(/(?:^|\n)\s*a\s*\{[^}]*color:\s*var\(--info\)/);
    expect(style).not.toMatch(/\.next\s*\{[^}]*color:\s*var\(--info\)/);

    expect(style).not.toContain('text-transform');
    expect(style).not.toContain('letter-spacing');
    expect(style).not.toContain('dashed');
    expect(style).not.toContain('gradient');
    expect(style).not.toContain('box-shadow');
    expect(style).not.toContain('text-shadow');
    expect(html).not.toMatch(/\p{Emoji_Presentation}/u);
    expect(html).not.toContain('⚠');
  });
});
