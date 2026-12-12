import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DISPATCHED_STATUSES } from './lib/claim-release.ts';
import { QUEUE_PHASES, QUEUE_STATUSES } from './lib/campaign-status/queue.ts';

const ref = (name: string): string => {
  try {
    return readFileSync(new URL(`../src/references/${name}`, import.meta.url), 'utf8');
  } catch {
    return '';
  }
};

describe('lane claim wiring in src/references', () => {
  test('the dispatch section names the CLI, both flags and every verdict', () => {
    const doc = ref('orchestrator-dispatch.md');
    const section = doc.slice(doc.indexOf('## Lane claim and release'));
    expect(section.length).toBeGreaterThan(0);
    for (const word of ['scripts/claim.ts', '--claim', '--release', 'CLAIMED', 'ALREADY-OWN', 'RECLAIMED', 'SKIP', 'HELD', 'CLOSED', 'ADR-054']) {
      expect(section).toContain(word);
    }
  });

  test('the dispatch site, the merge protocol and the stop tiers point at it', () => {
    for (const file of ['orchestrator-delegation.md', 'phase-loop.md', 'phase-stop.md']) {
      expect(ref(file)).toContain('Lane claim');
    }
  });

  test('forge-sync.md states lane-label ownership and the lease', () => {
    const doc = ref('forge-sync.md');
    expect(doc).toContain('own lane label');
    expect(doc).toContain('DEFAULT_CLAIM_LEASE_HOURS');
  });

  test('config-template.md no longer defers the lane keys to M4', () => {
    expect(ref('config-template.md')).not.toContain('consumed from M4');
  });

  test('phase-catchup.md tells the owner to set catchup.lane per account', () => {
    expect(ref('phase-catchup.md')).toContain('Set `catchup.lane` per account');
  });
});

describe('contract claim label release wiring', () => {
  test('the dispatch section names the script, the key and the kept rule', () => {
    const doc = ref('orchestrator-dispatch.md');
    const section = doc.slice(doc.indexOf('## Contract claim labels'));
    expect(section.length).toBeGreaterThan(0);
    for (const word of ['scripts/claim-labels.ts', 'scripts/release-claims.ts', 'claim_labels', 'released', 'kept', 'open PR']) expect(section).toContain(word);
  });

  test('the stop tiers, the campaign-complete step and the config template point at it', () => {
    for (const file of ['phase-stop.md', 'phase-loop.md']) expect(ref(file)).toContain('release-claims.ts');
    expect(ref('config-template.md')).toContain('`claim_labels`');
  });
});

describe('work-state-machine.md covers every state and label defined in code', () => {
  const doc = ref('work-state-machine.md');
  const code = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

  // The verdict vocabulary has no exported constant: types.ts declares the claim and release unions, claim.ts adds SKIP.
  const verdicts = (): string[] => {
    const types = code('scripts/lib/forge-adapter/types.ts');
    const unions = [...types.matchAll(/interface (?:Claim|Release)Result \{\s*verdict: ((?:'[A-Z-]+'(?: \| )?)+);/g)].flatMap((m) => [...m[1].matchAll(/'([A-Z-]+)'/g)].map((x) => x[1]));
    return [...new Set([...unions, ...(code('scripts/claim.ts').includes("verdict: 'SKIP'") ? ['SKIP'] : [])])];
  };

  test('every queue status and phase from queue.ts is named', () => {
    expect(QUEUE_STATUSES.length).toBeGreaterThan(0);
    expect(QUEUE_PHASES.length).toBeGreaterThan(0);
    for (const status of QUEUE_STATUSES) expect(doc).toContain(`\`${status}\``);
    for (const phase of QUEUE_PHASES) expect(doc).toContain(`\`${phase}\``);
  });

  test('every dispatched status from claim-release.ts is named', () => {
    for (const status of DISPATCHED_STATUSES) expect(doc).toContain(`\`${status}\``);
  });

  test('every claim and release verdict from code is named', () => {
    const found = verdicts();
    expect(found).toEqual(expect.arrayContaining(['CLAIMED', 'ALREADY-OWN', 'RECLAIMED', 'SKIP', 'HELD', 'CLOSED', 'RELEASED', 'NOT-HELD']));
    for (const verdict of found) expect(doc).toContain(`\`${verdict}\``);
  });

  test('the label config keys, the scripts that apply and release them, and the verdict labels are named', () => {
    for (const word of ['claim_labels', 'issue_labels.campaign', 'scripts/claim-labels.ts', 'scripts/release-claims.ts', 'scripts/claim.ts', 'in-progress:<lane>', 'ai-review:LGTM', 'ai-review:NEEDS_CHANGES', 'queue-dag.md', 'orchestrator-dispatch.md']) {
      expect(doc).toContain(word);
    }
  });

  test('the state sources of truth are cited by symbol', () => {
    for (const symbol of ['QUEUE_STATUSES', 'QUEUE_PHASES', 'DISPATCHED_STATUSES', 'claimLabelsOrCampaign', 'readClaimLabels']) expect(doc).toContain(symbol);
  });

  test('blackhole-state.md points at it', () => {
    expect(ref('blackhole-state.md')).toContain('work-state-machine.md');
  });
});
