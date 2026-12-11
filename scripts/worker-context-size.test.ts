import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { AGENT_NAMES, CLAUDE_RULES_BYTE_CEILING, CLAUDE_RULES_LIST } from './lib/build/facts.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { computeAgentTokens, estimateTokens, MANDATORY_READS, measureClaudeRules, sizeReport } from './worker-context-size.ts';

const root = path.resolve(import.meta.dirname, '..');

// Issue #1387 — the worker-context size report. Every figure is bytes / 4, an estimate and not
// tokenizer output; the ceiling test below is what turns the saving into a regression guard.

// Reviewer definition ceiling after the on-demand split. The pre-split compiled definition was
// 22,247 estimated tokens (88,990 bytes), so this is a falsifiable bound, not a restated total.
// Measured 13,585 after the reviewer return contract moved out of the shared worker schemas, so
// that move freed no reviewer-shell tokens. 14,000 keeps ~400 tokens (~3%) of headroom for the
// next reviewer addition while staying ~37% below the pre-split baseline; a larger ceiling would
// need the shell itself trimmed first.
const REVIEWER_TOKEN_CEILING = 14_000;

// Implementer definition ceiling after its conditional gates (bugfix, conflict resolution,
// promote review artifact, companion-file sync, visual evidence, shadcn) moved to on-demand
// modules. The pre-split compiled definition was 53,338 bytes (13,334 estimated tokens).
const IMPLEMENTER_TOKEN_CEILING = 11_300;

const withTmpRoot = <T>(files: Record<string, string>, fn: (dir: string) => T): T =>
  withTempDir('wcs-', (dir) => {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
    return fn(dir);
  });

describe('estimateTokens', () => {
  test('floors bytes / 4 so the plan baseline of 88,990 bytes reads 22,247', () => {
    expect(estimateTokens(88_990)).toBe(22_247);
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(3)).toBe(0);
  });
});

describe('computeAgentTokens', () => {
  test('measures the byte length of the named file under the given root', () => {
    withTmpRoot({ 'agents/reviewer.md': 'x'.repeat(400) }, (dir) => {
      expect(computeAgentTokens('agents/reviewer.md', dir)).toBe(100);
    });
  });

  test('counts multi-byte characters by bytes, not by code points', () => {
    withTmpRoot({ 'agents/a.md': '§'.repeat(40) }, (dir) => {
      expect(computeAgentTokens('agents/a.md', dir)).toBe(20);
    });
  });

  test('a missing file is an error, never a silent zero', () => {
    withTmpRoot({}, (dir) => {
      expect(() => computeAgentTokens('agents/none.md', dir)).toThrow(/none\.md/);
    });
  });
});

