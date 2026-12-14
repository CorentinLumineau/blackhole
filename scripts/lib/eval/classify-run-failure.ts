import { classifyInfraFailure } from './fixture-spec.ts';

type InfraKind = 'quota' | 'auth' | 'timeout';

function parseJsonObject(line: string): Record<string, unknown> | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    const v: unknown = JSON.parse(t);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Classify an infra failure from a `claude -p --output-format stream-json` run.
 * stdout JSONL events are judged structurally (a healthy run emits an `allowed`
 * rate_limit_event, which must not read as quota); stderr and non-JSON stdout
 * lines use the plain-text patterns.
 */
export function classifyRunFailure(stderr: string, stdout: string): InfraKind | null {
  const plain: string[] = [stderr];
  let structured: InfraKind | null = null;
  for (const line of stdout.split('\n')) {
    const obj = parseJsonObject(line);
    if (!obj) {
      plain.push(line);
      continue;
    }
    if (obj.type === 'rate_limit_event') {
      const info = obj.rate_limit_info as { status?: unknown } | undefined;
      if (info && typeof info.status === 'string' && !info.status.startsWith('allowed')) structured ??= 'quota';
    } else if (obj.type === 'result' && obj.is_error === true) {
      const text = [obj.result, obj.error].filter((v) => typeof v === 'string').join('\n');
      structured ??= classifyInfraFailure(text);
    }
  }
  return classifyInfraFailure(plain.join('\n')) ?? structured;
}
