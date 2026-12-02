import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const VALIDATE_SCRIPT = path.join(ROOT, 'scripts/validate-worker-json.ts');
const ROUTE_ARTIFACTS_SCRIPT = path.join(ROOT, 'scripts/route-artifacts.ts');

const COMPLETE_RETURN = {
  status: 'complete',
  pr_number: 5,
  branch: 'antigravity/issue-7',
  tests_passed: true,
  touch_paths_honored: true,
  evidence: { command: 'bun test', result: '1 pass, 0 fail' },
};

const BLOCKED_DISPATCH_REFUSED = {
  status: 'blocked',
  escalation_trigger: 'dispatch_refused',
  new_findings: [],
  filed_issues: [],
};

describe('validate-worker-json dispatch re-verification (S2)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function makeCampaign(opts: { approved?: boolean; staged?: boolean } = {}): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-reverify-'));
    dirs.push(dir);

    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        repo: 'acme/widgets',
        docs_governance: { enabled: true, write_governance: true },
      }),
    );

    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({
        issues: {
          '7': {
            status: 'in-flight',
            phase: 'implement',
            route: {
              needs_design: true,
              body_hash: 'hash-v1',
            },
          },
        },
      }),
    );

    if (opts.staged) {
      const stagedDir = path.join(dir, 'staged', '7');
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(
        path.join(stagedDir, 'manifest.json'),
        JSON.stringify({
          issue: 7,
          updated_at: '2026-12-01T00:00:00.000Z',
          entries: [
            {
              route: 'plan',
              sub_mode: null,
              produced_by: 'planner',
              declared_at: '2026-12-01T00:00:00.000Z',
              staged_path: '.blackhole/staged/7/plan.md',
              target_path: 'documentation/plans/plan-7.md',
              target_kind: 'new_file',
            },
            {
              route: 'design',
              sub_mode: null,
              produced_by: 'planner',
              declared_at: '2026-12-01T00:00:00.000Z',
              staged_path: '.blackhole/staged/7/adr.md',
              target_path: 'documentation/decisions/ADR-099-test.md',
              target_kind: 'new_file',
            },
          ],
        }),
      );
    }

    if (opts.approved) {
      fs.writeFileSync(
        path.join(dir, 'owner-decisions.json'),
        JSON.stringify({
          decisions: [
            {
              date: '2026-12-01',
              text: 'Approve concept #7 → Approve',
              refs: [7],
              concept_approval: { issue: 7, body_hash: 'hash-v1' },
            },
          ],
        }),
      );
    }

    return dir;
  }

  function runValidate(args: string[]) {
    return Bun.spawnSync(['bun', 'run', VALIDATE_SCRIPT, ...args], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
  }

  function runRouteArtifacts(campaignDir: string, issue: number) {
    return Bun.spawnSync(
      ['bun', 'run', ROUTE_ARTIFACTS_SCRIPT, '--issue', String(issue), '--campaign-dir', campaignDir, '--phase', 'dispatch'],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
  }

  test('needs_design without owner approval: gate exit 1 yields blocked return, complete return exits 1 naming V-AUTO-03', () => {
    const dir = makeCampaign({ staged: true, approved: false });

    const gate = runRouteArtifacts(dir, 7);
    expect(gate.exitCode).toBe(1);
    expect(gate.stderr.toString()).toContain('V-AUTO-03');

    const blocked = runValidate([
      '--role', 'implementer',
      '--campaign-dir', dir,
      '--issue', '7',
      '--json', JSON.stringify(BLOCKED_DISPATCH_REFUSED),
    ]);
    expect(blocked.exitCode).toBe(0);

    const complete = runValidate([
      '--role', 'implementer',
      '--campaign-dir', dir,
      '--issue', '7',
      '--json', JSON.stringify(COMPLETE_RETURN),
    ]);
    expect(complete.exitCode).toBe(1);
    expect(complete.stderr.toString()).toContain('V-AUTO-03');
  });

  test('matching concept approval and staged artifacts exit 0 for complete and blocked returns', () => {
    const dir = makeCampaign({ staged: true, approved: true });

    const complete = runValidate([
      '--role', 'implementer',
      '--campaign-dir', dir,
      '--issue', '7',
      '--json', JSON.stringify(COMPLETE_RETURN),
    ]);
    expect(complete.exitCode).toBe(0);

    const blocked = runValidate([
      '--role', 'implementer',
      '--campaign-dir', dir,
      '--issue', '7',
      '--json', JSON.stringify(BLOCKED_DISPATCH_REFUSED),
    ]);
    expect(blocked.exitCode).toBe(0);
  });

  test('with --campaign-dir and --issue absent, behaviour equals today', () => {
    const complete = runValidate([
      '--role', 'implementer',
      '--json', JSON.stringify(COMPLETE_RETURN),
    ]);
    expect(complete.exitCode).toBe(0);
  });

  test('passing only one of --campaign-dir or --issue exits 2', () => {
    const dir = makeCampaign({ staged: true, approved: true });
    expect(runValidate(['--role', 'implementer', '--campaign-dir', dir, '--json', JSON.stringify(COMPLETE_RETURN)]).exitCode).toBe(2);
    expect(runValidate(['--role', 'implementer', '--issue', '7', '--json', JSON.stringify(COMPLETE_RETURN)]).exitCode).toBe(2);
  });
});
