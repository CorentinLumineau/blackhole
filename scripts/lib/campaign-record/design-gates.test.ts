import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { type PendingDecision } from '../campaign-status/pending-decisions.ts';
import { conceptApprovalsForResolve, designTargets, parkWaitingDesigns } from './design-gates.ts';

function withCampaign(fn: (campaignDir: string) => void): void {
  const dir = makeTempDir('cr-design-gates');
  const campaignDir = path.join(dir, '.blackhole');
  try {
    fs.mkdirSync(campaignDir, { recursive: true });
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
    fn(campaignDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('campaign-record/design-gates', () => {
  test('designTargets returns design/brainstorm targets and skips non-design gates', () => {
    withCampaign((campaignDir) => {
      const issues = {
        '7': { route: { needs_design: true, body_hash: 'h1' } },
        '8': { route: { ui: true, body_hash: 'h2' } },
      };
      fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues }));
      expect(designTargets(campaignDir, { gate: 'design-approval', blocks: [7, 8] })).toEqual([{ issue: 7, bodyHash: 'h1' }]);
      expect(designTargets(campaignDir, { gate: 'mockup', blocks: [7] })).toEqual([]);
    });
  });

  test('parkWaitingDesigns parks one card for awaiting-design-approval issues with a body hash', () => {
    withCampaign((campaignDir) => {
      const issues = {
        '7': { status: 'blocked' as const, title: 'Design flow', notes: 'awaiting-design-approval', route: { needs_design: true, body_hash: 'h1' } },
      };
      fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues }));
      const messages: string[] = [];
      parkWaitingDesigns(campaignDir, issues, '2026-06-01T12:00:00Z', (_dir, msg) => {
        messages.push(msg);
        return { status: 'none', target: null };
      });
      expect(messages).toEqual(['chore(state): park PD-1']);
    });
  });

  test('conceptApprovalsForResolve records approvals, rejects non-bare answers, and flags edited bodies', () => {
    withCampaign((campaignDir) => {
      fs.writeFileSync(
        path.join(campaignDir, 'queue.json'),
        JSON.stringify({ issues: { '7': { route: { needs_design: true, body_hash: 'h2' } } } }),
      );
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
      const edited = conceptApprovalsForResolve(campaignDir, pending, 'Approve');
      expect(edited.approvals).toEqual([{ issue: 7, body_hash: 'h1' }]);
      expect(edited.held).toEqual([7]);
      expect(edited.notes[0]).toContain('#7 changed since the question was parked');

      const revise = conceptApprovalsForResolve(campaignDir, pending, 'Revise: split step');
      expect(revise.approvals).toEqual([]);
      expect(revise.held).toEqual([7]);
      expect(revise.notes.join(' ')).toContain('Revise the design note');
    });
  });
});
