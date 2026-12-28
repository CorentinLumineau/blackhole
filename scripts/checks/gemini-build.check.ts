import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import {
  AGENTS_BUILD_ROOT,
  AGENTS_BUILD_AGENT_DIR,
  DISTRIBUTION_ROOT,
  DISTRIBUTION_AGENT_DIR,
} from '../lib/build/paths.ts';
import { AGENT_MD_FILES, RULES_LIST } from '../lib/build/facts.ts';
import {
  ANTIGRAVITY_RULE_MAX_BYTES,
  antigravityPluginRuntimeErrors,
} from '../lib/build/antigravity-plugin-runtime.ts';
import { distributionTreeErrors, validatePluginTreeShape } from '../tree-shape.ts';
import { leakedPlatformConditionalMarkers, runFullBuildOnce, walkMdFilesAbs } from '../lib/check-common.ts';

// ADR-007 T5/R2' — gemini-build.check.ts: Gemini/Antigravity workspace compile outputs and
// distribution bundle shape — matches verify.gemini-build.test.ts.

/** Checks Antigravity rule invariants for a compiled tree: `rules/AGENTS.md` exists and every `rules/*.md` file stays at or below `ANTIGRAVITY_RULE_MAX_BYTES`. */
export const evaluateAntigravityRules = (destRoot: string, treePrefix: string): string[] => {
  const errors: string[] = [];
  const rulesDir = path.join(destRoot, 'rules');
  if (!fs.existsSync(path.join(rulesDir, 'AGENTS.md'))) {
    errors.push(`missing ${treePrefix}rules/AGENTS.md`);
  }
  if (fs.existsSync(rulesDir)) {
    for (const entry of fs.readdirSync(rulesDir).sort()) {
      if (!entry.endsWith('.md')) continue;
      const rulePath = path.join(rulesDir, entry);
      const stat = fs.statSync(rulePath);
      if (stat.isFile() && stat.size > ANTIGRAVITY_RULE_MAX_BYTES) {
        errors.push(
          `${treePrefix}rules/${entry} is ${stat.size} bytes (exceeds Antigravity ${ANTIGRAVITY_RULE_MAX_BYTES}-byte per-rule limit)`,
        );
      }
    }
  }
  return errors;
};

// V-GEMINI-01: Gemini/Antigravity compile outputs are complete and platform-clean
export const checkGeminiBuild = (repoRoot: string = root): CheckResult => {
  if (repoRoot === root && process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) {
      return { id: 'V-GEMINI-01', ok: false, detail: `build failed: ${build.output}` };
    }
  }

  const buildRoot = path.join(repoRoot, AGENTS_BUILD_ROOT);
  const agentsDir = path.join(buildRoot, 'agents');
  const agentFiles = fs.existsSync(agentsDir)
    ? fs.readdirSync(agentsDir).filter((f) => AGENT_MD_FILES.has(f))
    : [];
  const errors: string[] = [];
  // Expected count derives from AGENT_MD_FILES (build.ts's AGENT_NAMES-derived SSOT), never a
  // hardcoded literal — the next agent addition must not re-trip this check (issue #199).
  if (agentFiles.length !== AGENT_MD_FILES.size) {
    errors.push(`${AGENTS_BUILD_AGENT_DIR}/agents: expected ${AGENT_MD_FILES.size} agent .md files, got ${agentFiles.length}`);
  }

  errors.push(
    ...validatePluginTreeShape(
      buildRoot,
      path.join(repoRoot, '.gemini-plugin', 'plugin.json'),
      { treePrefix: `${AGENTS_BUILD_AGENT_DIR}/`, manifest: '.gemini-plugin/plugin.json' },
      RULES_LIST,
    ),
    ...evaluateAntigravityRules(buildRoot, `${AGENTS_BUILD_AGENT_DIR}/`),
  );

  for (const abs of walkMdFilesAbs(buildRoot)) {
    const content = fs.readFileSync(abs, 'utf-8');
    const leaked = leakedPlatformConditionalMarkers(content, 'gemini');
    if (leaked.length) {
      const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
      errors.push(`${rel}: contains raw platform conditional (${leaked.join(', ')})`);
    }
  }

  const protocolPath = path.join(buildRoot, 'rules', 'blackhole-protocol.md');
  if (fs.existsSync(protocolPath)) {
    const protocol = fs.readFileSync(protocolPath, 'utf-8');
    const entryMatch = protocol.match(/## Entry\n([\s\S]*?)\n## Five phases/);
    if (!entryMatch || !/Multitask|coordinator/i.test(entryMatch[1])) {
      errors.push('blackhole-protocol.md Entry section missing Multitask/gemini content');
    }
  }

  if (errors.length) return { id: 'V-GEMINI-01', ok: false, detail: errors.join('; ') };
  return { id: 'V-GEMINI-01', ok: true };
};

// V-GEMINI-02: Gemini/Antigravity distribution bundle (plugins/blackhole/) shape check —
// independent from V-GEMINI-01's workspace-tree assertions (see tree-shape.ts's
// geminiWorkspaceTreeErrors, which build.ts uses at build time for the opposite invariant).
export const evaluateDistributionBundle = (destRoot: string): string[] => [
  ...distributionTreeErrors(destRoot, path.join(destRoot, 'plugin.json'), RULES_LIST),
  ...evaluateAntigravityRules(destRoot, `${DISTRIBUTION_AGENT_DIR}/`),
  ...antigravityPluginRuntimeErrors(destRoot),
];

const checkGeminiDistributionBundle = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) {
      return { id: 'V-GEMINI-02', ok: false, detail: `build failed: ${build.output}` };
    }
  }

  const errors = evaluateDistributionBundle(path.join(root, DISTRIBUTION_ROOT));
  if (errors.length) return { id: 'V-GEMINI-02', ok: false, detail: errors.join('; ') };
  return { id: 'V-GEMINI-02', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared
// contract (pure, no side effects, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] => [
  checkGeminiBuild(),
  checkGeminiDistributionBundle(),
];
