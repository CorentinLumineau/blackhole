import { read } from '../checks/check-utils.ts';

// The spawn playbooks keep the mandatory wave check (V-WAVE-01): without the step named there, the
// orchestrator has nothing telling it to run `wave-plan.ts check` before a fan-out. Run by
// `agents.check.ts` under V-GATE-01.
export const SPAWN_STEP_MARKER = 'wave-plan.ts check --proposal';
export const SPAWN_STEP_FILES = ['src/references/orchestrator-runtime.md', 'src/references/claude-code-native.md'];

// `files` maps a repo-relative path to its content; a path it omits is read from the tree.
export const spawnStepErrors = (files: Record<string, string> = {}): string[] =>
  SPAWN_STEP_FILES.filter((f) => !(files[f] ?? read(f)).includes(SPAWN_STEP_MARKER)).map((f) => `${f} missing "${SPAWN_STEP_MARKER}"`);
