import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { readAgentWait, writeAgentWait, AGENT_WAIT_SCHEMA_VERSION, AGENT_WAIT_SOURCE, type AgentWaitReading } from './lib/agent-wait.ts';
import { INITIATIVE_STATUSES, MILESTONE_STATUSES, QUEUE_PHASES, QUEUE_STATUSES } from './lib/campaign-status/queue.ts';
import { root } from './lib/build/paths.ts';
import { copySchemasDir } from './lib/build/trees.ts';
import { PLAN_STATES, planFileError } from './lib/initiative-plan.ts';
import { LIFECYCLE_SCHEMA_VERSION } from './lib/lifecycle-doc.ts';
import { MACHINES } from './lib/lifecycle.ts';
import { PEER_LEASE_MINUTES, PEER_ROLES, parseRecord } from './lib/peer-campaigns.ts';
import { BOUNDARY_LISTS, DOMAINS, PROFILES, readBoundary } from './lib/profile.ts';
import { applyProfile } from './lib/profile-defaults.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { decideScale, parseScaleInput, SCALE_SCHEMA_VERSION, SCALE_TERMS } from './lib/scale.ts';
import {
  LEDGER_STATUSES, LEGACY_SEVERITY_ALIASES, LEGACY_STATUS_ALIASES, LEGACY_VERIFICATION_MODE_ALIASES, SEVERITIES, TRIGGERS, VERIFICATION_MODES,
} from './lib/worker-json/constants.ts';

type Schema = Record<string, any>;
const readJson = (rel: string): any => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf-8'));
const queue: Schema = readJson('schemas/queue.json');
const ledger: Schema = readJson('schemas/findings-ledger.json');
const session: Schema = readJson('schemas/campaign-session.json');
const scaling: Schema = readJson('schemas/scaling.json');
const agentWait: Schema = readJson('schemas/agent-wait.json');
const deviations: Schema = readJson('schemas/deviations.json');
const initiativePlan: Schema = readJson('schemas/initiative-plan.json');
const configProfile: Schema = readJson('schemas/config-profile.json');

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

/** The JSON Schema keywords the published schemas use, and no others: an unknown one throws, so a new keyword cannot pass unchecked. */
const ANNOTATIONS = ['$schema', '$id', '$defs', 'title', 'description', 'schema_version', 'backward_compatible_since', 'lease_minutes', 'legacy_aliases', 'examples'];
const errorsOf = (schema: Schema, value: any, doc: Schema, at = '$'): string[] => {
  const out: string[] = [];
  for (const [key, rule] of Object.entries(schema)) {
    if (ANNOTATIONS.includes(key)) continue;
    const isObj = typeOf(value) === 'object';
    if (key === '$ref') out.push(...errorsOf(doc.$defs[(rule as string).replace('#/$defs/', '')], value, doc, at));
    else if (key === 'type') {
      const allowed = [rule].flat() as string[];
      const actual = typeOf(value);
      if (!allowed.includes(actual) && !(actual === 'integer' && allowed.includes('number'))) out.push(`${at}: ${actual} is not ${allowed.join('|')}`);
    } else if (key === 'enum') { if (!(rule as unknown[]).includes(value)) out.push(`${at}: ${JSON.stringify(value)} not in enum`); }
    else if (key === 'const') { if (value !== rule) out.push(`${at}: not ${rule}`); }
    else if (key === 'pattern') { if (typeof value === 'string' && !new RegExp(rule as string).test(value)) out.push(`${at}: pattern`); }
    else if (key === 'minimum') { if (typeof value === 'number' && value < (rule as number)) out.push(`${at}: minimum`); }
    else if (key === 'minLength') { if (typeof value === 'string' && value.length < (rule as number)) out.push(`${at}: minLength`); }
    else if (key === 'minItems') { if (Array.isArray(value) && value.length < (rule as number)) out.push(`${at}: minItems`); }
    else if (key === 'items') { if (Array.isArray(value)) value.forEach((v, i) => out.push(...errorsOf(rule as Schema, v, doc, `${at}[${i}]`))); }
    else if (key === 'required') { if (isObj) for (const k of rule as string[]) if (!(k in value)) out.push(`${at}: ${k} missing`); }
    else if (key === 'properties') { if (isObj) for (const [k, s] of Object.entries(rule as Schema)) if (k in value) out.push(...errorsOf(s, value[k], doc, `${at}.${k}`)); }
    else if (key === 'additionalProperties') { if (isObj) for (const [k, v] of Object.entries(value)) if (!(k in (schema.properties ?? {}))) out.push(...errorsOf(rule as Schema, v, doc, `${at}.${k}`)); }
    else if (key === 'propertyNames') { if (isObj) for (const k of Object.keys(value)) out.push(...errorsOf(rule as Schema, k, doc, `${at} key ${k}`)); }
    else throw new Error(`unsupported keyword ${key} at ${at}`);
  }
  return out;
};
const errors = (schema: Schema, value: unknown): string[] => errorsOf(schema, value, schema);

