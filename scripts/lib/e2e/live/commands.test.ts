import { describe, expect, test } from 'bun:test';
import * as commands from './commands.ts';
import * as evalAttestation from './eval-attestation.ts';
import * as flags from './flags.ts';
import * as sandbox from './sandbox.ts';
import * as spike from './spike.ts';

describe('commands.ts re-export parity', () => {
  test('re-exports every spike, eval-attestation, sandbox, and flags symbol without breaking callers', () => {
    expect(commands.SANDBOX_DIR).toBe(sandbox.SANDBOX_DIR);
    expect(commands.SHIM_DIR).toBe(sandbox.SHIM_DIR);
    expect(commands.LIVE_ISOLATION_FLAGS).toBe(flags.LIVE_ISOLATION_FLAGS);
    expect(commands.SPIKE_PROMPT).toBe(spike.SPIKE_PROMPT);
    expect(commands.declaredHookEvents).toBe(spike.declaredHookEvents);
    expect(commands.evaluateSpike).toBe(spike.evaluateSpike);
    expect(commands.spikePrintCommand).toBe(spike.spikePrintCommand);
    expect(commands.runSpike).toBe(spike.runSpike);
    expect(commands.runPluginEvals).toBe(evalAttestation.runPluginEvals);
    expect(commands.buildAttestation).toBe(evalAttestation.buildAttestation);
    expect(typeof commands.DEFAULT_PLUGIN_DIR).toBe('string');
    expect(typeof commands.DEFAULT_EVALS_DIR).toBe('string');
    expect(typeof commands.DEFAULT_ATTESTATION_PATH).toBe('string');
    expect(commands.RUNS_FILE).toBe('runs.json');
    expect(typeof commands.unscriptedForgeCalls).toBe('function');
    expect(typeof commands.miniHeld).toBe('function');
    expect(typeof commands.runMiniCampaign).toBe('function');
    expect(typeof commands.runLive).toBe('function');
  });
});

describe('runLive guardrails', () => {
  test('throws immediately when k is not ATTESTATION_K', () => {
    expect(() =>
      commands.runLive({
        pluginDir: commands.DEFAULT_PLUGIN_DIR,
        model: 'sonnet',
        maxCostUsd: 1,
        ablation: 'none',
        k: 2,
        evalsDir: commands.DEFAULT_EVALS_DIR,
        outPath: commands.DEFAULT_ATTESTATION_PATH,
        commit: 'a'.repeat(40),
      }),
    ).toThrow('k must be 3');
  });
});
