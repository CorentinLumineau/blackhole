import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

describe('audit route docs', () => {
  const playbook = read('src/references/audit-route.md');
  const agent = read('src/agents/auditor.md');

  it('the playbook carries the remediation label, the campaign-audit boundary and the hunt-dedup boundary', () => {
    for (const s of ['audit/remediation', 'campaign-audit', 'does not read the audit dedup marker', 'GitHub only']) expect(playbook).toContain(s);
  });

  it('neither document couples to Mercure auto mode', () => {
    expect(`${playbook}\n${agent}`).not.toMatch(/AUTO_MODE|--auto/i);
  });

  it('the orchestrator and router point at the route, and AGENTS.md lists the auditor', () => {
    expect(read('src/agents/orchestrator.md')).toContain('audit-route.md');
    expect(read('src/agents/router.md')).toContain('audit-route.md');
    expect(read('AGENTS.md')).toMatch(/^\| `auditor` \|/m);
  });

  it('the auditor may write files but never delete', () => {
    expect(agent).toMatch(/disallowedTools: \[Delete, Skill\]/);
  });
});