/** First-column field names of the markdown table that follows `heading`, up to the first line that is not a table row. */
const tableFields = (rel: string, heading: string): string[] => {
  const text = fs.readFileSync(path.join(root, rel), 'utf-8');
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`${rel}: no "${heading}"`);
  const lines = text.slice(start).split('\n');
  const from = lines.findIndex((l) => l.startsWith('|'));
  const rest = lines.slice(from);
  const end = rest.findIndex((l) => !l.startsWith('|'));
  return rest.slice(0, end).flatMap((l) => /^\| `([a-z_]+)`/.exec(l)?.[1] ?? []);
};

describe('published state schemas', () => {
  test('each carries integer version keys and never closes an object to unknown keys', () => {
    for (const s of [queue, ledger, session, scaling, agentWait, deviations, initiativePlan, configProfile]) {
      expect(Number.isInteger(s.schema_version)).toBe(true);
      expect(s.backward_compatible_since).toBeLessThanOrEqual(s.schema_version);
      expect(JSON.stringify(s)).not.toContain('"additionalProperties":false');
    }
  });

  test('the deviation journal conforms, and an entry that could match everything or nothing does not', () => {
    const entry = { id: 'D-001', topic: 'a-b', reference: 'r', reason: 'w', paths: ['a/*.ts'], keywords: ['k'], decided_on: '2026-12-23', source: 'issue 1' };
    const errors = (value: object) => errorsOf(deviations, value, deviations);
    expect(errors(readJson('documentation/reference/deviations.json'))).toEqual([]);
    expect(errors({ schema_version: 1, deviations: [entry] })).toEqual([]);
    for (const bad of [{ keywords: [] }, { keywords: [' '] }, { paths: [] }, { reason: undefined }]) {
      expect(errors({ schema_version: 1, deviations: [{ ...entry, ...bad }] })).not.toEqual([]);
    }
  });

  test('the initiative plan schema and its reader agree, on the example of the decision record too', () => {
    const { milestone } = initiativePlan.$defs;
    expect(milestone.properties.state.enum).toEqual([...PLAN_STATES]);
    const adr = fs.readFileSync(path.join(root, 'documentation/decisions/ADR-085-initiatives-in-queue-state.md'), 'utf-8');
    const example = JSON.parse(/### Plan file[^]*?```json\n([^]*?)```/.exec(adr)![1]);
    expect(Object.keys(milestone.properties)).toEqual(expect.arrayContaining(example.milestones.flatMap(Object.keys)));
    const [m] = example.milestones;
    const good = [example, { ...example, house: 'kept' }, { schema_version: 1, milestones: [{ id: 'a' }, { id: 'b', document: 'docs/v1..v2 notes.md' }] }];
    const bad = [{ milestones: [m] }, { ...example, milestones: [] }, ...[{ id: '../x' }, { state: 'finished' }, { issues: ['4'] }, { title: ' ' }, { taken_by: '' }, { finished_at: 'today' }, { title: 'a\nb' }, { document: '/etc/passwd' }, { document: '../x.md' }, { document: '~/.ssh/id' }, { document: 'a/../../x.md' }, { document: 'C:/x.md' }, { document: 'a\\..\\x.md' }, { document: ' ' }].map((over) => ({ ...example, milestones: [{ ...m, ...over }] }))];
    for (const plan of good) expect([errors(initiativePlan, plan), planFileError(plan)]).toEqual([[], null]);
    for (const plan of bad) expect([errors(initiativePlan, plan).length > 0, planFileError(plan) !== null]).toEqual([true, true]);
  });

  test('the scaling contract describes what decideScale reads and prints', () => {
    const { input: inputSchema, decision, term } = scaling.$defs;
    expect(scaling.schema_version).toBe(SCALE_SCHEMA_VERSION);
    expect(term.enum).toEqual([...SCALE_TERMS]);
    const full = {
      schema_version: 1, live: 2, ready: 9, parallel_max: 4, scaling: { floor: 1, cap: 12, mb_per_worker: 1000 }, ceiling: { workers: 11, reason: 'one-off cap' },
      previous: { capacity: 4, target: 4, age_minutes: 3.5 }, tokens_fit: 10, pace: 'ok', forge_api: null, stop: null,
      host: { mem_available_mb: 9000, load1: 1.5, cores: 12, mem_pressure_avg60: 0.2 }, ci: { idle_runners: 1, busy_runners: 2, queued_jobs: 9, queue_allowance: 1 }, free_slots: 6,
    };
    expect(Object.keys(inputSchema.properties).sort()).toEqual(Object.keys(full).sort());
    for (const raw of [full, { live: 0, ready: 0, parallel_max: 4 }, { ...full, stop: 'weekly line' }]) {
      expect(errorsOf(inputSchema, raw, scaling)).toEqual([]);
      const { input, ignored } = parseScaleInput(raw);
      expect(ignored).toEqual([]);
      const out = decideScale(input);
      expect(errorsOf(decision, out, scaling)).toEqual([]);
      expect(Object.keys(decision.properties).sort()).toEqual(Object.keys(out).sort());
    }
    expect(errorsOf(inputSchema, { live: 0, ready: 0, parallel_max: 4, pace: 'slow' }, scaling)).not.toEqual([]);
  });

  test('a written agent wait record validates, and the writer refuses a number with a reason', () => {
    const read: AgentWaitReading = { issue: 1, pr: 2, merged_at: '2026-01-01T00:00:00Z', source: AGENT_WAIT_SOURCE, heads: 1, agent_wait_ms: 60000, reason: null };
    const unread: AgentWaitReading = { ...read, issue: 3, heads: 0, agent_wait_ms: null, reason: 'no_ci_runs' };
    withTempDir('agent-wait', (dir) => {
      writeAgentWait(dir, [read, unread]);
      const written = JSON.parse(fs.readFileSync(path.join(dir, 'agent-wait.json'), 'utf-8'));
      expect(written.schema_version).toBe(AGENT_WAIT_SCHEMA_VERSION);
      expect(agentWait.schema_version).toBe(AGENT_WAIT_SCHEMA_VERSION);
      expect(errors(agentWait, written)).toEqual([]);
      expect(() => writeAgentWait(dir, [{ ...read, reason: 'no_ci_runs' }])).toThrow('not both');
      expect(() => writeAgentWait(dir, [{ ...unread, reason: null }])).toThrow('not both');
      expect(readAgentWait(dir)).toEqual([read, unread]);
    });
  });

  test('the enums are the ones the write guard and the session registry enforce', () => {
    const issue = queue.$defs.issue.properties;
    expect(issue.status.enum).toEqual([...QUEUE_STATUSES]);
    expect(issue.phase.enum).toEqual([...QUEUE_PHASES]);
    expect(queue.$defs.initiative.properties.status.enum).toEqual([...INITIATIVE_STATUSES]);
    expect(queue.$defs.milestone.properties.status.enum).toEqual([...MILESTONE_STATUSES]);
    const finding = ledger.$defs.finding.properties;
    for (const [field, current, legacy] of [
      ['severity', SEVERITIES, LEGACY_SEVERITY_ALIASES],
      ['verification_mode', VERIFICATION_MODES, LEGACY_VERIFICATION_MODE_ALIASES],
    ] as const) {
      expect(finding[field].enum).toEqual([...current, ...Object.keys(legacy)]);
      expect(finding[field].legacy_aliases).toEqual(legacy);
    }
    expect(finding.status.examples).toEqual([...LEDGER_STATUSES]);
    expect(finding.status.legacy_aliases).toEqual(LEGACY_STATUS_ALIASES);
    expect(ledger.$defs.routingDecision.properties.trigger.examples).toEqual([...TRIGGERS]);
    expect(session.properties.role.enum).toEqual([...PEER_ROLES]);
    expect(session.lease_minutes).toBe(PEER_LEASE_MINUTES);
  });

  test('every field the references document is in the schema', () => {
    const missing = (fields: string[], props: Schema): string[] => fields.filter((f) => !(f in props));
    const perIssue = tableFields('src/references/queue-dag.md', '**Per-issue fields**');
    expect(perIssue.length).toBeGreaterThan(30);
    expect(missing(perIssue, queue.$defs.issue.properties)).toEqual([]);
    expect(missing(tableFields('src/references/queue-dag.md', '**Root-level fields**'), queue.properties)).toEqual([]);
    const doc = fs.readFileSync(path.join(root, 'src/references/queue-dag.md'), 'utf-8');
    for (const [def, shape] of [
      ['initiative', /\{<initiative id>: \{([^{}]*)\}\}/],
      ['milestone', /Each milestone is `\{([^`]*)\}`/],
    ] as const) {
      const flat = (shape.exec(doc)?.[1] ?? '').replace(/\{[^{}]*\}/g, '');
      const fields = [...flat.matchAll(/(?:^|, )([a-z_]+)/g)].map((m) => m[1]);
      expect(fields.length).toBeGreaterThan(5);
      expect(missing(fields, queue.$defs[def].properties)).toEqual([]);
    }
    expect(missing(tableFields('src/references/findings-ledger.md', '### Field rules'), ledger.$defs.finding.properties)).toEqual([]);
  });

  test('the example fixtures validate', () => {
    expect(errors(queue, readJson('fixtures/queue.example.json'))).toEqual([]);
    expect(errors(ledger, readJson('fixtures/findings-ledger.example.json'))).toEqual([]);
  });

  test('an unknown key passes and a wrong enum, key or type is reported with its path', () => {
    const ok = { issues: { '7': { status: 'ready', future: 1 } }, future: {} };
    expect(errors(queue, ok)).toEqual([]);
    expect(errors(queue, { issues: { '7': { status: 'paused' } } })).toEqual(['$.issues.7.status: "paused" not in enum']);
    expect(errors(queue, { issues: { 'repo#7': {} } })).toEqual(['$.issues key repo#7: pattern']);
    expect(errors(queue, { issues: { '7': { pr: '12' } } })).toEqual(['$.issues.7.pr: string is not integer|null']);
    expect(errors(ledger, { findings: [{ vcode: 'V-X-01' }] })).toEqual(['$.findings[0]: id missing']);
  });

  test('rows the write guard leaves alone validate: legacy spellings, nulls and absent keys', () => {
    const findings = [
      { id: 'F-00001', status: 'fixed', severity: 'NOTE', verification_mode: 'read', phase: 'loop', vcode: null },
      { id: 2, vcode: 'free text', status: 'some-old-status' },
    ];
    const routing_decisions = [{ id: 'R-00001', issue_ref: '#7', trigger: 'manual', rationale: null, route: null, local_analyze: 'skipped' }];
    expect(errors(ledger, { findings, routing_decisions })).toEqual([]);
    expect(errors(queue, { issues: { '7': { status: 'merged', route: null, merged_by: null, dispatch: null, review_iteration: null, migration_slot: null } } })).toEqual([]);
  });

  test('a record the session registry accepts validates', () => {
    const record = {
      version: 1, session: 'a9bd3da7-13a1-4ff0-8bbb-008c1df010d9', worktree: '/repo', host: 'box', host_session: null, host_pid: null,
      role: 'solo', manager_session: null, turn: 1, started_at: '2026-01-01T00:00:00.000Z', heartbeat_at: '2026-01-01T00:00:00.000Z', claims: [7],
    };
    expect(parseRecord(JSON.stringify(record))).not.toBeNull();
    expect(errors(session, record)).toEqual([]);
  });
});

test('the lifecycle contract is the declaration the guard enforces, with the same status enums as the queue schema', () => {
  const lifecycle = readJson('schemas/lifecycle.json');
  expect(lifecycle.schema_version).toBe(LIFECYCLE_SCHEMA_VERSION);
  expect(lifecycle.machines).toEqual(MACHINES);
  expect(lifecycle.machines.issue.states.map((s: { id: string }) => s.id)).toEqual(queue.$defs.issue.properties.status.enum);
});

describe('the profile schema and its reader agree', () => {
  const boundary = { domain: 'pro', forge_hosts: ['forge.work.example', '10.20.30.40:3000'], forge_accounts: ['work-login'], ai_accounts: ['work'] };

  test('on the names, the lists and what config-migrate records', () => {
    const { profile, boundary: block } = configProfile.properties;
    expect(profile.enum).toEqual([...PROFILES]);
    expect(block.properties.domain.enum).toEqual([...DOMAINS]);
    expect(Object.keys(block.properties)).toEqual(['domain', ...BOUNDARY_LISTS]);
    const config: Schema = { profile: 'hybride', boundary };
    applyProfile(config);
    expect(config.profile_applied.length).toBeGreaterThan(0);
    expect(errors(configProfile, config)).toEqual([]);
  });

  test.each<[string, Schema]>([
    ['an unknown profile', { profile: 'hybrid' }],
    ['an unknown domain', { boundary: { domain: 'work' } }],
    ['an empty list', { boundary: { forge_hosts: [] } }],
    ['a URL for a host', { boundary: { forge_hosts: ['https://forge.work.example'] } }],
    ['a login with a space', { boundary: { forge_accounts: ['a b'] } }],
    ['a label accountKey would rewrite', { boundary: { ai_accounts: ['a/b'] } }],
  ])('both refuse %s', (_name, config) => {
    expect(errors(configProfile, config)).not.toEqual([]);
    expect(() => readBoundary(config)).toThrow();
  });
});

describe('shipping', () => {
  test('copySchemasDir copies every schema under the bundle root', () => {
    withTempDir('schemas', (dest) => {
      copySchemasDir(dest);
      expect(fs.readdirSync(path.join(dest, 'schemas')).sort()).toEqual(['agent-wait.json', 'campaign-session.json', 'config-profile.json', 'deviations.json', 'findings-ledger.json', 'initiative-plan.json', 'lifecycle.json', 'mercure-audit-contract.json', 'queue.json', 'scaling.json']);
    });
  });

  test('every installable bundle ships them unchanged', () => {
    const sources = ['queue.json', 'agent-wait.json'].map((name) => [name, fs.readFileSync(path.join(root, 'schemas', name), 'utf-8')] as const);
    for (const bundle of ['.cursor', 'plugins/blackhole', 'plugins/blackhole-claude']) {
      for (const [name, source] of sources) expect(fs.readFileSync(path.join(root, bundle, 'schemas', name), 'utf-8')).toBe(source);
    }
  });
});
