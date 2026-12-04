import { describe, expect, test } from 'bun:test';
import { agentsModes, findAgentsModesDrift, findHintDrift, hintModes, modesTableModes, runChecks } from './checks/skill-modes-hint.check.ts';

// V-HINT-01: the SKILL.md argument-hint lists exactly the modes of its Modes table, by first word.
// V-HINT-02: the AGENTS.md modes line does the same (issue 1983).

const skill = (hint: string, rows: string[]) =>
  ['---', 'name: blackhole', `argument-hint: "${hint}"`, '---', '', '## Modes', '', '| Mode | Trigger | Agent |', '|---|---|---|', ...rows, '', '## Next', '| `ghost` | x | y |'].join('\n');

describe('hintModes', () => {
  test('first word of each bracketed alternative, flags and placeholders dropped', () => {
    expect(hintModes(skill('[run | catchup [--unattended] | handle #N | hunt [kind] | stop [--abandon]]', []))).toEqual([
      'run', 'catchup', 'handle', 'hunt', 'stop',
    ]);
  });

  test('a SKILL.md with no argument-hint has none', () => {
    expect(hintModes('---\nname: x\n---\n')).toEqual([]);
  });
});

describe('modesTableModes', () => {
  test('the first word of every backticked mode in the first column, deduplicated, within the Modes section only', () => {
    const rows = ['| `run` | a | b |', '| `stop` (drain, default) | a | b |', '| `stop --abandon` | a | b |', '| `handle #N` | a | b |', '| `x` / `y` | a | b |'];
    expect(modesTableModes(skill('[]', rows))).toEqual(['run', 'stop', 'handle', 'x', 'y']);
  });
});

describe('findHintDrift', () => {
  test('both directions: a table mode missing from the hint, and a hint mode the table does not have', () => {
    const doc = skill('[run | sleep]', ['| `run` | a | b |', '| `decide` | a | b |']);
    expect(findHintDrift(doc)).toEqual([
      'mode "decide" is in the Modes table but not in argument-hint',
      'argument-hint lists "sleep", which the Modes table does not have',
    ]);
  });

  test('an aligned hint has no drift', () => {
    expect(findHintDrift(skill('[run | decide]', ['| `run` | a | b |', '| `decide` | a | b |']))).toEqual([]);
  });

  test('a missing hint or an empty table is drift, never a silent pass', () => {
    expect(findHintDrift('---\nname: x\n---\n\n## Modes\n\n| `run` | a | b |\n')).toContain('src/SKILL.md has no argument-hint');
    expect(findHintDrift(skill('[run]', []))).toContain('src/SKILL.md has no Modes table rows');
  });
});

const agents = (modes: string) => ['# Agents', '', '`ghost` and `other` words', modes, '', 'Skill entry: `SKILL.md`'].join('\n');
const line = (...items: string[]) => `**\`blackhole\`** — modes: ${items.map((i) => `\`${i}\``).join(', ')}`;
const rows = ['| `run` | a | b |', '| `hunt [kind]` | a | b |', '| `decide` | a | b |'];

describe('agentsModes', () => {
  test('first word of each backticked mode on the blackhole line only', () => {
    expect(agentsModes(agents(line('run', 'hunt [kind]', 'decide')))).toEqual(['run', 'hunt', 'decide']);
  });

  test('no blackhole modes line yields none', () => {
    expect(agentsModes('`run` and `stop`\n')).toEqual([]);
  });
});

describe('findAgentsModesDrift (issue 1983)', () => {
  const doc = skill('[run]', rows);

  test('an aligned line has no drift', () => {
    expect(findAgentsModesDrift(agents(line('run', 'hunt [kind]', 'decide')), doc)).toEqual([]);
  });

  test('a table mode missing from the line', () => {
    expect(findAgentsModesDrift(agents(line('run', 'hunt [kind]')), doc)).toEqual([
      'mode "decide" is in the Modes table but not in the AGENTS.md modes line',
    ]);
  });

  test('a line mode the table does not have', () => {
    expect(findAgentsModesDrift(agents(line('run', 'hunt', 'decide', 'sleep')), doc)).toEqual([
      'the AGENTS.md modes line lists "sleep", which the Modes table does not have',
    ]);
  });

  test('a missing line or an empty table is drift, never a silent pass', () => {
    expect(findAgentsModesDrift('# Agents\n', doc)).toEqual(['AGENTS.md has no "blackhole" modes line']);
    expect(findAgentsModesDrift(agents(line('run')), skill('[run]', []))).toEqual(['src/SKILL.md has no Modes table rows']);
  });
});

describe('runChecks on the real repo', () => {
  test('passes', () => {
    expect(runChecks()).toEqual([{ id: 'V-HINT-01', ok: true }, { id: 'V-HINT-02', ok: true }]);
  });
});
