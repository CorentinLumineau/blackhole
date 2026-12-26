import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { supportsSymlinks, withTempDir } from './lib/test-fixtures.ts';
import {
  createArchitectureFromTemplate,
  hasAgentSurfaceTrigger,
  hasCodeSurfaceTrigger,
  isDocOnlyMarkdownDiff,
  needsAgentsSymlinkRepair,
  needsArchitectureRepair,
  needsJourneysSummaryRepair,
  readDiffFile,
  repairAgentsSymlink,
  repairJourneysSummary,
  resolveProjectName,
  ROOT_COMPANION_MD_FILES,
  runCompanionFileSync,
  templatePath,
} from './lib/companion-file-sync.ts';

const root = path.resolve(import.meta.dir, '..');
const templateSrc = path.join(root, 'templates', 'companion-files');

const makeFixtureRepo = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-file-sync-'));
  fs.mkdirSync(path.join(dir, 'templates', 'companion-files'), { recursive: true });
  for (const name of ['ARCHITECTURE.md', 'AGENTS.md']) {
    fs.copyFileSync(
      path.join(templateSrc, `${name}.template`),
      path.join(dir, 'templates', 'companion-files', `${name}.template`),
    );
  }
  fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.blackhole', 'config.json'),
    JSON.stringify({ repo: 'owner/my-project' }),
    'utf-8',
  );
  return dir;
};

