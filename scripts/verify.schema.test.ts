import { describe, expect, test } from 'bun:test';
import {
  checkFixtures,
  validateRefreshedAtFixture,
  validateGeminiPluginFixture,
  validateQueueIssuesShape,
  validateConfigFixtureShape,
} from './checks/schema.check.ts';

// V-SCHEMA-01 (#279): checkFixtures' per-fixture-type shape validators, extracted from the
// previously-untested inline branching so each rejects a deliberately malformed fixture and
// accepts a valid one — not mere existence checks.
describe('validateRefreshedAtFixture', () => {
  test('accepts a fixture with refreshed_at present', () => {
    expect(
      validateRefreshedAtFixture('fixtures/queue.example.json', { refreshed_at: '2026-01-01T00:00:00Z' }),
    ).toEqual([]);
  });

  test('rejects a fixture missing refreshed_at', () => {
    expect(validateRefreshedAtFixture('fixtures/queue.example.json', {})).toEqual([
      'fixtures/queue.example.json: missing refreshed_at',
    ]);
  });
});

describe('validateGeminiPluginFixture', () => {
  test('accepts a fixture with $schema/name/version/description all present', () => {
    const data = { $schema: 'https://example.com/schema.json', name: 'blackhole', version: '1.0.0', description: 'desc' };
    expect(validateGeminiPluginFixture('fixtures/gemini-plugin.example.json', data)).toEqual([]);
  });

  test('rejects a fixture missing required keys, naming each one', () => {
    const data = { name: 'blackhole' };
    expect(validateGeminiPluginFixture('fixtures/gemini-plugin.example.json', data)).toEqual([
      'fixtures/gemini-plugin.example.json: missing $schema',
      'fixtures/gemini-plugin.example.json: missing version',
      'fixtures/gemini-plugin.example.json: missing description',
    ]);
  });
});

describe('validateQueueIssuesShape', () => {
  test('accepts a queue where every issue has a numeric review_iteration', () => {
    const queue = { issues: { '1': { review_iteration: 0 }, '2': { review_iteration: 2 } } };
    expect(validateQueueIssuesShape(queue)).toEqual([]);
  });

  test('rejects a queue with no issues object', () => {
    expect(validateQueueIssuesShape({})).toEqual(['queue.example.json: missing issues object']);
  });

  test('rejects a queue whose issue is missing review_iteration', () => {
    const queue = { issues: { '1': { phase: 'plan' } } };
    expect(validateQueueIssuesShape(queue)).toEqual(['queue.example.json: issue missing review_iteration']);
  });
});

describe('validateConfigFixtureShape', () => {
  test('accepts a config with required string keys and valid optional fields', () => {
    const config = {
      repo: 'CorentinLumineau/blackhole',
      target_branch: 'main',
      forge: 'github',
      scope_milestone: 'v0.4.0',
      scope_labels: ['blackhole/backlog'],
    };
    expect(validateConfigFixtureShape(config)).toEqual([]);
  });

  test('rejects a config missing required keys and with invalid optional field types', () => {
    const config = { repo: 'owner/repo-name', scope_milestone: 42, scope_labels: ['ok', 7] };
    expect(validateConfigFixtureShape(config)).toEqual([
      'config.example.json: missing or invalid target_branch',
      'config.example.json: missing or invalid forge',
      'config.example.json: scope_milestone must be a string',
      'config.example.json: scope_labels must be a string array',
    ]);
  });
});

describe('checkFixtures', () => {
  const validFixtureContents = (overrides: Partial<Record<string, string>> = {}): ((rel: string) => string) => {
    const files: Record<string, string> = {
      'fixtures/queue.example.json': JSON.stringify({
        refreshed_at: '2026-01-01T00:00:00Z',
        issues: { '1': { review_iteration: 0 } },
      }),
      'fixtures/findings-ledger.example.json': JSON.stringify({
        refreshed_at: '2026-01-01T00:00:00Z',
      }),
      'fixtures/gemini-plugin.example.json': JSON.stringify({
        $schema: 'https://example.com/schema.json',
        name: 'blackhole',
        version: '1.0.0',
        description: 'desc',
      }),
      'fixtures/config.example.json': JSON.stringify({
        repo: 'owner/repo-name',
        target_branch: 'main',
        forge: 'github',
      }),
      ...overrides,
    };
    return (rel: string) => {
      if (!(rel in files)) throw new Error(`unexpected fixture read: ${rel}`);
      return files[rel];
    };
  };

  test('passes when all fixtures are valid JSON with expected shapes', () => {
    expect(checkFixtures(validFixtureContents())).toEqual({ id: 'V-SCHEMA-01', ok: true });
  });

  test('returns a failed V-SCHEMA-01 result instead of throwing SyntaxError when queue.example.json has invalid JSON', () => {
    const reader = validFixtureContents({
      'fixtures/queue.example.json': '{"refreshed_at": "2026-01-01T00:00:00Z",}',
    });
    expect(checkFixtures(reader)).toEqual({
      id: 'V-SCHEMA-01',
      ok: false,
      detail: 'fixtures/queue.example.json: invalid JSON',
    });
  });

  test('still validates queue issues shape when queue.example.json is valid JSON', () => {
    const reader = validFixtureContents({
      'fixtures/queue.example.json': JSON.stringify({
        refreshed_at: '2026-01-01T00:00:00Z',
      }),
    });
    expect(checkFixtures(reader)).toEqual({
      id: 'V-SCHEMA-01',
      ok: false,
      detail: 'queue.example.json: missing issues object',
    });
  });

  test('passes against the repository fixtures', () => {
    expect(checkFixtures()).toEqual({ id: 'V-SCHEMA-01', ok: true });
  });
});
