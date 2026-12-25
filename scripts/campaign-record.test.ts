import * as os from 'os';
import { collectStatusReport } from './lib/campaign-status/collect.ts';
import { conceptApprovalsFor } from './lib/concept-approval.ts';
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runRecord } from './campaign-record.ts';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'campaign-record.ts');

const withCampaign = (fn: (campaignDir: string) => void) => {
  const dir = makeTempDir('campaign-record-cli');
  const campaignDir = path.join(dir, '.blackhole');
  try {
    fs.mkdirSync(campaignDir, { recursive: true });
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
    fn(campaignDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('campaign-record CLI', () => {
  test('records scope, decision, park, and resolve via runRecord', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const scopeOut = runRecord(['scope', '--kind', 'in', '--text', 'Only auth issues', '--campaign-dir', campaignDir], now);
      expect(scopeOut).toContain('Scope: in — Only auth issues (1 entries)');

      const decOut = runRecord(['decision', '--text', 'Keep squash merge', '--refs', '12', '--campaign-dir', campaignDir], now);
      expect(decOut).toContain('Decision 2026-06-01: Keep squash merge (1 recorded)');

      const parkOut = runRecord(
        ['park', '--question', 'Ship v2?', '--options', 'Yes: ships now|No', '--recommended', 'Yes', '--refs', '12', '--campaign-dir', campaignDir],
        now,
      );
      expect(parkOut).toContain('Parked PD-1: Ship v2?');

      const resolveOut = runRecord(['resolve', '--id', 'PD-1', '--answer', 'Yes', '--campaign-dir', campaignDir], now);
      expect(resolveOut).toContain('Resolved PD-1 → Yes');
    });
  });

  test('CLI exits 1 on unknown or retired subcommand', () => {
    withCampaign((campaignDir) => {
      const retired = spawnSync('bun', ['run', script, 'sleep', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(retired.status).toBe(1);
      expect(retired.stderr).toContain('retired');

      const unknown = spawnSync('bun', ['run', script, 'bogus', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain('Unknown subcommand');
    });
  });

  test('CLI ask subcommand exits 0 and prints a valid routing mode', () => {
    withCampaign((campaignDir) => {
      const r = spawnSync('bun', ['run', script, 'ask', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(r.status).toBe(0);
      expect(['ask', 'park', 'recommended']).toContain(r.stdout.trim());
    });
  });
});

describe('concurrent campaign-record calls (#2957)', () => {
  const inParallel = (campaignDir: string, calls: string[][]) =>
    Promise.all(
      calls.map(async (args) => {
        const child = Bun.spawn([process.execPath, script, ...args, '--campaign-dir', campaignDir], { stdout: 'pipe', stderr: 'pipe' });
        const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
        return { code, stderr };
      }),
    );
  const rows = (campaignDir: string, file: string) => (JSON.parse(fs.readFileSync(path.join(campaignDir, file), 'utf-8')) as { decisions: unknown[] }).decisions;

  test('parallel decisions, parks and resolves lose nothing', async () => {
    const campaignDir = makeTempDir('campaign-record-parallel');
    try {
      const numbers = [1, 2, 3, 4, 5, 6];
      for (let round = 0; round < 3; round++) {
        const answered = rows.bind(null, campaignDir, 'owner-decisions.json');
        const before = round === 0 ? 0 : answered().length;
        const parked = await inParallel(campaignDir, numbers.map((n) => ['park', '--question', `Q${round}-${n}?`, '--options', 'Yes|No', '--recommended', 'Yes']));
        expect(parked.filter((r) => r.code !== 0)).toEqual([]);
        const ids = (rows(campaignDir, 'pending-decisions.json') as { id: string }[]).map((d) => d.id);
        expect(ids).toHaveLength(numbers.length);
        const done = await inParallel(campaignDir, [
          ...ids.map((id) => ['resolve', '--id', id, '--answer', 'Yes']),
          ...numbers.map((n) => ['decision', '--text', `hold ${round}-${n}`]),
        ]);
        expect(done.filter((r) => r.code !== 0)).toEqual([]);
        expect(rows(campaignDir, 'pending-decisions.json')).toEqual([]);
        expect(answered()).toHaveLength(before + 2 * numbers.length);
      }
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
    }
  }, 60_000);

  test('a lock held by a live process makes a write fail, naming the holder', () => {
    const campaignDir = makeTempDir('campaign-record-held');
    try {
      fs.mkdirSync(path.join(campaignDir, '.tmp'));
      fs.writeFileSync(path.join(campaignDir, '.tmp', 'decisions.lock'), JSON.stringify({ pid: process.pid, acquired_at: Date.now() }));
      const r = spawnSync(process.execPath, [script, 'decision', '--text', 'hold', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(`held by pid ${process.pid}`);
      expect(fs.existsSync(path.join(campaignDir, 'owner-decisions.json'))).toBe(false);
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('resolving a parked design', () => {
  const resolveDesign = (campaignDir: string, route: object, answer: string) => {
    fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: { '7': { route } } }));
    runRecord(['park', '--question', 'Ship the design?', '--options', 'Approve|Reject', '--recommended', 'Approve', '--refs', '7', '--gate', 'design-approval', '--campaign-dir', campaignDir]);
    runRecord(['resolve', '--id', 'PD-1', '--answer', answer, '--campaign-dir', campaignDir]);
    return (JSON.parse(fs.readFileSync(path.join(campaignDir, 'owner-decisions.json'), 'utf-8')) as { decisions: { concept_approval?: unknown }[] }).decisions[0].concept_approval;
  };

  test('design-approval records the concept approval the dispatch gate reads', () => {
    withCampaign((campaignDir) => {
      expect(resolveDesign(campaignDir, { needs_design: true, body_hash: 'abc' }, 'Approve')).toEqual({ issue: 7, body_hash: 'abc' });
    });
  });

  test('design-approval records the approval of a design run for low confidence', () => {
    withCampaign((campaignDir) => {
      expect(resolveDesign(campaignDir, { needs_design: false, confidence: { design: 55 }, body_hash: 'abc' }, 'Approve')).toEqual({ issue: 7, body_hash: 'abc' });
    });
  });

  test('a rejection records none', () => {
    withCampaign((campaignDir) => {
      expect(resolveDesign(campaignDir, { needs_design: true, body_hash: 'abc' }, 'Reject')).toBeUndefined();
    });
  });

  test('a design-approval on an issue with no design route (a plan-time UI gate) records none and resolves', () => {
    withCampaign((campaignDir) => {
      expect(resolveDesign(campaignDir, { ui: true }, 'Approve')).toBeUndefined();
    });
  });
});

describe('which answers approve a design', () => {
  const rows = (campaignDir: string) => (JSON.parse(fs.readFileSync(path.join(campaignDir, 'owner-decisions.json'), 'utf-8')) as { decisions: { concept_approval?: { issue: number; body_hash: string } }[] }).decisions;
  const approvals = (campaignDir: string) => rows(campaignDir).flatMap((d) => (d.concept_approval ? [d.concept_approval] : []));
  const queueOf = (campaignDir: string, issues: Record<string, object>) =>
    fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: Object.fromEntries(Object.entries(issues).map(([n, route]) => [n, { route }])) }));
  const park = (campaignDir: string, gate: string, refs = '7') =>
    runRecord(['park', '--question', 'Ship the design?', '--options', 'Approve|Revise|Reject', '--recommended', 'Approve', '--refs', refs, '--gate', gate, '--campaign-dir', campaignDir]);
  const resolve = (campaignDir: string, answer: string) => runRecord(['resolve', '--id', 'PD-1', '--answer', answer, '--campaign-dir', campaignDir]);
  const design = { needs_design: true, body_hash: 'abc' };

  test.each([
    ['design-approval', 'Revise'], ['design-approval', 'Not yet'], ['design-approval', 'Later'], ['design-approval', 'Option B instead'],
    ['design-approval', 'Wait, I have questions'], ['concept-approval', 'Revise'], ['concept-approval', 'Option B instead'],
  ])('%s answered "%s" records no approval', (gate, answer) => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': design });
      park(campaignDir, gate);
      expect(resolve(campaignDir, answer)).toContain('No design approval recorded');
      expect(approvals(campaignDir)).toEqual([]);
    });
  });

  test('a choice between options approves when the label says so', () => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': design });
      park(campaignDir, 'concept-approval');
      resolve(campaignDir, 'Approve option B');
      expect(approvals(campaignDir)).toEqual([{ issue: 7, body_hash: 'abc' }]);
    });
  });

  const loose = ['Go back to the design', 'Go with option B instead', 'OK but change X', 'Ok, pas maintenant', 'Approved? No', 'Yes, but rework section 3 first', 'Confirm: reject', 'Ship nothing yet', 'Approve-with-changes', 'y a-t-il une autre option ?'];
  test.each(loose.flatMap((answer) => [['design-approval', answer], ['concept-approval', answer]]))('%s answered "%s" only starts like an approval: none is recorded', (gate, answer) => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': design });
      park(campaignDir, gate);
      resolve(campaignDir, answer);
      expect(approvals(campaignDir)).toEqual([]);
    });
  });

  test.each([
    ['Revise: split the schema step', 'Revise the design note of #7 with the owner\'s text'],
    ['Reject', 'the owner rejected the design of #7'],
    ['Not yet', 'Ask again about #7'],
  ])('"%s" keeps the issue blocked and says what comes next', (answer, next) => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': design });
      park(campaignDir, 'design-approval');
      const out = resolve(campaignDir, answer);
      expect(out).toContain(next);
      expect(out).not.toContain('Unblock');
    });
  });

  test('a mockup card does not approve the design', () => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': { ...design, ui: true } });
      park(campaignDir, 'mockup');
      resolve(campaignDir, 'Approve');
      expect(approvals(campaignDir)).toEqual([]);
    });
  });

  test('one card over two design issues records both', () => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': design, '8': { needs_brainstorm: true, body_hash: 'def' } });
      park(campaignDir, 'design-approval', '7,8');
      resolve(campaignDir, 'Approve');
      expect(approvals(campaignDir)).toEqual([{ issue: 7, body_hash: 'abc' }, { issue: 8, body_hash: 'def' }]);
    });
  });

  test('an issue with no body hash still gets its answer recorded, without an approval, and is told why', () => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': { needs_design: true } });
      park(campaignDir, 'design-approval');
      expect(resolve(campaignDir, 'Approve')).toContain('No design approval recorded for #7: it has no route.body_hash');
      expect(rows(campaignDir)).toHaveLength(1);
      expect(approvals(campaignDir)).toEqual([]);
    });
  });

  test('the approval covers the body the question was parked on, not a later edit', () => {
    withCampaign((campaignDir) => {
      queueOf(campaignDir, { '7': design });
      park(campaignDir, 'design-approval');
      queueOf(campaignDir, { '7': { ...design, body_hash: 'edited' } });
      expect(resolve(campaignDir, 'Approve')).toContain('#7 changed since the question was parked');
      expect(approvals(campaignDir)).toEqual([{ issue: 7, body_hash: 'abc' }]);
    });
  });
});

