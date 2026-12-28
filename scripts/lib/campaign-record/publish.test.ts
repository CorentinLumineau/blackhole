import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { type HoldDeps } from '../campaign-status/keep-awake.ts';
import { parseFlags } from './flags.ts';
import { handleKeepAwake, mergesOtherSlots, published, systemPublisher } from './publish.ts';

describe('campaign-record/publish', () => {
  test('published appends publishLine for text output and keeps unchanged/none quiet', () => {
    expect(published('Done', false, { status: 'none', target: null })).toBe('Done');
    expect(published('Done', false, { status: 'unchanged', target: 'main' })).toBe('Done');
    const out = published('Done', false, { status: 'pushed', target: 'blackhole-state' });
    expect(out).toContain('Done\n');
    expect(out).toContain('blackhole-state');
  });

  test('published keeps JSON output parseable', () => {
    const payload = JSON.stringify({ ok: true });
    const out = published(payload, true, { status: 'none', target: null });
    expect(JSON.parse(out)).toEqual({ ok: true });
  });

  test('mergesOtherSlots returns false when no branch state store is configured', () => {
    const dir = makeTempDir('cr-publish-slots');
    try {
      expect(mergesOtherSlots(dir)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('systemPublisher returns a PublishResult without throwing on malformed config', () => {
    const dir = makeTempDir('cr-publish-sys');
    const campaignDir = path.join(dir, '.blackhole');
    try {
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), '{ broken');
      const result = systemPublisher(campaignDir, 'chore(state): test');
      expect(result.status).toBe('failed');
      expect(result.target).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('handleKeepAwake validates --workers and reconciles hold', () => {
    const dir = makeTempDir('cr-keep-awake');
    const campaignDir = path.join(dir, '.blackhole');
    const fakeHold: HoldDeps = {
      platform: 'linux',
      which: () => null,
      spawn: () => null,
      alive: () => false,
      kill: () => {},
    };
    try {
      fs.mkdirSync(campaignDir, { recursive: true });
      const now = new Date('2026-06-01T12:00:00Z');
      expect(() => handleKeepAwake(parseFlags(['--campaign-dir', campaignDir]), now, fakeHold)).toThrow(/keep-awake needs --workers/);
      expect(() => handleKeepAwake(parseFlags(['--workers', 'abc', '--campaign-dir', campaignDir]), now, fakeHold)).toThrow(/keep-awake needs --workers/);
      const out = handleKeepAwake(parseFlags(['--workers', '0', '--campaign-dir', campaignDir]), now, fakeHold);
      expect(typeof out).toBe('string');
      expect(out.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