describe('sizeReport', () => {
  test('lists every agent definition and every mandatory-read file with tokens and bytes', () => {
    withTmpRoot(
      {
        ...Object.fromEntries(AGENT_NAMES.map((n) => [`agents/${n}.md`, 'a'.repeat(4)])),
        'agents/reviewer.md': 'r'.repeat(80),
        'agents/implementer.md': 'i'.repeat(40),
        ...Object.fromEntries(MANDATORY_READS.map((f) => [f, 'm'.repeat(8)])),
      },
      (dir) => {
        const report = sizeReport(dir);
        expect(report.estimate).toBe('bytes/4');
        expect(report.agents.reviewer).toEqual({ bytes: 80, tokens: 20 });
        expect(report.agents.implementer).toEqual({ bytes: 40, tokens: 10 });
        for (const f of MANDATORY_READS) expect(report.reads[f]).toEqual({ bytes: 8, tokens: 2 });
      },
    );
  });

  test('live tree: all nine agents and the five mandatory reads are measured', () => {
    const report = sizeReport(root);
    expect(Object.keys(report.agents).sort()).toEqual([
      'auditor', 'coordinator', 'hunter', 'implementer', 'investigator', 'orchestrator', 'planner', 'reviewer', 'router',
    ]);
    expect(Object.keys(report.reads).sort()).toEqual([...MANDATORY_READS].sort());
  });

  test('live tree: the reviewer definition stays at or below the ceiling', () => {
    expect(sizeReport(root).agents.reviewer.tokens).toBeLessThanOrEqual(REVIEWER_TOKEN_CEILING);
  });

  test('live tree: the implementer definition stays at or below the ceiling', () => {
    expect(sizeReport(root).agents.implementer.tokens).toBeLessThanOrEqual(IMPLEMENTER_TOKEN_CEILING);
  });

  test('measures .claude/rules/*.md bytes and estimated tokens', () => {
    withTmpRoot(
      {
        '.claude/rules/blackhole-protocol.md': 'p'.repeat(400),
        '.claude/rules/opportunistic-fix.md': 'o'.repeat(200),
      },
      (dir) => {
        const measured = measureClaudeRules(dir);
        expect(measured.files).toEqual({
          '.claude/rules/blackhole-protocol.md': { bytes: 400, tokens: 100 },
          '.claude/rules/opportunistic-fix.md': { bytes: 200, tokens: 50 },
        });
        expect(measured.total).toEqual({ bytes: 600, tokens: 150 });
      },
    );
  });

  test('live tree: .claude/rules/ contains only always-on rules and stays under the byte ceiling', () => {
    const report = sizeReport(root);
    expect(Object.keys(report.claudeRules.files).sort()).toEqual(
      CLAUDE_RULES_LIST.map((f) => `.claude/rules/${f}`).sort(),
    );
    expect(report.claudeRules.total.bytes).toBeLessThanOrEqual(CLAUDE_RULES_BYTE_CEILING);
  });
});

describe('per-role schema split', () => {
  const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
  const headings = (text: string): string[] => text.split('\n').filter((l) => /^#{1,3} /.test(l));

  test('the reviewer contract lives in reviewer-schemas.md and no longer in worker-schemas.md', () => {
    expect(headings(read('src/references/reviewer-schemas.md'))).toContain('## Reviewer (`reviewer`)');
    expect(headings(read('src/references/worker-schemas.md'))).not.toContain('## Reviewer (`reviewer`)');
  });

  test('a reviewer reads under half of the bytes the pre-split worker-schemas.md cost it', () => {
    const PRE_SPLIT_BYTES = 33_993;
    const reviewerBytes = fs.statSync(path.join(root, 'src/references/reviewer-schemas.md')).size;
    expect(reviewerBytes).toBeLessThan(PRE_SPLIT_BYTES / 2);
  });

  test('every reviewer-contract citation names the file that holds the section', () => {
    const files = ['src/agents', 'src/references', 'scripts/lib'].flatMap((dir) =>
      (fs.readdirSync(path.join(root, dir), { recursive: true }) as string[])
        .filter((f) => /\.(md|ts)$/.test(f))
        .map((f) => path.join(dir, f)),
    );
    const stale = files.filter((f) => /worker-schemas\.md`? (§ Reviewer|reviewer contract)/.test(read(f)));
    expect(stale).toEqual([]);
  });
});

describe('CLI', () => {
  test('--json prints parseable JSON with the reviewer token figure', () => {
    const run = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts/worker-context-size.ts'), '--json'], { cwd: root });
    expect(run.exitCode).toBe(0);
    const parsed = JSON.parse(run.stdout.toString());
    expect(parsed.agents.reviewer.tokens).toBeLessThanOrEqual(REVIEWER_TOKEN_CEILING);
    expect(parsed.claudeRules.total.bytes).toBeLessThanOrEqual(CLAUDE_RULES_BYTE_CEILING);
    expect(parsed.estimate).toBe('bytes/4');
  });

  test('an unknown flag exits 2 with the usage line', () => {
    const run = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts/worker-context-size.ts'), '--bogus'], { cwd: root });
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain('usage:');
  });
});
