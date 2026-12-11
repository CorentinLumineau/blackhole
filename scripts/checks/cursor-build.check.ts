import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { AGENT_MD_FILES, RULES_LIST } from '../lib/build/facts.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { leakedPlatformConditionalMarkers, runFullBuildOnce } from '../lib/check-common.ts';
import { cursorTreeErrors } from '../tree-shape.ts';

// cursor-build.check.ts: Cursor compiled tree shape and platform-conditional cleanliness —
// matches verify.cursor-build.test.ts.

const CURSOR_SCAN_ROOTS = ['.cursor', 'rules', path.join('skills', 'blackhole')] as const;

export const evaluateCursorBuild = (rootDir: string): string[] => {
  const agentsDir = path.join(rootDir, '.cursor', 'agents');
  const agentFiles = fs.existsSync(agentsDir)
    ? fs.readdirSync(agentsDir).filter((f) => AGENT_MD_FILES.has(f))
    : [];

  const errors = cursorTreeErrors(rootDir, agentFiles, AGENT_MD_FILES.size, RULES_LIST);

  for (const relDir of CURSOR_SCAN_ROOTS) {
    const absDir = path.join(rootDir, relDir);
    if (!fs.existsSync(absDir)) continue;
    for (const abs of walkFilesAbs(absDir)) {
      if (!abs.endsWith('.md') && !abs.endsWith('.mdc')) continue;
      const content = fs.readFileSync(abs, 'utf-8');
      const leaked = leakedPlatformConditionalMarkers(content, 'cursor');
      if (leaked.length) {
        const rel = path.relative(rootDir, abs).split(path.sep).join('/');
        errors.push(`${rel}: contains raw platform conditional (${leaked.join(', ')})`);
      }
    }
  }

  return errors;
};

// V-CURSOR-01: Cursor compiled outputs (.cursor/, rules/, skills/blackhole/) are complete and platform-clean
const checkCursorBuild = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) {
      return { id: 'V-CURSOR-01', ok: false, detail: `build failed: ${build.output}` };
    }
  }

  const errors = evaluateCursorBuild(root);
  if (errors.length) return { id: 'V-CURSOR-01', ok: false, detail: errors.join('; ') };
  return { id: 'V-CURSOR-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkCursorBuild()];
