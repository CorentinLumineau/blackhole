#!/usr/bin/env bun
'use strict';

/**
 * campaign-scope.js — caller classification shared by hook policy helpers (issue #1640).
 *
 * Blocking PreToolUse validators do not ship (ADR-065); this module preserves the single
 * `isOrchestratorCaller` predicate ADR-064 named so a future guard reintroduction does not
 * invent a second orchestrator discriminator.
 */

/** Must match AGENT_NAMES in scripts/lib/build/facts.ts (pinned by a test there). */
const CAMPAIGN_AGENT_TYPES = new Set([
  'coordinator',
  'orchestrator',
  'planner',
  'implementer',
  'reviewer',
  'router',
  'investigator',
  'hunter',
  'auditor',
]);

/** `blackhole:implementer` → `implementer`; anything that is not a non-empty string → null. */
const bareAgentType = (agentType) => {
  if (typeof agentType !== 'string' || !agentType) return null;
  const idx = agentType.lastIndexOf(':');
  return idx === -1 ? agentType : agentType.slice(idx + 1);
};

/** The only callers that run the campaign rather than work in it. */
const ORCHESTRATOR_AGENT_TYPES = new Set(['orchestrator', 'coordinator']);

const isOrchestratorCaller = (agentType) => ORCHESTRATOR_AGENT_TYPES.has(bareAgentType(agentType));

module.exports = { CAMPAIGN_AGENT_TYPES, isOrchestratorCaller };