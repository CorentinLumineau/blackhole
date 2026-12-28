import * as fs from 'fs';
import * as path from 'path';
import { parseFrontmatterFields, parseMdFrontmatter } from '../lib/build/content.ts';
import { root, read, type CheckResult } from './check-utils.ts';
import { findMissingGateMarkers, readComposedAgentDoc } from '../lib/check-common.ts';
import { loadAuditModules } from './audit-modules.check.ts';
import { spawnStepErrors } from '../lib/spawn-step.ts';
import { findOnDemandStubDrift, IMPLEMENTER_GATE_STUB_SHAPE, ONDEMAND_GATE_MODULE_DIR } from '../lib/on-demand-stubs.ts';

// ADR-007 T5/R2' — agents.check.ts: roster frontmatter, tool-policy, delegation-contract, gate markers (#322).

const srcDir = path.join(root, 'src');

// V-TOOLS-01: Deny-list tool policy — no tools: allowlist; correct disallowedTools per role. An agent that uses no skill denies
// `Skill`: Claude Code then leaves the list of all skills, about 15,000 tokens, out of every request of that agent.
export const AGENT_TOOL_POLICY_DENY_MATRIX: Record<string, string[] | null> = {
  'coordinator.md': ['Write', 'Edit', 'Delete'],
  'orchestrator.md': ['Write', 'Edit', 'Delete'],
  'planner.md': ['Delete', 'Skill'],
  'implementer.md': null,
  'reviewer.md': ['Write', 'Edit', 'Delete', 'Skill'],
  'router.md': ['Write', 'Edit', 'Delete', 'Skill'],
  'investigator.md': ['Write', 'Edit', 'Delete', 'Skill'],
  'hunter.md': ['Write', 'Edit', 'Delete', 'Skill'],
  'auditor.md': ['Delete', 'Skill'],
};

/** Claude Code agent frontmatter: every agent has a row and declares `effort` (campaign spawns pass none, so this is the
 * value it runs at — model-routing.md § Agent effort). `model` pins the context window of a plugin agent type — a
 * spawn-time `agent({ model })` override changes the model but not that window (model-routing.md § Context window), so
 * agents that load a consumer repo's base context plus whole files or diffs run on `opus[1m]`; an absent `model` must
 * stay absent. `autoCompactWindow` is banned on every agent: a 100k cap sits below the base context some consumer repos
 * inject, and the agent then thrashes on auto-compaction until it dies. Effort levels: on the fixtures there
 * are, `eval:live --effort` (3 runs per fixture and level) could not tell `low` from `high` for any role, so it moves no row. The auditor is
 * unmeasured: the eval sandbox denies the script that does its work (behavioural-eval-harness.md § Effort measurement).
 * `omitClaudeMd` also drops the limits those files set: only for an agent that runs nothing in the project and states its own (router.md § Limits). */
export const AGENT_1M_MODEL = 'opus[1m]';
export type AgentFrontmatterPolicy = { effort: 'low' | 'medium' | 'high'; model?: string; omitClaudeMd?: 'true' };

export const AGENT_FRONTMATTER_POLICY: Record<string, AgentFrontmatterPolicy> = {
  'coordinator.md': { effort: 'low' },
  'router.md': { effort: 'low', omitClaudeMd: 'true' },
  'orchestrator.md': { effort: 'low', model: AGENT_1M_MODEL },
  'planner.md': { effort: 'medium', model: AGENT_1M_MODEL },
  'implementer.md': { effort: 'medium', model: AGENT_1M_MODEL },
  'reviewer.md': { effort: 'high', model: AGENT_1M_MODEL },
  'hunter.md': { effort: 'high', model: AGENT_1M_MODEL },
  'investigator.md': { effort: 'medium', model: AGENT_1M_MODEL },
  'auditor.md': { effort: 'high', model: AGENT_1M_MODEL },
};

const checkPolicyKey = (
  file: string,
  key: keyof AgentFrontmatterPolicy,
  fm: Record<string, string>,
  expected: AgentFrontmatterPolicy,
): string[] => {
  const want = expected[key];
  if (want) return fm[key] === want ? [] : [`${file}: expected ${key}: ${want}, got ${fm[key] ?? '(absent)'}`];
  return fm[key] ? [`${file}: unexpected ${key}: ${fm[key]}`] : [];
};

export const validateAgentEffortFrontmatter = (
  file: string,
  fm: Record<string, string>,
  expected: AgentFrontmatterPolicy | undefined,
): string[] => {
  if (!expected) return [`${file}: no row in agents.check.ts AGENT_FRONTMATTER_POLICY`, ...(fm.effort ? [] : [`${file}: missing effort`])];
  const errors = (['effort', 'model', 'omitClaudeMd'] as const).flatMap((key) => checkPolicyKey(file, key, fm, expected));
  return fm.autoCompactWindow ? [...errors, `${file}: autoCompactWindow must be absent, got ${fm.autoCompactWindow}`] : errors;
};

export const validateAgentToolPolicyFrontmatter = (
  file: string,
  fmBody: string,
  expected: string[] | null | undefined,
): string[] => {
  const errors: string[] = [];

  if (/^tools:/m.test(fmBody)) {
    errors.push(`${file}: has tools: allowlist (use deny-list only)`);
  }

  if (expected === undefined) {
    errors.push(`${file}: no row in agents.check.ts AGENT_TOOL_POLICY_DENY_MATRIX`);
  } else if (expected === null) {
    // implementer: disallowedTools must be absent (full access by design — AGENT_TOOL_POLICY_DENY_MATRIX is the SSOT)
    if (/^disallowedTools:/m.test(fmBody)) {
      errors.push(`${file}: must NOT have disallowedTools (implementer requires full tool access)`);
    }
  } else {
    const denied = /^disallowedTools:[ \t]*\[([\w, ]*)\]\s*$/m.exec(fmBody)?.[1].split(',').map((tool) => tool.trim());
    if (!denied) {
      errors.push(`${file}: ${/^disallowedTools:/m.test(fmBody) ? 'disallowedTools must be one line of unquoted names in brackets' : 'missing disallowedTools'}`);
    } else {
      for (const tool of expected) {
        if (!denied.includes(tool)) {
          errors.push(`${file}: disallowedTools missing ${tool}`);
        }
      }
    }
  }

  return errors;
};

