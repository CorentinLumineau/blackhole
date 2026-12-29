#!/usr/bin/env bun
'use strict';

/**
 * orchestrator-linked-worktree-grants.js — narrow allowances for orchestrator-class callers
 * operating from a linked-worktree cwd (issue #1640, owner decision 2026-12).
 *
 * Policy-only while ADR-065 keeps blocking PreToolUse guards out of built trees. A restored
 * `validate-file-changes.js` / `git-main-clone-guard.js` should call these helpers instead of
 * duplicating carve-out logic.
 */

const path = require('path');
const { isOrchestratorCaller } = require('./campaign-scope');

/** Path segments under a `.blackhole` state root that stay hook-protected for every caller. */
const isProtectedStateSegments = (segments) => {
  const [first, second] = segments.map((segment) => segment.toLowerCase());
  return (
    first === 'hook-events' ||
    (first === 'archive' && typeof second === 'string' && second.startsWith('hook-events-'))
  );
};

const relativeSegments = (stateRoot, targetPath) =>
  path.relative(stateRoot, targetPath).split(path.sep).filter(Boolean);

/**
 * True when an orchestrator-class caller may Write/Edit `.blackhole/config.json` under `stateRoot`.
 * Workers and every other agent type remain denied (config.json stays protected for them).
 */
const orchestratorMayWriteConfigJson = (agentType, candidatePath, stateRoot) => {
  if (!stateRoot || !candidatePath || !isOrchestratorCaller(agentType)) return false;
  if (candidatePath.split(path.sep).includes('..')) return false;
  const resolved = path.resolve(candidatePath);
  const root = path.resolve(stateRoot);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return false;
  const segments = relativeSegments(root, resolved);
  if (segments.length !== 1) return false;
  if (segments[0].toLowerCase() !== 'config.json') return false;
  return !isProtectedStateSegments(segments);
};

const PATHSPEC_MAGIC_OR_GLOB = /[*?[\]:\0]/;

/** Normalize a git pathspec token from `git restore -- <spec>` for allow-list checks. */
const normalizePathSpec = (spec) => {
  if (typeof spec !== 'string' || !spec) return null;
  if (PATHSPEC_MAGIC_OR_GLOB.test(spec)) return null;
  const slash = spec.replace(/\\/g, '/');
  if (slash.split('/').includes('..')) return null;
  const norm = path.posix.normalize(slash);
  if (norm.split('/').includes('..')) return null;
  return norm;
};

/**
 * True when every pathspec names only campaign state under `.blackhole/` (not hook-events).
 * Used to exempt orchestrator `git restore` on the main clone (`main-clone-restore`).
 */
const orchestratorMayGitRestoreBlackhole = (agentType, pathSpecs) => {
  if (!isOrchestratorCaller(agentType)) return false;
  if (!Array.isArray(pathSpecs) || pathSpecs.length === 0) return false;
  return pathSpecs.every((spec) => {
    const norm = normalizePathSpec(spec);
    if (!norm || !norm.startsWith('.blackhole/')) return false;
    const segments = norm
      .slice('.blackhole/'.length)
      .split('/')
      .filter((segment) => segment && segment !== '.');
    if (segments.length === 0) return false;
    if (segments.length === 1 && segments[0].toLowerCase() === 'archive') return false;
    return !isProtectedStateSegments(segments);
  });
};

module.exports = {
  orchestratorMayWriteConfigJson,
  orchestratorMayGitRestoreBlackhole,
  isProtectedStateSegments,
};