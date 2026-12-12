import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { PARETO_BUCKETS, PARETO_FILING_FLOOR } from './lib/pareto.ts';

const SKILL_PATH = path.join(import.meta.dir, '..', 'src', 'skills', 'pareto', 'SKILL.md');
const skill = fs.readFileSync(SKILL_PATH, 'utf-8');

describe('standalone pareto skill', () => {
  test('frontmatter name is pareto and a description is present', () => {
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill)?.[1] ?? '';
    expect(/^name:\s*pareto\s*$/m.test(front)).toBe(true);
    expect(/^description:\s*\S/m.test(front)).toBe(true);
  });

  test('states the formula literally', () => {
    expect(skill).toContain('Priority = Gain * (11 - Effort)');
  });

  test('states the filing floor and every bucket minimum from the lib constants', () => {
    expect(skill).toContain(`PARETO_FILING_FLOOR\` = ${PARETO_FILING_FLOOR}`);
    for (const { bucket, min } of PARETO_BUCKETS) {
      expect(skill).toMatch(new RegExp(`\\|\\s*${bucket}\\s*\\|\\s*${min}\\s*\\|`));
    }
  });

  test('documents the knee as a per-runner config value, with loops.json at 50', () => {
    expect(skill).toContain('config value');
    expect(skill).toMatch(/`loops\.json` entry that sets 50\b/);
    expect(skill).toMatch(new RegExp(`scoring ${PARETO_FILING_FLOOR} to 49 clears the plugin`));
  });

  test('carries no owner-specific wording', () => {
    expect(skill).not.toMatch(/\/Users\/|~\/|Grok/);
  });
});