test('a late conditional answer on an approved design withdraws the approval', () => {
  withCampaign((campaignDir) => {
    fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'blocked', route: { needs_design: true, body_hash: 'abc' } } } }));
    runRecord(['park', '--question', 'Design of #7?', '--options', 'Approve|Revise|Reject', '--recommended', 'Approve', '--refs', '7', '--gate', 'design-approval', '--campaign-dir', campaignDir]);
    runRecord(['resolve', '--id', 'PD-1', '--answer', 'Approve', '--campaign-dir', campaignDir]);
    runRecord(['resolve', '--id', 'PD-1', '--answer', 'Yes, but rework section 3 first', '--campaign-dir', campaignDir]);
    expect(conceptApprovalsFor(campaignDir, 7)).toEqual([]);
  });
});

test('a late conditional answer on an approved pull request is recorded, so the approval no longer stands', () => {
  withCampaign((campaignDir) => {
    runRecord(['park', '--question', 'Merge PR 7?', '--options', 'Approve|Hold', '--recommended', 'Approve', '--refs', '7', '--campaign-dir', campaignDir]);
    const resolve = (answer: string) => runRecord(['resolve', '--id', 'PD-1', '--answer', answer, '--campaign-dir', campaignDir]);
    resolve('Approve');
    expect(() => resolve('yes, go')).toThrow(/already answered "Approve".*Nothing recorded/);
    resolve('yes, but fix the migration first');
    const rows = JSON.parse(fs.readFileSync(path.join(campaignDir, 'owner-decisions.json'), 'utf-8')).decisions as { answer: string }[];
    expect(rows.map((d) => d.answer)).toEqual(['Approve', 'yes, but fix the migration first']);
  });
});

