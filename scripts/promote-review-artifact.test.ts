import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { renderReviewMarkdown, selectReviewFindings } from './lib/promote-review-artifact.ts';
import { buildDocIndexRows } from './lib/doc-index-generate.ts';
import { makeTempDir } from './lib/fs.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { reviewArtifactContentMatchesLedger } from './lib/merge-gate/review-artifact.ts';

const root = path.resolve(import.meta.dirname, '..');
const fixtureLedger = JSON.parse(
  fs.readFileSync(
    path.join(root, 'fixtures/promote-review-artifact/multi-iteration-ledger.json'),
    'utf-8',
  ),
);
const deferredOnlyLedger = JSON.parse(
  fs.readFileSync(
    path.join(root, 'fixtures/promote-review-artifact/deferred-only-ledger.json'),
    'utf-8',
  ),
);
const deferredMultiLedger = JSON.parse(
  fs.readFileSync(
    path.join(root, 'fixtures/promote-review-artifact/deferred-multi-ledger.json'),
    'utf-8',
  ),
);
const openWarnLedger = JSON.parse(
  fs.readFileSync(
    path.join(root, 'fixtures/promote-review-artifact/open-warn-ledger.json'),
    'utf-8',
  ),
);
const caseAndUnderscoreLedger = JSON.parse(
  fs.readFileSync(
    path.join(root, 'fixtures/promote-review-artifact/case-and-underscore-ledger.json'),
    'utf-8',
  ),
);

describe('selectReviewFindings', () => {
  test('a review recorded on another issue of the PR is selected, a review of another PR is not', () => {
    const row = { vcode: 'V-TEST-01', severity: 'WARN', phase: 'review', summary: 's', status: 'open', line: 1 };
    const ledger = {
      findings: [
        { ...row, id: 'F-1', file: 'a.ts', issue_ref: 42, pr_ref: 50 },
        { ...row, id: 'F-2', file: 'b.ts', issue_ref: 42, pr_ref: 51 },
        { ...row, id: 'F-3', file: 'c.ts', issue_ref: 42, pr_ref: 50, phase: 'plan' },
      ],
    } as unknown as Parameters<typeof selectReviewFindings>[0];
    expect(selectReviewFindings(ledger, 41, 50).map((f) => f.id)).toEqual(['F-1']);
  });

  test('omits recheck-fixed and fixed-in-pr rows; retains not_fixed', () => {
    const selected = selectReviewFindings(fixtureLedger, 445, 901);
    const ids = selected.map((f) => f.id).sort();
    expect(ids).toEqual(['F-00002']);
  });

  test('sorts by byte order, not locale collation (case + underscore, issue #791)', () => {
    const selected = selectReviewFindings(caseAndUnderscoreLedger, 791, 900);
    expect(selected.map((f) => f.file)).toEqual(['scripts/Zeta.ts', 'scripts/apple_file.ts']);
  });

  test('dedups a repeated vcode/file/line key: later pr_ref wins, then higher severity on the same pr_ref', () => {
    const row = (id: string, vcode: string, severity: string, pr_ref: number) => ({
      id,
      vcode,
      severity,
      phase: 'review',
      issue_ref: 50,
      pr_ref,
      file: 'scripts/a.ts',
      line: 1,
      summary: id,
      status: 'open',
    });
    const selected = selectReviewFindings(
      {
        findings: [
          row('F-1', 'V-DRY-01', 'BLOCK', 10),
          row('F-2', 'V-DRY-01', 'WARN', 11),
          row('F-3', 'V-KISS-03', 'WARN', 12),
          row('F-4', 'V-KISS-03', 'BLOCK', 12),
          row('F-5', 'V-KISS-03', 'WARN', 12),
        ],
      },
      50,
      12,
    );
    expect(selected.map((f) => f.id)).toEqual(['F-4', 'F-2']);
  });

  test.each(['resolved', 'fixed-in-pr'])('#2941 a %s BLOCK whose latest recheck is not_fixed is selected and blocks the verdict', (status) => {
    const ledger = {
      findings: [
        { id: 'F-9', vcode: 'V-DRY-01', severity: 'BLOCK', phase: 'review', issue_ref: 50, pr_ref: 12, file: 'scripts/a.ts', line: 1, summary: 'x', status, recheck: [{ verdict: 'fixed' }, { verdict: 'not_fixed' }] },
      ],
    } as never;
    expect(selectReviewFindings(ledger, 50, 12).map((f) => f.id)).toEqual(['F-9']);
    const out = renderReviewMarkdown({ issueNumber: 50, issueTitle: 't', prNumber: 12, branchName: 'b', headSha: 'deadbeef', ledger, today: '2026-08-12' });
    expect(out.markdown).toContain('**Verdict: CHANGES REQUESTED**');
  });

  test.each(['wrong', 'intentional', 'not-worth'])('a BLOCK finding closed as %s is not promoted', (status) => {
    const selected = selectReviewFindings(
      {
        findings: [
          { id: 'F-9', vcode: 'V-DRY-01', severity: 'BLOCK', phase: 'review', issue_ref: 50, pr_ref: 12, file: 'scripts/a.ts', line: 1, summary: 'x', status, reason: 'closed by author' },
        ],
      } as never,
      50,
      12,
    );
    expect(selected).toEqual([]);
  });
});

