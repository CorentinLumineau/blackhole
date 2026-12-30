import { describe, expect, test } from 'bun:test';
import { parseConfigTemplateKeys } from './checks/config-registration.check.ts';
import { readFileSync } from 'fs';
import {
  allowedHit,
  evaluateRetiredConfigKeys,
  extractConfigKeyReads,
  findRetiredKeyConsumers,
  findUnlistedConfigKeyReads,
  parseRetiredKeysFile,
  RETIRED_KEYS_PATH,
  runChecks,
  unaccountedRetiredKeys,
} from './checks/retired-config-keys.check.ts';

const TABLE = (keys: string[]): string =>
  `| Field | Required | Description |\n|-------|----------|-------------|\n` + keys.map((k) => `| \`${k}\` | no | desc |`).join('\n') + '\n\nNext section\n';

describe('findRetiredKeyConsumers', () => {
  const allow = [{ key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'retired warning' }];

  test('flags a consumer of a removed key', () => {
    const hits = findRetiredKeyConsumers(['sleep_mode'], [{ path: 'src/agents/coordinator.md', text: 'read `sleep_mode` from config\n' }], allow);
    expect(hits).toEqual([{ key: 'sleep_mode', path: 'src/agents/coordinator.md', line: 1 }]);
  });

  test('allows an explicit leftover warning and ignores test files', () => {
    const hits = findRetiredKeyConsumers(
      ['sleep_mode'],
      [
        { path: 'src/references/decision-parking.md', text: 'A leftover `sleep_mode` block warns.\n' },
        { path: 'scripts/lib/campaign-status/run-state.test.ts', text: 'expect(cfg.sleep_mode).toBeUndefined();\n' },
      ],
      allow,
    );
    expect(hits).toEqual([]);
  });
  test('matches on identifier boundaries so a longer snake_case identifier like agent_wait_ms or x_agent_wait is not flagged for agent_wait', () => {
    const hits = findRetiredKeyConsumers(
      ['agent_wait'],
      [
        { path: 'scripts/lib/agent-wait.ts', text: 'const ms = reading.agent_wait_ms;\nconst x = config.x_agent_wait;\n' },
        { path: 'scripts/lib/agent-wait-regression.ts', text: 'const cfg = config.agent_wait;\n' },
      ],
    );
    expect(hits).toEqual([{ key: 'agent_wait', path: 'scripts/lib/agent-wait-regression.ts', line: 1 }]);
  });

  test('escapes regex metacharacters in dotted retired keys so a literal dot is required', () => {
    const hits = findRetiredKeyConsumers(
      ['agent_wait.window_days'],
      [
        { path: 'scripts/lib/other.ts', text: 'const s = "agent_waitXwindow_days";\n// mentions agent_wait.window_days in a comment? no, separate line\n' },
        { path: 'scripts/lib/false-match.ts', text: 'const s = "agent_waitXwindow_days";\n' },
        { path: 'scripts/lib/real-match.ts', text: 'const d = config.agent_wait.window_days;\n' },
      ],
    );
    expect(hits).toEqual([
      { key: 'agent_wait.window_days', path: 'scripts/lib/other.ts', line: 2 },
      { key: 'agent_wait.window_days', path: 'scripts/lib/real-match.ts', line: 1 },
    ]);
  });
});

describe('allowedHit', () => {
  test('matches on key and exact path', () => {
    expect(allowedHit({ key: 'sleep_mode', path: 'src/references/decision-parking.md', line: 12 }, [
      { key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'x' },
    ])).toBe(true);
    expect(allowedHit({ key: 'sleep_mode', path: 'src/agents/coordinator.md', line: 1 }, [
      { key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'x' },
    ])).toBe(false);
  });
});

describe('parseRetiredKeysFile', () => {
  test('reads a unique keys array', () => {
    expect(parseRetiredKeysFile({ keys: ['sleep_mode', 'entry_mode'] })).toEqual({ keys: ['sleep_mode', 'entry_mode'], allowlist: [] });
  });

  test('rejects a missing or duplicate keys array', () => {
    expect(parseRetiredKeysFile({})).toHaveProperty('error');
    expect(parseRetiredKeysFile({ keys: ['sleep_mode', 'sleep_mode'] })).toHaveProperty('error');
  });
});

describe('extractConfigKeyReads', () => {
  test('collects config.property paths and quoted dotted keys', () => {
    expect(extractConfigKeyReads('const n = config.usage_budget.max_workers;\nconst s = `kaizen.max_waves`;\n').sort()).toEqual([
      'kaizen.max_waves',
      'usage_budget.max_workers',
    ]);
  });
});