describe('decide over a design that waits with no parked question', () => {
  const decide = (campaignDir: string, issue: object) => {
    fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'blocked', title: 'Motion', notes: 'awaiting-design-approval', ...issue } } }));
    const round = JSON.parse(runRecord(['decide', '--campaign-dir', campaignDir])) as { cards: { id: string; gate?: string; blocks: number[]; options: { label: string }[] }[][] };
    return round.cards.flat();
  };

  test.each([
    ['a set flag', { needs_design: true, body_hash: 'abc' }],
    ['a design confidence below the threshold', { needs_design: false, confidence: { design: 55 }, body_hash: 'abc' }],
  ])('%s: parks one design card, once, and its Approve records the approval', (_name, route) => {
    withCampaign((campaignDir) => {
      expect(decide(campaignDir, { route })).toMatchObject([{ id: 'PD-1', gate: 'design-approval', blocks: [7], options: [{ label: 'Approve' }, { label: 'Revise' }, { label: 'Reject' }] }]);
      expect(decide(campaignDir, { route }).map((c) => c.id)).toEqual(['PD-1']);
      runRecord(['resolve', '--id', 'PD-1', '--answer', 'Approve', '--campaign-dir', campaignDir]);
      expect(fs.readFileSync(path.join(campaignDir, 'owner-decisions.json'), 'utf-8')).toContain('"body_hash": "abc"');
    });
  });

  test('a plan-time UI gate keeps its blocked-return card', () => {
    withCampaign((campaignDir) => {
      expect(decide(campaignDir, { route: { ui: true } }).map((c) => c.id)).toEqual(['BR-7']);
    });
  });
});

