import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runForgeCall } from './e2e-forge.ts';
import { makeTempDir } from './lib/fs.ts';

describe('runForgeCall', () => {
  test('persists the new state and logs a write with its origin', () => {
    const dir = makeTempDir('e2e-forge');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [], prs: [] }));
      const argv = ['api', '-X', 'POST', 'repos/a/b/pulls', '--input', '-'];
      const result = runForgeCall({ statePath, logPath, argv, stdin: JSON.stringify({ title: 't', head: 'h', base: 'main', body: 'b' }), via: 'event' });
      expect(result.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs).toHaveLength(1);
      expect(fs.readFileSync(logPath, 'utf8')).toBe(`${JSON.stringify({ op: 'pr-create', number: 1, title: 't', head: 'h', base: 'main', body: 'b', via: 'event' })}\n`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a read leaves the state file and the log untouched', () => {
    const dir = makeTempDir('e2e-forge-read');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      const before = JSON.stringify({ repo: 'a/b', issues: [], prs: [] });
      fs.writeFileSync(statePath, before);
      expect(runForgeCall({ statePath, logPath, argv: ['api', '-X', 'GET', 'repos/a/b/issues?state=open'] }).status).toBe(0);
      expect(fs.readFileSync(statePath, 'utf8')).toBe(before);
      expect(fs.existsSync(logPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a gt call is answered by the Gitea face and a gh call is unchanged', () => {
    const dir = makeTempDir('e2e-forge-gt');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [{ number: 1, title: 't' }], prs: [] }));
      const gt = runForgeCall({ statePath, logPath, tool: 'gt', argv: ['api', '-i', '-X', 'GET', 'repos/a/b/issues?state=open&page=1&limit=50'] });
      expect(gt.status).toBe(0);
      expect(gt.stderr).toContain('X-Total-Count: 1');
      const gh = runForgeCall({ statePath, logPath, argv: ['api', '-X', 'GET', 'repos/a/b/issues?state=open'] });
      expect(gh.stderr).toBe('');
      expect(runForgeCall({ statePath, logPath, tool: 'gt', argv: ['pr', 'list'] }).status).toBe(97);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