export const checkAgentToolPolicy = (agentsDir = path.join(srcDir, 'agents')): CheckResult => {
  const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'));
  const errors: string[] = [];

  for (const file of files) {
    const content = fs.readFileSync(path.join(agentsDir, file), 'utf-8');
    const fmBody = parseMdFrontmatter(content).frontmatter;
    const expected = AGENT_TOOL_POLICY_DENY_MATRIX[file];
    errors.push(...validateAgentToolPolicyFrontmatter(file, fmBody, expected));
  }

  if (errors.length) return { id: 'V-TOOLS-01', ok: false, detail: errors.join('; ') };
  return { id: 'V-TOOLS-01', ok: true };
};

// V-AGENT-01: Agent frontmatter
export const checkAgentFrontmatter = (agentsDir = path.join(srcDir, 'agents')): CheckResult => {
  const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'));
  const missing: string[] = [];

  for (const file of files) {
    const content = fs.readFileSync(path.join(agentsDir, file), 'utf-8');
    const { frontmatter } = parseMdFrontmatter(content);
    if (!frontmatter) {
      missing.push(`${file}: no frontmatter`);
      continue;
    }
    const fields = parseFrontmatterFields(frontmatter);
    if (fields.name !== path.basename(file, '.md')) missing.push(`${file}: name: is not the file name`);
    if (!fields.description) missing.push(`${file}: missing description:`);
    missing.push(...validateAgentEffortFrontmatter(file, fields, AGENT_FRONTMATTER_POLICY[file]));
  }

  if (missing.length) return { id: 'V-AGENT-01', ok: false, detail: missing.join('; ') };
  return { id: 'V-AGENT-01', ok: true };
};

// V-DELEG-01: Worker agents declare contract sections
const checkDelegationContracts = (): CheckResult => {
  const workers = ['planner.md', 'implementer.md'];
  const missing: string[] = [];

  for (const file of workers) {
    const content = read(`src/agents/${file}`);
    if (!/5-Field|5-field|Scope Boundaries|Touch-Paths/i.test(content)) {
      missing.push(file);
    }
  }

  const outputAgents = ['reviewer.md', 'planner.md', 'implementer.md', 'router.md', 'investigator.md'];
  for (const file of outputAgents) {
    const content = read(`src/agents/${file}`);
    if (!/worker-schemas|Output format|Return format/i.test(content)) {
      missing.push(`${file}: no output schema reference`);
    }
  }

  const orch = read('src/agents/orchestrator.md');
  if (!orch.includes('5-Field Delegation Contract')) {
    missing.push('orchestrator.md: no 5-field section');
  }

  if (missing.length) return { id: 'V-DELEG-01', ok: false, detail: missing.join('; ') };
  return { id: 'V-DELEG-01', ok: true };
};

// V-GATE-01: implementer.md's 5-step verification-evidence gate and reviewer.md's §12
// Suggestion Proportionality Gate keep their required marker text — regression guard for #204/#211
// and #207/#212. The reviewer marker below uses a contiguous phrase from the actual file text
// rather than the "single current consumer" paraphrase, because that paraphrase wraps across a
// line break in reviewer.md and is not a literal substring (see issue #219 plan discussion).
export const IMPLEMENTER_GATE_REQUIRED_MARKERS = [
  '5-step gate',
  '**IDENTIFY**',
  '**RUN**',
  '**READ**',
  '**VERIFY**',
  '**CLAIM**',
  'should work" / "should pass" / "probably" / "likely"',
  'based on the code" / "based on my analysis"',
];

export const REVIEWER_PROPORTIONALITY_REQUIRED_MARKERS = [
  'Suggestion Proportionality Gate',
  'abstraction layer (interface, factory, strategy) for a single',
];

const checkGateContentAssertions = (): CheckResult => {
  const implementerContent = readComposedAgentDoc('src/agents/implementer.md');
  const reviewerContent = readComposedAgentDoc('src/agents/reviewer.md');

  const errors = [
    ...findMissingGateMarkers(implementerContent, IMPLEMENTER_GATE_REQUIRED_MARKERS).map((m) => `implementer.md missing "${m}"`),
    ...findMissingGateMarkers(reviewerContent, REVIEWER_PROPORTIONALITY_REQUIRED_MARKERS).map((m) => `reviewer.md missing "${m}"`),
    ...findOnDemandStubDrift(read('src/agents/implementer.md'), loadAuditModules(path.join(root, ONDEMAND_GATE_MODULE_DIR)), IMPLEMENTER_GATE_STUB_SHAPE),
    ...spawnStepErrors(read),
  ];

  if (errors.length) return { id: 'V-GATE-01', ok: false, detail: errors.join('; ') };
  return { id: 'V-GATE-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — a single pure function returning this domain's
// CheckResult[], no side effects (console.log stays in scripts/verify.ts, the thin runner).
// scripts/verify.ts glob-discovers scripts/checks/*.check.ts and calls each module's exported
// runChecks() — no central registry file (ADR-007 critics' binding rejection of a check-registry
// hub).
export const runChecks = (): CheckResult[] => [
  checkAgentToolPolicy(),
  checkAgentFrontmatter(),
  checkDelegationContracts(),
  checkGateContentAssertions(),
];
