import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, test } from 'bun:test';
import type { QueueJson } from './campaign-status/types.ts';
import { withApprovedDesigns } from './design-approval.ts';
import { makeTempDir } from './fs.ts';

describe('withApprovedDesigns', () => {
  const approvedFor = (route: Record<string, unknown>, approvedHash: string, governance = false): boolean | undefined => {
    const dir = makeTempDir('design-approval');
    try {
      fs.mkdirSync(path.join(dir, 'plans'));
      fs.writeFileSync(path.join(dir, 'plans', 'issue-7-design.md'), 'the design');
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ docs_governance: { enabled: governance } }));
      const decisions = [{ date: '2026-12-01', text: 'Approve the design?', concept_approval: { issue: 7, body_hash: approvedHash } }];
      fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions }));
      return withApprovedDesigns(dir, { issues: { '7': { route } } } as QueueJson).issues?.['7'].design_approved;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('a design run for low confidence is done once its approval is recorded', () => {
    const route = { needs_design: false, confidence: { design: 55 }, body_hash: 'h1' };
    expect(approvedFor(route, 'h1')).toBe(true);
    expect(approvedFor(route, 'h-old')).toBeUndefined();
  });

  test('with docs governance on, a design for low confidence has to be staged too', () => {
    expect(approvedFor({ needs_design: false, confidence: { design: 55 }, body_hash: 'h1' }, 'h1', true)).toBeUndefined();
  });

  test('a route that asks for no design has none to approve', () => {
    expect(approvedFor({ needs_design: false, confidence: { design: 70 }, body_hash: 'h1' }, 'h1')).toBeUndefined();
  });
});