describe('evaluateRetiredConfigKeys', () => {
  const table = parseConfigTemplateKeys(TABLE(['repo', 'usage_budget.enabled']));

  test('fails if a retired key is still consumed', () => {
    const result = evaluateRetiredConfigKeys({
      tableKeys: table,
      retiredKeys: ['sleep_mode'],
      files: [{ path: 'src/agents/coordinator.md', text: 'read `sleep_mode` from config\n' }],
      allowlist: [],
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('sleep_mode at src/agents/coordinator.md:1');
  });

  test('fails if a key disappears from the table without being in the list', () => {
    const files = [{ path: 'scripts/lib/usage-budget.ts', text: 'const n = config.usage_budget.max_workers;\n' }];
    expect(findUnlistedConfigKeyReads(table, [], files)).toEqual([
      { key: 'usage_budget.max_workers', path: 'scripts/lib/usage-budget.ts', line: 1 },
    ]);
    const result = evaluateRetiredConfigKeys({ tableKeys: table, retiredKeys: [], files, allowlist: [] });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('usage_budget.max_workers');
    expect(result.detail).toContain('retired-config-keys.json');
  });

  test('passes when the missing table key is on the retired list and has no consumer', () => {
    const result = evaluateRetiredConfigKeys({
      tableKeys: table,
      retiredKeys: ['usage_budget.max_workers'],
      files: [{ path: 'scripts/lib/usage-budget.ts', text: 'const n = config.usage_budget.enabled;\n' }],
      allowlist: [],
    });
    expect(result).toEqual({ id: 'V-CONFIG-04', ok: true });
  });
});

describe('evaluateRetiredConfigKeys top-level and parent coverage', () => {
  const table = parseConfigTemplateKeys(TABLE(['repo', 'kaizen', 'usage_budget.enabled']));

  test('fails when display_targets is removed from the table, not on the list, and still consumed', () => {
    const files = [{ path: 'scripts/lib/audit-module-triggers.ts', text: 'const widths = config.display_targets;\n' }];
    const result = evaluateRetiredConfigKeys({ tableKeys: table, retiredKeys: [], files, allowlist: [] });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('display_targets');
  });

  test('fails when worker_model_policy is removed from the table, not on the list, and still consumed', () => {
    const files = [{ path: 'scripts/lib/campaign-status/dashboard.ts', text: 'const policy = config.worker_model_policy;\n' }];
    const result = evaluateRetiredConfigKeys({ tableKeys: table, retiredKeys: [], files, allowlist: [] });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('worker_model_policy');
  });

  test('a lone kaizen row does not cover kaizen.* child reads', () => {
    const files = [{ path: 'src/agents/coordinator.md', text: 'const cap = config.kaizen.max_waves;\n' }];
    expect(findUnlistedConfigKeyReads(table, [], files)).toEqual([
      { key: 'kaizen.max_waves', path: 'src/agents/coordinator.md', line: 1 },
    ]);
    expect(evaluateRetiredConfigKeys({ tableKeys: table, retiredKeys: [], files, allowlist: [] }).ok).toBe(false);
  });
});

const RETIRED_KEYS_SNAPSHOT = [
  'adaptive_routing',
  'agent_wait',
  'agent_wait.regression_pct',
  'agent_wait.window_days',
  'auto_sync',
  'autonomy.analyze_routing',
  'autonomy.brainstorm_routing',
  'autonomy.confidence_threshold',
  'autonomy.design_dominance_delta',
  'autonomy.granted_at',
  'autonomy.granted_by',
  'autonomy.never_bypass',
  'autonomy.note',
  'autonomy.scope',
  'backlog_hygiene',
  'backlog_hygiene.close_mode',
  'backlog_hygiene.enabled',
  'catchup.claim_lease_hours',
  'ci_capacity.queue_allowance',
  'decide_mode',
  'docs_governance.companion_files',
  'docs_governance.docs_impact_routing',
  'docs_governance.severity_overrides',
  'docs_governance.write_governance',
  'entry_mode',
  'experiment',
  'experiment.fresh_session_every_turns',
  'incident_mode.pause_discovery',
  'issue_484_disposition',
  'issue_484_disposition.by',
  'issue_484_disposition.note',
  'issue_484_disposition.reaffirmed_at',
  'issue_484_disposition.status',
  'kaizen.loop_interval',
  'kaizen.max_issues_per_wave',
  'kaizen.min_priority',
  'pareto_max_age_days',
  'resource_policy.carveout_recorded_at',
  'resource_policy.fan_out_override',
  'resource_policy.gate',
  'resource_policy.gate.defer_above_dstate',
  'resource_policy.gate.defer_above_load_ratio',
  'resource_policy.gate.defer_below_mem_mb',
  'resource_policy.gate.full_above_mem_mb',
  'resource_policy.gate.full_below_load_ratio',
  'resource_policy.gh_budget',
  'resource_policy.gh_budget.back_off_pct',
  'resource_policy.gh_budget.stop_pct',
  'resource_policy.mitigations',
  'resource_policy.pace.max_age_seconds',
  'resource_policy.pace.scale_up_ratio',
  'resource_policy.pace.throttle_pct',
  'resource_policy.pace.throttle_ratio',
  'resource_policy.testlock_carveout',
  'resource_policy.testlock_carveout.allowed',
  'resource_policy.testlock_carveout.conditions',
  'resource_policy.testlock_carveout.granted_at',
  'resource_policy.testlock_carveout.granted_by',
  'resource_policy.testlock_carveout.rationale',
  'resource_policy.testlock_carveout.scope',
  'router_confidence_thresholds',
  'router_confidence_thresholds.analysis',
  'router_confidence_thresholds.brainstorm',
  'router_confidence_thresholds.design',
  'router_confidence_thresholds.docs',
  'router_confidence_thresholds.plan_mode',
  'router_confidence_thresholds.security',
  'router_confidence_thresholds.split',
  'router_confidence_thresholds.ui',
  'scaling.mb_per_worker',
  'sleep_mode',
  'stop_budget_cleared_at',
  'usage_budget.coordination.peer_floor',
  'usage_budget.max_workers',
  'usage_budget.rates',
  'usage_budget.rates.orchestrator_pct_per_hour',
  'usage_budget.rates.orchestrator_weekly_pct_per_hour',
  'usage_budget.rates.worker_pct_per_hour',
  'usage_budget.rates.worker_weekly_pct_per_hour',
  'wave_scheduling.batched_checks_pr',
  'wave_scheduling.batched_checks_pr.allowed',
  'wave_scheduling.batched_checks_pr.constraints',
  'wave_scheduling.batched_checks_pr.granted_at',
  'wave_scheduling.batched_checks_pr.granted_by',
  'wave_scheduling.batched_checks_pr.rationale',
  'wave_scheduling.batched_checks_pr.rule',
  'wave_scheduling.pr_sizing.join_threshold',
  'wave_scheduling.pr_sizing.max_criteria',
  'wave_scheduling.pr_sizing.max_domains',
  'wave_scheduling.pr_sizing.max_files',
  'wave_scheduling.pr_sizing.max_issues',
  'wave_scheduling.pr_sizing.max_loc',
  'wave_scheduling.pr_sizing.mean_threshold',
  'wave_scheduling.pr_sizing.size_loc',
  'wave_scheduling.pr_sizing.weights',
  'wave_scheduling.rationale',
  'wave_scheduling.shard_by_touch_path',
  'worker_effort_policy',
  'worker_model_policy',
];

describe('V-CONFIG-04 live inventory', () => {
  test('the committed retired list has no unallowlisted consumers and no unlisted reads', () => {
    expect(runChecks().every((c) => c.ok)).toBe(true);
  });

  test('retired-config-keys.json matches the retired-keys snapshot', () => {
    const parsed = parseRetiredKeysFile(JSON.parse(readFileSync(RETIRED_KEYS_PATH, 'utf8')));
    if ('error' in parsed) throw new Error(parsed.error);
    expect(parsed.keys).toEqual(RETIRED_KEYS_SNAPSHOT);
  });

  test('removing stop_budget_cleared_at from the list without returning it to the table fails completeness', () => {
    const parsed = parseRetiredKeysFile(JSON.parse(readFileSync(RETIRED_KEYS_PATH, 'utf8')));
    if ('error' in parsed) throw new Error(parsed.error);
    const table = parseConfigTemplateKeys(readFileSync('src/references/config-template.md', 'utf8'));
    expect(unaccountedRetiredKeys(table, parsed.keys, RETIRED_KEYS_SNAPSHOT)).toEqual([]);
    const dropped = parsed.keys.filter((k) => k !== 'stop_budget_cleared_at');
    expect(unaccountedRetiredKeys(table, dropped, RETIRED_KEYS_SNAPSHOT)).toEqual(['stop_budget_cleared_at']);
  });
});