describe('a design the owner did not approve is not asked again', () => {
  const rejected = 'Owner: close the issue, or answer Revise with what to change';
  const revising = 'Campaign: revise the design, then park it again';
  const queue = (campaignDir: string, hash = 'abc') =>
    fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'blocked', title: 'Motion', notes: 'awaiting-design-approval', route: { needs_design: true, body_hash: hash } } } }));
  const decide = (campaignDir: string) => {
    const round = JSON.parse(runRecord(['decide', '--campaign-dir', campaignDir])) as { report: string; cards: { id: string }[][] };
    return { report: round.report, ids: round.cards.flat().map((c) => c.id) };
  };
  const answer = (campaignDir: string, id: string, text: string) => runRecord(['resolve', '--id', id, '--answer', text, '--campaign-dir', campaignDir]);

  test.each([['Reject', rejected], ['Revise: split the schema step', revising]])('"%s": three later rounds give no card and say what comes next', (text, next) => {
    withCampaign((campaignDir) => {
      queue(campaignDir);
      decide(campaignDir);
      answer(campaignDir, 'PD-1', text);
      for (let turn = 0; turn < 3; turn++) {
        const round = decide(campaignDir);
        expect(round.ids).toEqual([]);
        expect(round.report).toContain('#7');
        expect(round.report).toContain(next);
      }
    });
  });

  test('"Revise" on the same card after a rejection hands the design back to the campaign', () => {
    withCampaign((campaignDir) => {
      queue(campaignDir);
      decide(campaignDir);
      answer(campaignDir, 'PD-1', 'Reject');
      answer(campaignDir, 'PD-1', 'Revise: use one table');
      const round = decide(campaignDir);
      expect(round.ids).toEqual([]);
      expect(round.report).toContain(revising);
      expect(round.report).toContain('use one table');
    });
  });

  test('a changed body is asked once', () => {
    withCampaign((campaignDir) => {
      queue(campaignDir);
      decide(campaignDir);
      answer(campaignDir, 'PD-1', 'Reject');
      queue(campaignDir, 'def');
      expect(decide(campaignDir).ids).toHaveLength(1);
      expect(decide(campaignDir).ids).toHaveLength(1);
    });
  });

  test('an unclear answer is asked again with one card', () => {
    withCampaign((campaignDir) => {
      queue(campaignDir);
      decide(campaignDir);
      answer(campaignDir, 'PD-1', 'Not yet');
      expect(decide(campaignDir).ids).toHaveLength(1);
      expect(decide(campaignDir).ids).toHaveLength(1);
    });
  });

  test('a card parked after the revision is asked and its approval recorded', () => {
    withCampaign((campaignDir) => {
      queue(campaignDir);
      decide(campaignDir);
      answer(campaignDir, 'PD-1', 'Revise: split the schema step');
      runRecord(['park', '--question', 'Revised design of #7?', '--options', 'Approve|Revise|Reject', '--recommended', 'Approve', '--refs', '7', '--gate', 'design-approval', '--campaign-dir', campaignDir]);
      const [id] = decide(campaignDir).ids;
      expect(decide(campaignDir).ids).toEqual([id!]);
      answer(campaignDir, id!, 'Approve');
      expect(conceptApprovalsFor(campaignDir, 7)).toEqual([{ issue: 7, body_hash: 'abc' }]);
    });
  });

  test('the status report still prints when the parked decisions are unreadable', async () => {
    const campaignDir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-held-'));
    try {
      fs.writeFileSync(path.join(campaignDir, 'config.json'), '{}');
      fs.writeFileSync(path.join(campaignDir, 'findings-ledger.json'), '{"findings":[]}');
      queue(campaignDir);
      fs.writeFileSync(path.join(campaignDir, 'pending-decisions.json'), '{ broken');
      const { report } = await collectStatusReport(campaignDir, true);
      expect(JSON.stringify(report.blocked)).toContain('awaiting-design-approval');
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
    }
  });

  test('the status report names the next step of a rejected design', async () => {
    const campaignDir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-held-'));
    try {
      fs.writeFileSync(path.join(campaignDir, 'config.json'), '{}');
      fs.writeFileSync(path.join(campaignDir, 'findings-ledger.json'), '{"findings":[]}');
      queue(campaignDir);
      decide(campaignDir);
      answer(campaignDir, 'PD-1', 'Reject');
      const { report } = await collectStatusReport(campaignDir, true);
      expect(JSON.stringify(report.blocked)).toContain(rejected);
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
    }
  });
});
