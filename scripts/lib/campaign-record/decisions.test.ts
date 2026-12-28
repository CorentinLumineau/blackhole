import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { type PendingDecision } from '../campaign-status/pending-decisions.ts';
import { parseFlags } from './flags.ts';
import { type Publisher } from './publish.ts';
import {
  conceptApprovalsForResolve,
  designTargets,
  handleAsk,
  handleDecision,
  handlePark,
  handleResolve,
  handleScope,
  parkWaitingDesigns,
} from './decisions.ts';

const noopPublish: Publisher = () => ({ status: 'none', target: null });

function withCampaign(fn: (campaignDir: string) => void): void {
  const dir = makeTempDir('cr-decisions');
  const campaignDir = path.join(dir, '.blackhole');
  try {
    fs.mkdirSync(campaignDir, { recursive: true });
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
    fn(campaignDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('campaign-record/decisions', () => {
  test('handleScope records scope entries and enforces --filter with --kind in', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const out = handleScope(parseFlags(['--kind', 'in', '--text', 'Auth', '--filter', '--campaign-dir', campaignDir]), now);
      expect(out).toBe('Scope: in — Auth (1 entries)');
      expect(() =>
        handleScope(parseFlags(['--kind', 'out', '--text', 'Docs', '--filter', '--campaign-dir', campaignDir]), now),
      ).toThrow(/goes with --kind in/);
    });
  });

  test('handleDecision records decisions and rejects scope-only flags', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const out = handleDecision(parseFlags(['--text', 'Use squash', '--refs', '9', '--campaign-dir', campaignDir]), now, noopPublish);
      expect(out).toBe('Decision 2026-06-01: Use squash (1 recorded)');
      expect(() =>
        handleDecision(parseFlags(['--kind', 'in', '--text', 'Bad', '--campaign-dir', campaignDir]), now, noopPublish),
      ).toThrow(/decision takes --text, --refs and --date only/);
    });
  });

  test('handlePark, handleResolve, and handleAsk round-trip cleanly', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const askOut = handleAsk(parseFlags(['--campaign-dir', campaignDir]));
      expect(['ask', 'park', 'recommended']).toContain(askOut);

      const parkOut = handlePark(
        parseFlags([
          '--question', 'Ship v2?',
          '--options', 'Yes: ships now|No',
          '--recommended', 'Yes',
          '--refs', '12',
          '--campaign-dir', campaignDir,
        ]),
        now,
        () => '',
        noopPublish,
      );
      expect(parkOut).toContain('Parked PD-1: Ship v2?');

      const resOut = handleResolve(
        parseFlags(['--id', 'PD-1', '--answer', 'Yes', '--campaign-dir', campaignDir]),
        now,
        () => '',
        noopPublish,
      );
      expect(resOut).toContain('Resolved PD-1 → Yes. Unblock #12 (0 still pending)');
    });
  });

  test('handleResolve rejects invalid --date before publishing on state_store: branch campaigns', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      fs.writeFileSync(path.join(campaignDir, 'run-context.json'), JSON.stringify({ route: { state_store: 'branch' } }));
      handlePark(
        parseFlags([
          '--question', 'Ship v2?',
          '--options', 'Yes: ships now|No',
          '--recommended', 'Yes',
          '--refs', '12',
          '--campaign-dir', campaignDir,
        ]),
        now,
        () => '',
        noopPublish,
      );

      const pendingPath = path.join(campaignDir, 'pending-decisions.json');
      const pendingBefore = fs.readFileSync(pendingPath, 'utf8');
      const publishCalls: string[] = [];
      const trackingPublish: Publisher = (_dir, message) => {
        publishCalls.push(message);
        return { status: 'none', target: null };
      };

      expect(() =>
        handleResolve(
          parseFlags(['--id', 'PD-1', '--answer', 'Yes', '--date', 'bad-date', '--campaign-dir', campaignDir]),
          now,
          () => '',
          trackingPublish,
        ),
      ).toThrow('--date must be YYYY-MM-DD, got "bad-date".');

      expect(publishCalls).toEqual([]);
      expect(fs.readFileSync(pendingPath, 'utf8')).toBe(pendingBefore);
      expect(fs.existsSync(path.join(campaignDir, 'owner-decisions.json'))).toBe(false);
    });
  });

  test('designTargets, parkWaitingDesigns, and conceptApprovalsForResolve enforce design gates', () => {
    withCampaign((campaignDir) => {
      const issues = {
        '7': { status: 'blocked' as const, title: 'Design flow', notes: 'awaiting-design-approval', route: { needs_design: true, body_hash: 'h1' } },
      };
      fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues }));

      expect(designTargets(campaignDir, { gate: 'design-approval', blocks: [7] })).toEqual([{ issue: 7, bodyHash: 'h1' }]);
      expect(designTargets(campaignDir, { gate: 'mockup', blocks: [7] })).toEqual([]);

      let publishedMsg = '';
      parkWaitingDesigns(campaignDir, issues, '2026-06-01T12:00:00Z', (_dir, msg) => {
        publishedMsg = msg;
        return { status: 'none', target: null };
      });
      expect(publishedMsg).toContain('PD-1');

      const pending: PendingDecision = {
        id: 'PD-1',
        question: '#7: approve the design?',
        options: [{ label: 'Approve' }, { label: 'Revise' }, { label: 'Reject' }],
        recommended: 0,
        blocks: [7],
        gate: 'design-approval',
        body_hashes: { '7': 'h1' },
        created_at: '2026-06-01T12:00:00Z',
      };
      expect(conceptApprovalsForResolve(campaignDir, pending, 'Approve')).toEqual({
        approvals: [{ issue: 7, body_hash: 'h1' }],
        notes: [],
        held: [],
      });
      const rejected = conceptApprovalsForResolve(campaignDir, pending, 'Reject');
      expect(rejected.approvals).toEqual([]);
      expect(rejected.held).toEqual([7]);
      expect(rejected.notes.join(' ')).toContain('rejected');
    });
  });
});
