// The spawn playbooks keep the mandatory wave check (V-WAVE-01): without the step named there, the
// orchestrator has nothing telling it to run `wave-plan.ts check` before a fan-out. Run by
// `agents.check.ts` under V-GATE-01, which passes its own `read`.
/** The text every spawn playbook must carry: the mandatory wave check command. */
export const SPAWN_STEP_MARKER = 'wave-plan.ts check --proposal';
/** The playbooks that describe spawning workers. */
export const SPAWN_STEP_FILES = [
  'src/references/orchestrator-runtime.md',
  'src/references/claude-code-native.md',
  'src/references/project-thread-mode.md',
  'src/references/multitask-mode.md',
];

/** One error per spawn playbook that lacks `SPAWN_STEP_MARKER`; `read` returns a repo-relative file's text. */
export const spawnStepErrors = (read: (rel: string) => string): string[] =>
  SPAWN_STEP_FILES.filter((f) => !read(f).includes(SPAWN_STEP_MARKER)).map((f) => `${f} missing "${SPAWN_STEP_MARKER}"`);