describe('companion-file-sync helpers', () => {
  // Issue #766, Task 1 AC — the single named export other consumers (V-ADR-06 leg 2) import
  // instead of re-deriving the root companion file set from this file's per-function literals.
  test('ROOT_COMPANION_MD_FILES names exactly the three root companion files', () => {
    expect(ROOT_COMPANION_MD_FILES).toEqual(['ARCHITECTURE.md', 'AGENTS.md', 'README.md']);
  });

  test('isDocOnlyMarkdownDiff is true only for documentation markdown paths', () => {
    expect(isDocOnlyMarkdownDiff(['documentation/foo.md'])).toBe(true);
    expect(isDocOnlyMarkdownDiff(['documentation/foo.md', 'documentation/bar.md'])).toBe(true);
    expect(isDocOnlyMarkdownDiff(['src/foo.ts'])).toBe(false);
    expect(isDocOnlyMarkdownDiff(['documentation/foo.md', 'src/foo.ts'])).toBe(false);
  });

  test('hasCodeSurfaceTrigger matches src/ and rejects doc-only markdown', () => {
    expect(hasCodeSurfaceTrigger(['src/foo.ts'])).toBe(true);
    expect(hasCodeSurfaceTrigger(['documentation/foo.md'])).toBe(false);
    expect(hasCodeSurfaceTrigger(['package.json'])).toBe(true);
  });

  test('hasAgentSurfaceTrigger matches src/agents/ but rejects a path outside the agent surfaces', () => {
    expect(hasAgentSurfaceTrigger(['src/agents/foo.md'])).toBe(true);
        expect(hasAgentSurfaceTrigger(['skills/blackhole/agents/orchestrator.md'])).toBe(false);
    expect(hasAgentSurfaceTrigger(['src/foo.ts'])).toBe(false);
  });

  test('resolveProjectName reads config.repo segment', () => {
    const repo = makeFixtureRepo();
    try {
      expect(resolveProjectName(repo)).toBe('my-project');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('a config.json that does not parse stops a file that needs the project name, not one that does not', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, '.blackhole', 'config.json'), '{not json');
      expect(() => runCompanionFileSync(repo, ['src/foo.ts'])).toThrow('config.json');
      expect(fs.existsSync(path.join(repo, 'ARCHITECTURE.md'))).toBe(false);
      expect(runCompanionFileSync(repo, ['documentation/foo.md'])).toEqual({ repairs: [] });

      const journeys = path.join(repo, 'documentation', 'reference', 'journeys.md');
      fs.mkdirSync(path.dirname(journeys), { recursive: true });
      fs.writeFileSync(journeys, '---\ntype: reference\nstatus: current\n---\n\n# Journeys\n');
      expect(() => runCompanionFileSync(repo, ['src/foo.ts'])).toThrow('config.json');
      expect(fs.readFileSync(journeys, 'utf-8')).toContain('summary:');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('companion-file-sync repairs', () => {
  test('absent ARCHITECTURE.md + src diff creates file with project-name substituted', () => {
    const repo = makeFixtureRepo();
    try {
      expect(needsArchitectureRepair(repo, ['src/foo.ts'])).toBe(true);
      const repair = createArchitectureFromTemplate(repo, 'my-project');
      expect(repair).toEqual({
        vcode: 'V-ADA-01',
        file: 'ARCHITECTURE.md',
        action: 'created from templates/companion-files/ARCHITECTURE.md.template',
      });
      const content = fs.readFileSync(path.join(repo, 'ARCHITECTURE.md'), 'utf-8');
      expect(content).toContain('# Architecture: my-project');
      expect(content).not.toContain('{project-name}');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('absent ARCHITECTURE.md + documentation-only diff does not create', () => {
    const repo = makeFixtureRepo();
    try {
      expect(needsArchitectureRepair(repo, ['documentation/foo.md'])).toBe(false);
      const { repairs } = runCompanionFileSync(repo, ['documentation/foo.md']);
      expect(repairs).toEqual([]);
      expect(fs.existsSync(path.join(repo, 'ARCHITECTURE.md'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('existing ARCHITECTURE.md is never overwritten', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, 'ARCHITECTURE.md'), '# Existing\n', 'utf-8');
      expect(needsArchitectureRepair(repo, ['src/foo.ts'])).toBe(false);
      const repair = createArchitectureFromTemplate(repo, 'my-project');
      expect(repair).toBeNull();
      expect(fs.readFileSync(path.join(repo, 'ARCHITECTURE.md'), 'utf-8')).toBe('# Existing\n');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('regular-file AGENTS.md is left untouched — not repaired even with agent-surface diff', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'stale regular file\n', 'utf-8');
      expect(needsAgentsSymlinkRepair(repo)).toBe(false);
      const { repairs } = runCompanionFileSync(repo, ['src/agents/implementer.md']);
      expect(repairs.some((r) => r.file === 'CLAUDE.md')).toBe(false);
      expect(repairs.some((r) => r.file === 'AGENTS.md')).toBe(false);
      const stat = fs.lstatSync(path.join(repo, 'AGENTS.md'));
      expect(stat.isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf-8')).toBe('stale regular file\n');
      expect(fs.existsSync(path.join(repo, 'CLAUDE.md'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('directory-shaped AGENTS.md is left untouched — not repaired even with agent-surface diff', () => {
    const repo = makeFixtureRepo();
    try {
      fs.mkdirSync(path.join(repo, 'AGENTS.md'));
      expect(needsAgentsSymlinkRepair(repo)).toBe(false);
      const repairs = repairAgentsSymlink(repo, 'my-project');
      expect(repairs).toEqual([]);
      const stat = fs.lstatSync(path.join(repo, 'AGENTS.md'));
      expect(stat.isDirectory()).toBe(true);
      expect(fs.existsSync(path.join(repo, 'CLAUDE.md'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('broken symlink AGENTS.md + agent-surface diff still creates CLAUDE.md and re-symlinks', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, 'other-target.md'), 'not claude\n', 'utf-8');
      fs.symlinkSync('other-target.md', path.join(repo, 'AGENTS.md'));
      expect(needsAgentsSymlinkRepair(repo)).toBe(true);
      const { repairs } = runCompanionFileSync(repo, ['src/agents/implementer.md']);
      expect(repairs.some((r) => r.file === 'CLAUDE.md')).toBe(true);
      expect(repairs.some((r) => r.file === 'AGENTS.md' && r.action.includes('symlink'))).toBe(true);
      const stat = fs.lstatSync(path.join(repo, 'AGENTS.md'));
      expect(stat.isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(path.join(repo, 'AGENTS.md'))).toBe('CLAUDE.md');
      expect(fs.existsSync(path.join(repo, 'CLAUDE.md'))).toBe(true);

      // With CLAUDE.md in place only the link is repaired, which needs no project name.
      fs.unlinkSync(path.join(repo, 'AGENTS.md'));
      fs.writeFileSync(path.join(repo, '.blackhole', 'config.json'), '{not json');
      expect(runCompanionFileSync(repo, ['CLAUDE.md']).repairs.map((r) => r.file)).toEqual(['AGENTS.md']);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('an AGENTS.md link to a file that does not exist is replaced', () => {
    const repo = makeFixtureRepo();
    try {
      fs.symlinkSync('docs/absent.md', path.join(repo, 'AGENTS.md'));
      expect(repairAgentsSymlink(repo, 'my-project').map((r) => r.file)).toEqual(['CLAUDE.md', 'AGENTS.md']);
      expect(fs.readlinkSync(path.join(repo, 'AGENTS.md'))).toBe('CLAUDE.md');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('repairAgentsSymlink is no-op when valid symlink already exists', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Agents\n', 'utf-8');
      fs.symlinkSync('CLAUDE.md', path.join(repo, 'AGENTS.md'));
      expect(needsAgentsSymlinkRepair(repo)).toBe(false);
      const repairs = repairAgentsSymlink(repo, 'my-project');
      expect(repairs).toEqual([]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('companion-file-sync journeys summary repair (issue #728, retargeted issue #832 ADR-031 Phase 2)', () => {
  const journeysRelPath = path.join('documentation', 'reference', 'journeys.md');

  const writeJourneysDoc = (repo: string, extraFrontmatter = ''): void => {
    fs.mkdirSync(path.join(repo, 'documentation', 'reference'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, journeysRelPath),
      `---\ntype: reference\n${extraFrontmatter}status: template\n---\n\n# User Journeys\n`,
      'utf-8',
    );
  };

  test('a journeys.md missing summary: is repaired — summary backfilled, reported under V-ADA-09', () => {
    const repo = makeFixtureRepo();
    try {
      writeJourneysDoc(repo);
      expect(needsJourneysSummaryRepair(repo)).toBe(true);
      const repair = repairJourneysSummary(repo);
      expect(repair).toEqual({
        vcode: 'V-ADA-09',
        file: journeysRelPath,
        action: 'backfilled summary frontmatter on documentation/reference/journeys.md',
      });
      const content = fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8');
      expect(content).toContain(
        'summary: "User-journey inventory the ux-coherence hunt kind audits core-job coverage against"',
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('a journeys.md that already has summary: triggers no repair', () => {
    const repo = makeFixtureRepo();
    try {
      writeJourneysDoc(repo, 'summary: "Already set"\n');
      expect(needsJourneysSummaryRepair(repo)).toBe(false);
      expect(repairJourneysSummary(repo)).toBeNull();
      const content = fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8');
      const occurrences = content.split('summary:').length - 1;
      expect(occurrences).toBe(1);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('#3566 replaces an existing empty summary: placeholder in place and is idempotent', () => {
    for (const placeholder of ['summary:\n', 'summary:   \n', 'summary:\nsummary:\n']) {
      const repo = makeFixtureRepo();
      try {
        writeJourneysDoc(repo, placeholder);
        expect(needsJourneysSummaryRepair(repo)).toBe(true);
        const first = repairJourneysSummary(repo);
        expect(first?.vcode).toBe('V-ADA-09');
        expect(needsJourneysSummaryRepair(repo)).toBe(false);
        expect(repairJourneysSummary(repo)).toBeNull();
        const content = fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8');
        expect(content.match(/^\s*summary\s*:/gm)).toHaveLength(1);
        expect(content).toContain(
          'summary: "User-journey inventory the ux-coherence hunt kind audits core-job coverage against"',
        );
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    }
  });

  test('#3566 adds frontmatter cleanly without a stray blank line when journeys.md has no frontmatter', () => {
    const repo = makeFixtureRepo();
    try {
      fs.mkdirSync(path.join(repo, 'documentation', 'reference'), { recursive: true });
      fs.writeFileSync(path.join(repo, journeysRelPath), '# User Journeys\n', 'utf-8');
      expect(repairJourneysSummary(repo)?.vcode).toBe('V-ADA-09');
      expect(needsJourneysSummaryRepair(repo)).toBe(false);
      expect(fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8')).toBe(
        '---\nsummary: "User-journey inventory the ux-coherence hunt kind audits core-job coverage against"\n---\n# User Journeys\n',
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('no-op when documentation/reference/journeys.md is absent', () => {
    const repo = makeFixtureRepo();
    try {
      expect(needsJourneysSummaryRepair(repo)).toBe(false);
      expect(repairJourneysSummary(repo)).toBeNull();
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('runCompanionFileSync self-heals an existing journeys.md unconditionally, without a diff-path predicate', () => {
    const repo = makeFixtureRepo();
    try {
      writeJourneysDoc(repo);
      const { repairs } = runCompanionFileSync(repo, ['documentation/foo.md']);
      expect(repairs.some((r) => r.vcode === 'V-ADA-09')).toBe(true);
      const content = fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8');
      expect(content).toContain('summary:');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

// Issue #955 — the CLI flag renamed from its retired predecessor to --backfill-journeys-summary
// (issue #832 / ADR-031 Phase 2 already retargeted the repair itself; only the flag string was
// left behind). Same Bun.spawn subprocess convention as scripts/carry-staged-artifacts.test.ts.
// The retired flag's literal name is assembled at runtime (never written verbatim in source)
// so this permanent regression fixture does not itself count as a residual caller under the
// repo-wide zero-residual sweep (Task Breakdown "Repo-wide zero-residual sweep").
describe('companion-file-sync CLI — --backfill-journeys-summary flag (issue #955)', () => {
  const scriptsDir = path.join(root, 'scripts');
  const scriptPath = path.join(scriptsDir, 'lib', 'companion-file-sync.ts');
  const journeysRelPath = path.join('documentation', 'reference', 'journeys.md');
  const RETIRED_FLAG = '--' + ['upsert', 'journeys', 'index'].join('-');

  const run = (args: string[]) =>
    Bun.spawn(['bun', 'run', scriptPath, ...args], { cwd: scriptsDir, stdout: 'pipe', stderr: 'pipe' });

  const writeJourneysDocMissingSummary = (repo: string): void => {
    fs.mkdirSync(path.join(repo, 'documentation', 'reference'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, journeysRelPath),
      '---\ntype: reference\nstatus: template\n---\n\n# User Journeys\n',
      'utf-8',
    );
  };

  test('--backfill-journeys-summary backfills summary: and reports V-ADA-09 on stdout', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-file-sync-cli-'));
    try {
      writeJourneysDocMissingSummary(repo);
      const proc = run(['--repo-root', repo, '--backfill-journeys-summary']);
      const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      expect(code).toBe(0);
      const parsed = JSON.parse(stdout);
      expect(parsed.repairs).toEqual([
        {
          vcode: 'V-ADA-09',
          file: journeysRelPath,
          action: 'backfilled summary frontmatter on documentation/reference/journeys.md',
        },
      ]);
      const content = fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8');
      expect(content).toContain('summary:');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('the retired predecessor flag no longer performs the repair — falls through to USAGE/exit-2', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-file-sync-cli-'));
    try {
      writeJourneysDocMissingSummary(repo);
      const proc = run(['--repo-root', repo, RETIRED_FLAG]);
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      expect(code).toBe(2);
      expect(stderr).toContain('Usage:');
      expect(stdout).toBe('');
      // The repair must not have fired despite the (now-unrecognized) old flag being passed.
      const content = fs.readFileSync(path.join(repo, journeysRelPath), 'utf-8');
      expect(content).not.toContain('summary:');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!supportsSymlinks())('companion-file-sync CLI — --scaffold-agents flag', () => {
  const scaffold = (repo: string) => {
    const r = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts/lib/companion-file-sync.ts'), '--repo-root', repo, '--scaffold-agents'], { stdout: 'pipe', stderr: 'pipe' });
    expect(r.stderr.toString() + r.exitCode).toBe('0');
    return JSON.parse(r.stdout.toString()).repairs.map((c: { file: string }) => c.file);
  };
  const linkOf = (repo: string) => fs.readlinkSync(path.join(repo, 'AGENTS.md'));

  test('a project with neither file gets CLAUDE.md from the template and the link, once', () => {
    withTempDir('scaffold-agents-', (repo) => {
      fs.mkdirSync(path.join(repo, '.blackhole'));
      fs.writeFileSync(path.join(repo, '.blackhole', 'config.json'), JSON.stringify({ repo: 'acme/widget' }));
      expect(scaffold(repo)).toEqual(['CLAUDE.md', 'AGENTS.md']);
      expect(linkOf(repo)).toBe('CLAUDE.md');
      expect(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf-8')).toStartWith('# Agents: widget\n');
      expect(scaffold(repo)).toEqual([]);
    });
  });

  test('an existing CLAUDE.md keeps its content and gets the link', () => {
    withTempDir('scaffold-agents-', (repo) => {
      fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'mine\n');
      expect(scaffold(repo)).toEqual(['AGENTS.md']);
      expect(linkOf(repo)).toBe('CLAUDE.md');
      expect(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf-8')).toBe('mine\n');
    });
  });

  test('an existing AGENTS.md, file or link, is left alone and no CLAUDE.md is written', () => {
    withTempDir('scaffold-agents-', (repo) => {
      const agents = path.join(repo, 'AGENTS.md');
      fs.writeFileSync(agents, 'mine\n');
      expect(scaffold(repo)).toEqual([]);
      expect(fs.readFileSync(agents, 'utf-8')).toBe('mine\n');
      fs.unlinkSync(agents);
      fs.symlinkSync('docs/absent.md', agents);
      expect(scaffold(repo)).toEqual([]);
      expect(linkOf(repo)).toBe('docs/absent.md');
      expect(fs.existsSync(path.join(repo, 'CLAUDE.md'))).toBe(false);
    });
  });

  test.each(['AGENTS.md', '../outside.md', 'CLAUDE.md'])('a CLAUDE.md link to %s, which does not resolve, stops before any write', (target) => {
    withTempDir('scaffold-agents-', (dir) => {
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(repo);
      fs.symlinkSync(target, path.join(repo, 'CLAUDE.md'));
      expect(scaffold(repo)).toEqual([]);
      expect(fs.readdirSync(repo)).toEqual(['CLAUDE.md']);
      expect(fs.readdirSync(dir)).toEqual(['repo']);
    });
  });

  test('the bootstrap step creates the pair with this command, not from the template by hand', () => {
    const step = /\*\*Companion-file scaffold\*\*[\s\S]*?\n3\. /.exec(fs.readFileSync(path.join(root, 'src/SKILL.md'), 'utf-8'))![0];
    expect(step).toContain('scripts/lib/companion-file-sync.ts --repo-root <path> --scaffold-agents');
    expect(step).not.toContain('`ARCHITECTURE.md`/`AGENTS.md`');
  });
});

describe('fixtures/companion-file-sync', () => {
  const fixtureRoot = path.join(root, 'fixtures', 'companion-file-sync');

  test('fixture tree exists with templates', () => {
    expect(fs.existsSync(path.join(fixtureRoot, 'templates', 'companion-files', 'ARCHITECTURE.md.template'))).toBe(
      true,
    );
  });
});

describe('companion template plugin-root resolution', () => {
  test('resolves from BLACKHOLE_PLUGIN_ROOT, then CLAUDE_PLUGIN_ROOT, then installRoot, then repoRoot fallback', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-template-res-'));
    try {
      const makeRoot = (name: string, withTemplate: boolean): string => {
        const dir = path.join(base, name);
        fs.mkdirSync(dir, { recursive: true });
        if (withTemplate) {
          fs.mkdirSync(path.join(dir, 'templates', 'companion-files'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'templates', 'companion-files', 'ARCHITECTURE.md.template'), `# ${name}\n`);
        }
        return dir;
      };

      const bhRoot = makeRoot('bh-plugin', true);
      const claudeRoot = makeRoot('claude-plugin', true);
      const installRoot = makeRoot('install-root', true);
      const emptyInstall = makeRoot('empty-install', false);
      const consumerRepo = makeRoot('consumer-repo', false);
      const repoWithTemplates = makeRoot('repo-with-templates', true);

      expect(
        templatePath(consumerRepo, 'ARCHITECTURE.md', {
          env: { BLACKHOLE_PLUGIN_ROOT: bhRoot, CLAUDE_PLUGIN_ROOT: claudeRoot },
          installRoot,
        }),
      ).toBe(path.join(bhRoot, 'templates', 'companion-files', 'ARCHITECTURE.md.template'));

      expect(
        templatePath(consumerRepo, 'ARCHITECTURE.md', {
          env: { CLAUDE_PLUGIN_ROOT: claudeRoot },
          installRoot,
        }),
      ).toBe(path.join(claudeRoot, 'templates', 'companion-files', 'ARCHITECTURE.md.template'));

      expect(
        templatePath(consumerRepo, 'ARCHITECTURE.md', {
          env: {},
          installRoot,
        }),
      ).toBe(path.join(installRoot, 'templates', 'companion-files', 'ARCHITECTURE.md.template'));

      expect(
        templatePath(repoWithTemplates, 'ARCHITECTURE.md', {
          env: {},
          installRoot: emptyInstall,
        }),
      ).toBe(path.join(repoWithTemplates, 'templates', 'companion-files', 'ARCHITECTURE.md.template'));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test('createArchitectureFromTemplate succeeds in a consumer repo that has no local templates/ directory', () => {
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-consumer-'));
    try {
      const repair = createArchitectureFromTemplate(consumer, 'consumer-app');
      expect(repair?.vcode).toBe('V-ADA-01');
      expect(fs.readFileSync(path.join(consumer, 'ARCHITECTURE.md'), 'utf-8')).toContain('# Architecture: consumer-app');
    } finally {
      fs.rmSync(consumer, { recursive: true, force: true });
    }
  });
});


describe('companion-file-sync edges', () => {
  test('templatePath falls back to the repo path when no root holds the template', () => {
    const repo = makeFixtureRepo();
    try {
      expect(templatePath(repo, 'NOPE.md', { env: {}, installRoot: repo })).toBe(
        path.join(repo, 'templates', 'companion-files', 'NOPE.md.template'),
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('an absolute AGENTS.md link to CLAUDE.md needs no repair', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'x');
      fs.symlinkSync(path.join(repo, 'CLAUDE.md'), path.join(repo, 'AGENTS.md'));
      expect(needsAgentsSymlinkRepair(repo)).toBe(false);
      expect(repairAgentsSymlink(repo)).toEqual([]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('readDiffFile keeps trimmed paths and drops blanks and comments', () => {
    const repo = makeFixtureRepo();
    try {
      const file = path.join(repo, 'diff.txt');
      fs.writeFileSync(file, '# changed\r\n src/a.ts \r\n\r\nREADME.md\n');
      expect(readDiffFile(file)).toEqual(['src/a.ts', 'README.md']);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('companion-file-sync CLI — repair, template lookup and usage', () => {
  const scriptPath = path.join(root, 'scripts', 'lib', 'companion-file-sync.ts');
  const run = (...args: string[]) => {
    const r = Bun.spawnSync(['bun', 'run', scriptPath, ...args], { cwd: path.join(root, 'scripts'), timeout: 60_000 });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };

  test('--diff-file repairs ARCHITECTURE.md for a code change', () => {
    const repo = makeFixtureRepo();
    try {
      fs.writeFileSync(path.join(repo, 'diff.txt'), 'src/a.ts\n');
      const { code, stdout } = run('--repo-root', repo, '--diff-file', path.join(repo, 'diff.txt'));
      expect(code).toBe(0);
      expect(JSON.parse(stdout).repairs.map((r: { file: string }) => r.file)).toEqual(['ARCHITECTURE.md']);
      expect(fs.readFileSync(path.join(repo, 'ARCHITECTURE.md'), 'utf-8')).toContain('my-project');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('--template-path prints the template file and exits 1 for an unknown name', () => {
    const repo = makeFixtureRepo();
    try {
      const found = run('--repo-root', repo, '--template-path', 'ARCHITECTURE.md');
      expect(found.code).toBe(0);
      expect(found.stdout.trim()).toEndWith(path.join('templates', 'companion-files', 'ARCHITECTURE.md.template'));
      expect(run('--repo-root', repo, '--template-path', 'NOPE.md')).toEqual({ code: 1, stdout: '', stderr: 'no companion template named NOPE.md\n' });
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test.each([[[] as string[]], [['--repo-root', '.']]])('%j prints usage and exits 2', (args) => {
    const res = run(...args);
    expect(res.code).toBe(2);
    expect(res.stderr).toStartWith('Usage: ');
  });
});

test('resolveProjectName falls back to the folder name without an owner/repo config', () => {
  const repo = makeFixtureRepo();
  try {
    fs.writeFileSync(path.join(repo, '.blackhole', 'config.json'), '{"repo":"solo"}');
    expect(resolveProjectName(repo)).toBe(path.basename(repo));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