describe('renderReviewMarkdown', () => {
  test('renders review frontmatter and findings table', () => {
    const out = renderReviewMarkdown({
      issueNumber: 445,
      issueTitle: 'Durable plan and review artifact promotion',
      prNumber: 901,
      branchName: 'blackhole/issue-445',
      headSha: 'deadbeefcafebabe',
      ledger: fixtureLedger,
      today: '2026-08-12',
    });

    expect(out.markdown).toContain('type: review');
    expect(out.markdown).toContain('**Verdict: CHANGES REQUESTED**');
    expect(out.markdown).toContain('V-DRY-01');
    expect(out.markdown).not.toContain('V-KISS-03');
    expect(out.targetPath).toContain('documentation/reviews/review-');
    expect(out.indexRow).toContain('| reviews/');
  });

  test('a single deferred row does not flip the verdict to CHANGES REQUESTED', () => {
    const out = renderReviewMarkdown({
      issueNumber: 706,
      issueTitle: 'Deferred-only ledger regression',
      prNumber: 732,
      branchName: 'blackhole/issue-706',
      headSha: 'deadbeefcafebabe',
      ledger: deferredOnlyLedger,
      today: '2026-08-12',
    });

    expect(out.verdict).toBe('LGTM');
    expect(out.markdown).toContain('V-GROUND-01');
  });

  test('multiple deferred rows do not flip the verdict; each stays visible in disclosure', () => {
    const out = renderReviewMarkdown({
      issueNumber: 717,
      issueTitle: 'Deferred-multi ledger regression',
      prNumber: 750,
      branchName: 'blackhole/issue-717',
      headSha: 'deadbeefcafebabe',
      ledger: deferredMultiLedger,
      today: '2026-08-12',
    });

    expect(out.verdict).toBe('LGTM');
    expect(out.markdown).toContain('scripts/lib/promote-review-artifact.ts:30');
    expect(out.markdown).toContain('scripts/lib/concern-slug.ts:8');
  });

  test('an open WARN with zero BLOCK renders LGTM but stays visible in disclosure (issue #757)', () => {
    const out = renderReviewMarkdown({
      issueNumber: 747,
      issueTitle: 'Open-warn verdict regression',
      prNumber: 753,
      branchName: 'blackhole/issue-747',
      headSha: 'deadbeefcafebabe',
      ledger: openWarnLedger,
      today: '2026-08-12',
    });

    expect(out.verdict).toBe('LGTM');
    expect(out.markdown).toContain('**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.');
    expect(out.markdown).toContain('V-DOC-01');
    expect(out.markdown).toContain('### Deferred (not counted toward verdict)');
    expect(out.markdown).toContain('V-DOC-06');
  });

  const summaryInput = {
    issueNumber: 445,
    issueTitle: 'Durable plan and review artifact promotion',
    prNumber: 901,
    branchName: 'blackhole/issue-445',
    headSha: 'deadbeefcafebabe',
    ledger: fixtureLedger,
    today: '2026-08-12',
  };

  test('emits a JSON-quoted summary frontmatter key matching the index-row summary (issue #992)', () => {
    const out = renderReviewMarkdown(summaryInput);
    const frontmatter = out.markdown.split('\n---\n')[0]!;

    expect(frontmatter).toContain('\nsummary: "Review artifact for issue #445 (CHANGES REQUESTED)"\n');
    expect(out.indexRow).toContain('| Review artifact for issue #445 (CHANGES REQUESTED) |');
  });

  test('the root-INDEX generator reads the promoted summary back, not an empty cell (issue #992)', () => {
    const out = renderReviewMarkdown(summaryInput);
    const docsDir = path.join(makeTempDir('promote-review-summary'), 'documentation');
    try {
      const full = path.join(docsDir, out.targetPath.replace(/^documentation\//, ''));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, out.markdown);

      const rows = buildDocIndexRows(docsDir);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.summary).toBe('Review artifact for issue #445 (CHANGES REQUESTED)');
    } finally {
      fs.rmSync(path.dirname(docsDir), { recursive: true, force: true });
    }
  });

  test('a freshly promoted artifact still passes the merge-gate ledger re-render parity check (issue #992)', () => {
    const out = renderReviewMarkdown(summaryInput);
    const repoRoot = makeTempDir('promote-review-parity');
    try {
      const full = path.join(repoRoot, out.targetPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, out.markdown);

      const result = reviewArtifactContentMatchesLedger({
        issueTitle: summaryInput.issueTitle,
        issueNumber: summaryInput.issueNumber,
        prNumber: summaryInput.prNumber,
        branchName: summaryInput.branchName,
        headSha: summaryInput.headSha,
        ledger: summaryInput.ledger,
        repoRoot,
      });
      expect(result).toEqual({ ok: true });
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});

describe('promote-review-artifact CLI', () => {
  test('exits 0 on fixture input', async () => {
    const outDir = fs.mkdtempSync(path.join(root, 'fixtures/promote-review-artifact/out-'));
    const proc = Bun.spawn(
      [
        'bun',
        'run',
        path.join(root, 'scripts/promote-review-artifact.ts'),
        '--ledger',
        path.join(root, 'fixtures/promote-review-artifact/multi-iteration-ledger.json'),
        '--issue',
        '445',
        '--title',
        'Durable plan and review artifact promotion',
        '--pr',
        '901',
        '--branch',
        'blackhole/issue-445',
        '--head',
        'deadbeefcafebabe',
        '--out-dir',
        outDir,
      ],
      { cwd: root, stdout: 'pipe', stderr: 'pipe' },
    );
    const code = await proc.exited;
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(outDir, 'review.md'))).toBe(true);
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  // Regression coverage: a complete, valid required-flag set alongside one unrecognized flag
  // must still exit 2 — an unrecognized flag is malformed usage, not a value to silently drop.
  test('a valid required-flag set plus one unrecognized flag exits 2 with usage on stderr', async () => {
    const proc = Bun.spawn(
      [
        'bun',
        'run',
        path.join(root, 'scripts/promote-review-artifact.ts'),
        '--ledger',
        path.join(root, 'fixtures/promote-review-artifact/multi-iteration-ledger.json'),
        '--issue',
        '445',
        '--title',
        'Durable plan and review artifact promotion',
        '--pr',
        '901',
        '--branch',
        'blackhole/issue-445',
        '--head',
        'deadbeefcafebabe',
        '--bogus-flag',
      ],
      { cwd: root, stdout: 'pipe', stderr: 'pipe' },
    );
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });

  test('a ledger that does not parse is named', () => {
    withTempDir('promote-review-', (dir) => {
      const ledger = path.join(dir, 'findings-ledger.json');
      fs.writeFileSync(ledger, '{ broken');
      const proc = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts/promote-review-artifact.ts'), '--ledger', ledger, '--issue', '445', '--title', 't', '--pr', '901', '--branch', 'b', '--head', 'deadbeefcafebabe'], { cwd: root });
      expect(proc.exitCode).toBe(2);
      expect(proc.stderr.toString()).toStartWith(`promote-review-artifact: ${ledger}: `);
    });
  });

  test('without --title it reads the title from the queue beside the ledger', () => {
    const dir = fs.mkdtempSync(path.join(root, 'fixtures/promote-review-artifact/out-'));
    try {
      const ledger = path.join(dir, 'findings-ledger.json');
      fs.copyFileSync(path.join(root, 'fixtures/promote-review-artifact/multi-iteration-ledger.json'), ledger);
      const cli = () => Bun.spawnSync(['bun', 'run', path.join(root, 'scripts/promote-review-artifact.ts'), '--ledger', ledger, '--issue', '445', '--pr', '901', '--branch', 'blackhole/issue-445', '--head', 'deadbeefcafebabe'], { cwd: root });
      const missing = cli();
      expect(missing.exitCode).toBe(2);
      expect(missing.stderr.toString()).toContain('has no title in queue.json');
      fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '445': { title: 'Quote `one` command' } } }));
      const found = cli();
      expect(found.exitCode).toBe(0);
      expect(found.stdout.toString()).toContain('review-quote-one-command.md');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const runCli = async (extra: string[]) => {
    const proc = Bun.spawn(
      [
        'bun',
        'run',
        path.join(root, 'scripts/promote-review-artifact.ts'),
        '--ledger',
        path.join(root, 'fixtures/promote-review-artifact/multi-iteration-ledger.json'),
        '--issue',
        '445',
        '--title',
        'Durable plan and review artifact promotion',
        '--pr',
        '901',
        '--branch',
        'blackhole/issue-445',
        '--head',
        'deadbeefcafebabe',
        ...extra,
      ],
      { cwd: root, stdout: 'pipe', stderr: 'pipe' },
    );
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { code, stdout, stderr };
  };

  test('--today pins the created and last_updated dates of the rendered artifact', async () => {
    const { code, stdout } = await runCli(['--today', '2026-01-02']);
    expect(code).toBe(0);
    const { markdown } = JSON.parse(stdout) as { markdown: string };
    expect(markdown).toContain('created: 2026-01-02\nlast_updated: 2026-01-02\n');
  });

  test('a --today that is not a YYYY-MM-DD date exits 2 with usage on stderr', async () => {
    const { code, stderr } = await runCli(['--today', '2026-1-2']);
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });
});

test.each(['CRITICAL', 'HIGH', 'block'])('#2959 an open %s row makes the artifact CHANGES REQUESTED', (severity) => {
  const finding = { id: 'F-00001', vcode: 'V-SEC-01', severity, phase: 'review', issue_ref: 1, pr_ref: 2, file: 'a.ts', line: 1, summary: 's', status: 'open' };
  const out = renderReviewMarkdown({ issueNumber: 1, issueTitle: 't', prNumber: 2, branchName: 'b', headSha: 'abc', ledger: { findings: [finding] }, today: '2026-08-12' });
  expect(out.verdict).toBe('CHANGES REQUESTED');
});
