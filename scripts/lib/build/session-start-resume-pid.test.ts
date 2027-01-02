import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { root } from './paths.ts';
import { SESSION_START_EXPORT_COMMAND } from './claude-plugin-runtime.ts';
import { IS_WINDOWS, withTempDir } from '../test-fixtures.ts';

const hasDash = !IS_WINDOWS && spawnSync('dash', ['-c', ':']).status === 0;

for (const [shell, available] of [['sh', true], ['dash', hasDash]] as const) {
  describe.skipIf(IS_WINDOWS || !available)(`SESSION_START_EXPORT_COMMAND resume pid refresh under ${shell}`, () => {
    test('refreshes an existing peer-campaign record pid at SessionStart without creating records for unknown sessions (#3377)', () => {
      withTempDir('hook-resume-pid', (dir) => {
        const repo = path.join(dir, 'repo');
        fs.mkdirSync(repo);
        const runGit = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
        expect(runGit(['init', '-q', '-b', 'main']).status).toBe(0);
        expect(runGit(['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']).status).toBe(0);
        const campaigns = path.join(repo, '.git', 'blackhole', 'campaigns');
        fs.mkdirSync(campaigns, { recursive: true });
        const sid = 'resume-hook-1111-4000-8000-000000000001';
        const dead = spawnSync(process.execPath, ['-e', '']).pid!;
        const initial = {
          version: 1,
          session: sid,
          worktree: fs.realpathSync(repo),
          host: os.hostname(),
          host_session: null,
          host_pid: dead,
          role: 'solo',
          manager_session: null,
          turn: 5,
          started_at: '2026-12-25T12:00:00.000Z',
          heartbeat_at: '2026-12-25T12:54:00.000Z',
          claims: [3377],
        };
        const recordPath = path.join(campaigns, `${sid}.json`);
        fs.writeFileSync(recordPath, JSON.stringify(initial));

        // Runs even when BLACKHOLE_PLUGIN_ROOT is already pinned, reading session_id from stdin JSON.
        const res = spawnSync(shell, ['-c', SESSION_START_EXPORT_COMMAND], {
          cwd: repo,
          input: JSON.stringify({ session_id: sid, cwd: repo, source: 'resume' }),
          env: { PATH: process.env.PATH ?? '', BLACKHOLE_PLUGIN_ROOT: root, CLAUDE_PID: String(process.pid) },
          encoding: 'utf-8',
        });
        expect(res.status).toBe(0);
        expect(res.stderr).toBe('');
        const afterRes = JSON.parse(fs.readFileSync(recordPath, 'utf-8')) as Record<string, unknown>;
        const { host_pid_started_at: resStart, host_pid_cmd: resCmd, ...afterResBase } = afterRes;
        expect(afterResBase).toEqual({ ...initial, host_pid: process.pid });
        expect(typeof resStart).toBe('string');
        expect(Number.isNaN(Date.parse(resStart as string))).toBe(false);
        expect(typeof resCmd).toBe('string');
        expect((resCmd as string).length).toBeGreaterThan(0);

        // Falls back to $PPID when CLAUDE_PID is unset.
        fs.writeFileSync(recordPath, JSON.stringify(initial));
        const resPpid = spawnSync(shell, ['-c', SESSION_START_EXPORT_COMMAND], {
          cwd: repo,
          input: JSON.stringify({ session_id: sid, cwd: repo, source: 'resume' }),
          env: { PATH: process.env.PATH ?? '', BLACKHOLE_PLUGIN_ROOT: root },
          encoding: 'utf-8',
        });
        expect(resPpid.status).toBe(0);
        const afterPpid = JSON.parse(fs.readFileSync(recordPath, 'utf-8')) as Record<string, unknown>;
        const { host_pid_started_at: ppidStart, host_pid_cmd: ppidCmd, ...afterPpidBase } = afterPpid;
        expect(afterPpidBase).toEqual({ ...initial, host_pid: process.pid });
        expect(typeof ppidStart).toBe('string');
        expect(typeof ppidCmd).toBe('string');

        // An unknown session id does not create a record.
        const resUnknown = spawnSync(shell, ['-c', SESSION_START_EXPORT_COMMAND], {
          cwd: repo,
          input: JSON.stringify({ session_id: 'no-record-session', cwd: repo, source: 'startup' }),
          env: { PATH: process.env.PATH ?? '', BLACKHOLE_PLUGIN_ROOT: root, CLAUDE_PID: String(process.pid) },
          encoding: 'utf-8',
        });
        expect(resUnknown.status).toBe(0);
        expect(fs.readdirSync(campaigns)).toEqual([`${sid}.json`]);
      });
    });
  });
}
