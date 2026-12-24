import { describe, expect, test } from 'bun:test';
import { validateWorker } from './validate.ts';

const errorsOf = (role: Parameters<typeof validateWorker>[0], payload: unknown): string[] => validateWorker(role, payload);
const without = (errors: string[], ...prefixes: string[]): string[] => errors.filter((e) => !prefixes.some((p) => e.startsWith(p)));

describe('a message about a nested field names the object it belongs to', () => {
  test('hunter: each finding and the territory', () => {
    const finding = { kind: 'bug', file: 'a.ts', line: 1, summary: 's', evidence_snippet: 'e', rationale: 'r', gain: 5, effort: 2, severity: 'LOW', verification: 'CONFIRMED' };
    const errors = errorsOf('hunter', {
      status: 'complete',
      kind: 'bug',
      wave: 1,
      territory: { bands_scanned: 'scripts' },
      findings: [{ ...finding, kind: undefined, gain: 11 }, { ...finding, severity: 'HUGE' }, 'text'],
    });
    expect(errors).toEqual([
      'territory.bands_scanned: expected string[]',
      'territory.exhausted: required',
      'findings[0].kind: expected non-empty string',
      'findings[0].gain: expected integer (1-10)',
      'findings[1].severity: invalid enum value "HUGE" (expected LOW|MEDIUM|HIGH|BLOCK)',
      'findings[2]: expected object',
    ]);
  });

  test('router: a field of the route and the same name in its confidence', () => {
    const errors = errorsOf('router', { status: 'routed', trigger: 'initial', route: { task_type: 'chore', confidence: {} } });
    expect(errors).toContain('route.plan_mode: required');
    expect(errors).toContain('route.confidence.plan_mode: required');
    expect(errors.find((e) => e.includes('chore'))).toStartWith('route.task_type: invalid enum value');
    expect(without(errors, 'route.')).toEqual([]);
    expect(errors.filter((e) => e.includes('route.route') || e.includes('confidence.confidence'))).toEqual([]);
  });

  test('router: a confidence that is missing or no object', () => {
    expect(errorsOf('router', { status: 'routed', trigger: 'initial', route: {} })).toContain('route.confidence: required');
    expect(errorsOf('router', { status: 'routed', trigger: 'initial', route: { confidence: 90 } })).toContain('route.confidence: expected object');
  });

  test('auditor: each remediation and the pull request', () => {
    const errors = errorsOf('auditor', {
      status: 'complete',
      issue: 1,
      audited_repo: 'o/r',
      dimension: 'security',
      mode: 'full',
      report_path: 'r.md',
      findings_path: 'f.json',
      pr: { number: 'x', draft: true },
      remediations: [{ finding_id: 'F-1', issue: 7, dedup: 'new' }, { issue: null, dedup: 'other' }],
    });
    expect(errors).toEqual([
      'pr.number: expected number',
      'pr.url: required',
      'remediations[1].finding_id: required',
      expect.stringMatching(/^remediations\[1\]\.dedup: invalid enum value "other"/),
    ]);
  });

  test('planner: the suggested route of a proposed child, and the reformulation', () => {
    const base = { status: 'ready', plan_path: 'p.md', failing_checks: [], clarification_markers: 0 };
    const child = { title: 't', body: 'b', acceptance_criteria: ['a'], size_estimate: 's', suggested_route: { task_type: 'feature' }, gain: 5, effort: 3 };
    expect(errorsOf('planner', { ...base, track: 'brainstorm', artifact_path: 'a.md', children: [child] })).toEqual(['children[0].suggested_route.plan_mode: required']);
    expect(errorsOf('planner', { ...base, track: 'quick', reformulation: { understood: 'u', assumed: '' } })).toEqual([
      'reformulation.assumed: expected non-empty string',
      'reformulation.if_wrong: required',
    ]);
  });

  test('a top-level field keeps its bare name', () => {
    expect(errorsOf('hunter', { status: 'complete', wave: 1, territory: { bands_scanned: [], exhausted: false }, findings: [] })).toEqual(['kind: required']);
  });
});
