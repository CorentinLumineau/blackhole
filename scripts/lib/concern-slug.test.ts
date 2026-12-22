import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { analysisTargetPath, deriveConcernSlug, planTargetPath, reviewTargetPath } from './concern-slug.ts';
import { withTempDir } from './test-fixtures.ts';

describe('deriveConcernSlug', () => {
  test('strips size/priority labels and kebab-cases the title', () => {
    expect(deriveConcernSlug('[size:xs] Campaign config confirmation gate', 123)).toBe(
      'campaign-config-confirmation-gate',
    );
  });

  test('collapses repeated hyphens and caps at 80 characters', () => {
    const long = 'a'.repeat(120);
    const slug = deriveConcernSlug(long, 1);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug).not.toMatch(/--/);
  });

  test('falls back to issue number when title normalizes empty', () => {
    expect(deriveConcernSlug('!!!', 445)).toBe('issue-445');
  });
});

describe('planTargetPath', () => {
  test('uses plan- prefix when title lacks plan prefix', () => {
    expect(planTargetPath('Durable artifact staging D3', 445)).toBe(
      'documentation/plans/plan-durable-artifact-staging-d3.md',
    );
  });

  test('omits plan- prefix when title starts with Plan', () => {
    expect(planTargetPath('Plan: Campaign Launch Config', 100)).toBe(
      'documentation/plans/plan-campaign-launch-config.md',
    );
  });
});

describe('reviewTargetPath', () => {
  test('always uses review- prefix', () => {
    expect(reviewTargetPath('Campaign config confirmation gate', 100)).toBe(
      'documentation/reviews/review-campaign-config-confirmation-gate.md',
    );
  });
});

describe('analysisTargetPath', () => {
  test('names a new report after the concern, not the issue number', () => {
    withTempDir('analysis-path-', (root) => {
      expect(analysisTargetPath(root, '[size:s] Cache eviction order', 31)).toBe('documentation/audits/analysis-cache-eviction-order.md');
      expect(analysisTargetPath(root, 'Analysis: cache eviction order', 31)).toBe('documentation/audits/analysis-cache-eviction-order.md');
      expect(analysisTargetPath(root, '!!!', 31)).toBe('documentation/audits/analysis-issue-31.md');
    });
  });

  test('keeps the name of a report written for the same issue under the numbered name', () => {
    withTempDir('analysis-path-', (root) => {
      fs.mkdirSync(path.join(root, 'documentation', 'audits'), { recursive: true });
      fs.writeFileSync(path.join(root, 'documentation', 'audits', 'analysis-issue-31.md'), '# old');
      expect(analysisTargetPath(root, 'Cache eviction order', 31)).toBe('documentation/audits/analysis-issue-31.md');
      expect(analysisTargetPath(root, 'Cache eviction order', 3)).toBe('documentation/audits/analysis-cache-eviction-order.md');
    });
  });
});
