import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseConfigTemplateKeys } from './checks/config-registration.check.ts';

const src = path.join(import.meta.dir, '..', 'src');
const flat = (rel: string) => fs.readFileSync(path.join(src, rel), 'utf8').replace(/\s+/g, ' ');

describe('reviewer audit prose', () => {
  test('a file outside Touch-Paths has one severity, the WARN of the V-code table', () => {
    const bullet = flat('references/audits/01-five-field-contract-plan-compliance.md').split('* **Dependency Blast-Radius')[0];
    expect(bullet).toContain('(`V-SCOPE-02`, `WARN`)');
    expect(bullet).not.toContain('BLOCK');
  });

  test('the proportionality gate exempts a finding that an audit requires on evidence outside the diff', () => {
    const gate = flat('references/audits/12-suggestion-proportionality-gate.md');
    expect(gate).toContain('A finding an audit section or module requires is exempt');
    for (const evidence of ['plan', 'manifest', 'PR body', 'comment', 'companion doc']) expect(gate).toContain(evidence);
  });

  test('a repo that declares one root ARCHITECTURE.md gets no V-ADA-01 for its package roots', () => {
    const bullet = flat('references/audit-modules/10-companion-file-audit.md').split('**`ARCHITECTURE.md` presence')[1]?.split('**Decisions index currency')[0] ?? '';
    expect(bullet).toContain('repo root');
    expect(bullet).toContain('severity `BLOCK`');
    expect(bullet).toContain('`docs_governance.architecture_scope` is `"root"`');
    expect(bullet).toContain('check the repo root only: a package root without `ARCHITECTURE.md` is no finding');
    expect(bullet).toContain('any other value checks package roots too');
    expect(parseConfigTemplateKeys(fs.readFileSync(path.join(src, 'references/config-template.md'), 'utf8'))).toContain('docs_governance.architecture_scope');
  });

  test('a check on the implementer return without that return is recorded as not checked, never as a BLOCK', () => {
    const rule = flat('agents/reviewer.md').split('### Implementer Return')[1]?.split('### ')[0] ?? '';
    expect(rule).toContain('<implementer-return>');
    expect(rule).toContain('not checked');
    expect(rule).toContain('never a `BLOCK`');
    for (const audit of ['audits/05-integration-coherence.md', 'audits/15-decision-record-audit.md', 'audit-modules/22-visual-evidence-audit.md']) {
      expect(flat(`references/${audit}`)).toContain('§ Implementer Return');
    }
  });

  test('every dispatch path is told to supply the implementer return', () => {
    expect(flat('references/review-core.md')).toContain('| Implementer return |');
    expect(flat('references/phase-review.md').split('## Reviewer prompt must include')[1]).toContain('Implementer return');
  });
});

describe('retrospective hunt kind', () => {
  test('review rounds come from the rounds the campaign records, not from submitted pull request reviews', () => {
    const kind = flat('references/hunt/retrospective.md');
    expect(kind).not.toContain('--json reviews');
    expect(kind).toContain('`rounds_to_lgtm`');
  });
});

// A consumer install has no `src/` directory: a shipped prompt names a reference to read as
// `{{AGENT_DIR}}/skills/blackhole/references/...`. The rows below cite one only as the origin of a
// rule, or as an example, and ask nobody to open it.
const PROVENANCE: Record<string, string[]> = {
  'references/config-template.md': ['orchestrator-delegation.md'],
  'references/ground-truth.md': ['blackhole-vcodes.md'],
  'references/hunt/backlog.md': ['hunt/legacy-kind.md'],
  'references/hunt/best-practices.md': ['blackhole-vcodes.md'],
  'references/hunt/bug.md': ['blackhole-vcodes.md'],
  'references/hunt/ci.md': ['hunt/parity.md'],
  'references/hunt/coverage.md': ['blackhole-vcodes.md'],
  'references/hunt/deps.md': ['hunt/bug.md'],
  'references/hunt/parity.md': ['hunt/bug.md'],
  'references/hunt/quickwins.md': ['blackhole-vcodes.md'],
  'references/hunt/refactor.md': ['blackhole-vcodes.md'],
  'references/hunt/retrospective.md': ['blackhole-state.md', 'blackhole-vcodes.md', 'forge-sync.md', 'hunt/bug.md', 'phase-loop.md'],
  'references/hunt/ux-coherence.md': ['hunt/bug.md'],
  'references/recovery-protocol.md': ['queue-dag.md'],
};

test('a shipped prompt never sends an agent to a src/references path', () => {
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.md'));
  const stray = files.flatMap((file) =>
    [...fs.readFileSync(path.join(src, file), 'utf8').matchAll(/src\/references\/((?:[\w-]+\/)*[\w<>-]+\.md)/g)]
      .filter(([, cited]) => !PROVENANCE[file]?.includes(cited))
      .map(([, cited]) => `${file} -> ${cited}`),
  );
  expect(stray).toEqual([]);
});
