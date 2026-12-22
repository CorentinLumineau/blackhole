import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { AGENT_NAMES } from './facts.ts';
import { CAMPAIGN_AGENT_TYPES } from '../../../templates/hooks/pretooluse/utils/campaign-scope.js';
import { resolveCampaignAgent } from '../../campaign-resume-signal.ts';
import { resolveRole } from '../../validate-worker-json.ts';

const HOOKS_DIR = path.join(import.meta.dir, '..', '..', '..', 'templates', 'hooks');
const HOOK_SCHEMAS = path.join(import.meta.dir, '..', '..', '..', 'src', 'references', 'hook-schemas.md');
const read = (file: string): string => fs.readFileSync(file, 'utf-8');

const sorted = (names: Iterable<string>): string[] => [...names].sort();
const without = (...dropped: string[]): string[] => sorted(AGENT_NAMES.filter((name) => !dropped.includes(name)));

// The coordinator receives the resume doorbell, so it never sends one; only workers return worker JSON.
const HOOKS = [
  { file: 'subagent-stop-validate.json', script: 'validate-worker-json.ts', roles: without('coordinator', 'orchestrator') },
  { file: 'subagent-stop-resume.json', script: 'campaign-resume-signal.ts', roles: without('coordinator') },
];

type HookFragment = { hooks: { subagentStop: { command: string; matcher: string }[] } };

describe('hand-written copies of AGENT_NAMES', () => {
  test('campaign-scope.js names every agent', () => {
    expect(sorted(CAMPAIGN_AGENT_TYPES)).toEqual(without());
  });

  test.each(HOOKS)('$file matches every role its script handles', ({ file, roles }) => {
    const { subagentStop } = (JSON.parse(read(path.join(HOOKS_DIR, file))) as HookFragment).hooks;
    expect(subagentStop.map((entry) => sorted(entry.matcher.split('|')))).toEqual([roles]);
  });

  test.each(HOOKS)('the merged README example matches the same roles as $file', ({ script, roles }) => {
    const block = /```json\n([\s\S]*?)\n```/.exec(read(path.join(HOOKS_DIR, 'README.md')))![1]!;
    const entry = (JSON.parse(block) as HookFragment).hooks.subagentStop.find((e) => e.command.includes(script))!;
    expect(sorted(entry.matcher.split('|'))).toEqual(roles);
  });

  test.each(HOOKS)('hook-schemas.md lists the roles $file matches', ({ script, roles }) => {
    const line = read(HOOK_SCHEMAS)
      .split('\n')
      .find((l) => l.startsWith('**Behavior') && l.includes(script))!;
    const listed = line.slice(line.indexOf('`matcher` hits'), line.indexOf(', Cursor runs'));
    expect(sorted([...listed.matchAll(/`([a-z]+)`/g)].map((m) => m[1]!).filter((name) => name !== 'matcher'))).toEqual(roles);
  });

  test('both hook scripts resolve every role their matcher lets through', () => {
    for (const name of HOOKS[0]!.roles) expect(resolveRole({ subagent_type: name })).toBe(name as never);
    for (const name of HOOKS[1]!.roles) expect(resolveCampaignAgent({ subagent_type: name })).toBe(name as never);
  });
});
