import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';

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

  test('V-AUTO-03 is skipped for a foreign, non-adopted PR and unwaived for own and adopted PRs', () => {
    const section = flat('references/review-core.md').split('## Foreign, non-adopted PRs')[1]?.split('## Revisit condition')[0] ?? '';
    expect(section).toContain('the reviewing lane skips it for a PR of another lane that it has not adopted');
    expect(section).toContain('Labels are no evidence');
    expect(section).toContain('1. The entry has a live `adopted` record (`adopted.pr` is this PR): adopted, whatever its notes say.');
    expect(section).toContain('2. The head is an own campaign branch: own-lane, even when the entry is held.');
    expect(section).toContain('Own means the prefix `<lane>/` of the configured lane (`catchup.lane`, or the `--lane` the dispatch names), and `claude/` or `blackhole/` when none is configured.');
    expect(section).toContain('3. The entry is `blocked` with a note that starts with `another lane:` or `open PR:`: foreign and non-adopted.');
    expect(section).toContain('4. Anything else, a missing entry, an empty note or a hold for another reason included: own-lane. This fails closed');
    expect(section).toContain('**Foreign and non-adopted**: skip `route-artifacts.ts --phase pr`, emit no `V-AUTO-03` finding, and record why in `verification_legs[]`');
    expect(section).toContain('`V-AUTO-03` applies unwaived');
    expect(section).toContain('**Own-lane**: `V-AUTO-03` remains unwaivable');
    expect(section).toContain("Adopting another lane's PR");
    expect(section).toContain('Own-lane PR with no recorded route');
    const phaseReviewAudit = flat('references/phase-review.md').split('**Staged Artifact Carry Audit')[1]?.split('## Gating')[0] ?? '';
    expect(phaseReviewAudit).toContain('own and adopted PRs (`review-core.md` § Foreign, non-adopted PRs)');
    const mod25 = flat('references/audit-modules/25-staged-artifact-carry-audit.md');
    const vacuousGate = mod25.split('**Vacuous gate — absent or empty manifest**')[1]?.split('**Malformed entry')[0] ?? '';
    expect(vacuousGate).toContain('foreign, non-adopted PR');
    expect(vacuousGate).toContain('`review-core.md` § Foreign, non-adopted PRs (`V-AUTO-03`)');
    const auto03Section = mod25.split('### Route-Promised Artifact Audit (`V-AUTO-03`)')[1] ?? '';
    expect(auto03Section).toContain('**Foreign, non-adopted PRs**');
    expect(auto03Section).toContain('`review-core.md` § Foreign, non-adopted PRs (`V-AUTO-03`)');
    expect(auto03Section).toContain('**Foreign, non-adopted PRs**: skip `V-AUTO-03`');
    expect(auto03Section).toContain('**Check**: on own-lane and adopted PRs, run');
    const findingBullet = auto03Section.split('**Finding**:')[1] ?? '';
    expect(findingBullet).toContain('on own-lane and adopted PRs, exit 1');
    expect(findingBullet).toContain('`review-core.md` § Foreign, non-adopted PRs (`V-AUTO-03`)');
    expect(auto03Section).toContain('A PR on an own campaign branch, or without a recorded hold of another lane, counts as own-lane.');
    const row = flat('references/blackhole-vcodes.md').split('| V-AUTO-03 |')[1]?.split('| BLOCK |')[0] ?? '';
    expect(row).toContain("the reviewer audit alone skips another lane's PR that this lane has not adopted");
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
