import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';

// Pins the Claude Code plugin-validate CI step: `--strict` on `.` and the marketplace bundle,
// plus `claude plugin test` only when a tests/ tree exists. The step must run on pull_request
// (neither the hosted nor the pool runners preinstall the CLI).
// Resolves paths via this file's dirname so the test is not a check-utils consumer
// (V-BLASTRADIUS-01).

const REPO = path.join(import.meta.dirname, '..');
const WORKFLOW = path.join(REPO, '.github', 'workflows', 'verify.yml');
const ROOT_AGENTS = path.join(REPO, 'agents');

const TRUST = "github.event_name == 'push' || (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository)";

describe('verify.yml Claude plugin validate step', () => {
  const yaml = fs.readFileSync(WORKFLOW, 'utf-8');

  // The `runs-on:` line of one top-level job, found by slicing the job block (no YAML parser dependency).
  const runsOn = (job: string): string => {
    const start = yaml.indexOf(`\n  ${job}:\n`);
    expect(start, job).toBeGreaterThan(-1);
    const rest = yaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    const m = block.match(/^ {4}runs-on: (.+)$/m);
    expect(m, `${job} runs-on`).not.toBeNull();
    return m![1];
  };

  test.each(['verify', 'claude-plugin-validate'])('%s routes to the pool only on a trusted event, hosted otherwise', (job) => {
    const line = runsOn(job);
    expect(line).toContain(TRUST);
    expect(line).not.toContain('pull_request_target');
    expect(line).toContain('"self-hosted","mba"');
    // The fork/untrusted branch of the expression resolves to a GitHub-hosted runner.
    expect(line).toMatch(/\|\| ('"ubuntu-latest"'|format\('\["\{0\}"\]', matrix\.os\))/);
  });

  test('the protocol-conformance aggregate stays GitHub-hosted', () => {
    expect(runsOn('protocol-conformance')).toBe('ubuntu-latest');
  });

  test('runs claude plugin validate --strict against the repo root and the marketplace bundle', () => {
    expect(yaml).toContain('claude plugin validate --strict .');
    expect(yaml).toContain('claude plugin validate --strict plugins/blackhole-claude');
  });

  test('runs on pull_request: not gated to push, always installs the CLI', () => {
    expect(yaml).toContain('name: Validate Claude plugin (strict)');
    expect(yaml).toContain('name: Setup Claude Code CLI');
    expect(runsOn('claude-plugin-validate')).toContain(`'[\"self-hosted\",\"mba\"]' || '\"ubuntu-latest\"'`);
    expect(yaml).not.toMatch(/name: Setup Claude Code CLI\n\s*if:/);
  });

  test('pins Claude Code CLI 2.1.296 instead of curl | bash latest', () => {
    expect(yaml).toContain('npm i -g @anthropic-ai/claude-code@2.1.296');
    expect(yaml).not.toContain('https://claude.ai/install.sh');
  });

  test('invokes claude plugin test only when a tests/ tree exists', () => {
    expect(yaml).toMatch(/if \[ -d plugins\/blackhole-claude\/tests \] \|\| \[ -d tests \]/);
    expect(yaml).toContain('claude plugin test');
  });
});

describe('plugin-validate surface at repo root', () => {
  test('project CLAUDE.md lives under .claude/ not the plugin root', () => {
    expect(fs.existsSync(path.join(REPO, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(REPO, '.claude', 'CLAUDE.md'))).toBe(true);
  });

  test('skills.sh agents carry YAML frontmatter (name + description)', () => {
    const files = fs.readdirSync(ROOT_AGENTS).filter((f) => f.endsWith('.md')).sort();
    expect(files).toEqual([
      'coordinator.md',
      'hunter.md',
      'implementer.md',
      'investigator.md',
      'orchestrator.md',
      'planner.md',
      'reviewer.md',
      'router.md',
    ]);
    for (const file of files) {
      const text = fs.readFileSync(path.join(ROOT_AGENTS, file), 'utf-8');
      expect(text.startsWith('---\n'), file).toBe(true);
      expect(text, file).toContain('name:');
      expect(text, file).toContain('description:');
    }
  });
});

describe('plugin-validate surface at plugins/blackhole-claude', () => {
  const bundle = path.join(REPO, 'plugins', 'blackhole-claude');

  test('compiled SKILL.md keeps YAML frontmatter (name + description)', () => {
    const skill = fs.readFileSync(path.join(bundle, 'skills', 'blackhole', 'SKILL.md'), 'utf-8');
    expect(skill.startsWith('---\n')).toBe(true);
    expect(skill).toContain('name: blackhole');
    expect(skill).toContain('description:');
  });

  test('hooks.json registers only the SessionStart plugin-root export, no PreToolUse', () => {
    const parsed = JSON.parse(fs.readFileSync(path.join(bundle, 'hooks', 'hooks.json'), 'utf-8')) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    expect(Object.keys(parsed.hooks)).toEqual(['SessionStart']);
    for (const entry of parsed.hooks.SessionStart) {
      for (const h of entry.hooks) expect(h.command).toContain('BLACKHOLE_PLUGIN_ROOT');
    }
  });
});
