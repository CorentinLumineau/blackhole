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
