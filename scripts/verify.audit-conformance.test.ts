import { describe, expect, it } from 'bun:test';
import {
  checkAuditConformance,
  checkContractVersion,
  findAutoModeCoupling,
  findMissingPhilosophySections,
  runChecks,
} from './checks/audit-conformance.check.ts';

const GOOD_PHILOSOPHY = [
  'Version: 1.0.0',
  '## Role',
  '## Why it exists',
  '## Features',
  '## Coding procedures',
  '## Goals, scope and non-goals',
  '## Boundary with autonomous executors',
  '## Boundary with consumer repositories',
].join('\n');

describe('auto-mode coupling', () => {
  it('fails on a line that depends on --auto and passes once reworded', () => {
    const broken = [{ path: 'src/a.md', content: 'run the audit with --auto to skip prompts' }];
    const fixed = [{ path: 'src/a.md', content: 'run the audit interactively' }];
    expect(findAutoModeCoupling(broken).map((v) => v.path)).toEqual(['src/a.md']);
    expect(findAutoModeCoupling(fixed)).toEqual([]);
    expect(checkAuditConformance({ files: broken, contract: { contract_version: '1.0.0' }, philosophy: null }).ok).toBe(false);
    expect(checkAuditConformance({ files: fixed, contract: { contract_version: '1.0.0' }, philosophy: null }).ok).toBe(true);
  });

  it('flags AUTO_MODE too', () => {
    expect(findAutoModeCoupling([{ path: 'x.ts', content: 'if (AUTO_MODE) run()' }])).toHaveLength(1);
  });

  it("passes the GitLab CLI's --auto-merge, and still flags --auto beside it", () => {
    const lines = ['glab mr merge 7 --auto-merge=false --yes', 'run --auto, then glab mr merge 7 --auto-merge=false', 'run --auto-fix'];
    expect(findAutoModeCoupling([{ path: 'x.md', content: lines.join('\n') }]).map((v) => v.line)).toEqual([2, 3]);
  });

  it('passes a non-dependency line', () => {
    expect(findAutoModeCoupling([{ path: 'x.md', content: 'Blackhole has no --auto dependency' }])).toEqual([]);
  });

  it('skips exempt paths', () => {
    expect(findAutoModeCoupling([{ path: 'documentation/audits/old.md', content: 'uses --auto' }])).toEqual([]);
  });
});

describe('bad contract version', () => {
  it('fails on major 2 and malformed, passes on 1.x', () => {
    expect(checkContractVersion({ contract_version: '2.0.0' }).ok).toBe(false);
    expect(checkContractVersion({ contract_version: 'abc' }).ok).toBe(false);
    expect(checkContractVersion({}).ok).toBe(false);
    expect(checkContractVersion({ contract_version: '1.3.0' }).ok).toBe(true);
  });
});

describe('missing PHILOSOPHY section', () => {
  it('fails when a section is missing and passes when complete', () => {
    const broken = GOOD_PHILOSOPHY.replace('## Boundary with consumer repositories', '');
    expect(findMissingPhilosophySections(broken)).toEqual(['consumer boundary']);
    expect(findMissingPhilosophySections(GOOD_PHILOSOPHY)).toEqual([]);
    const c = { contract_version: '1.0.0' };
    expect(checkAuditConformance({ files: [], contract: c, philosophy: broken }).ok).toBe(false);
    expect(checkAuditConformance({ files: [], contract: c, philosophy: GOOD_PHILOSOPHY }).ok).toBe(true);
  });

  it('fails when the version marker is absent', () => {
    expect(findMissingPhilosophySections(GOOD_PHILOSOPHY.replace('Version: 1.0.0', ''))).toEqual(['version marker']);
  });

  it('absent PHILOSOPHY.md is a SKIP, not a failure', () => {
    const r = checkAuditConformance({ files: [], contract: { contract_version: '1.0.0' }, philosophy: null });
    expect(r.ok).toBe(true);
    expect(r.detail).toContain('SKIP');
  });
});

describe('runChecks — real repo state', () => {
  it('reports V-AUDIT-03 ok on the live tree', () => {
    const results = runChecks();
    expect(results.map((r) => r.id)).toEqual(['V-AUDIT-03']);
    expect(results[0].ok).toBe(true);
  });
});
