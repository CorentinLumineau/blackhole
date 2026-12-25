import type { ROLES } from './constants.ts';

export type Role = (typeof ROLES)[number];

export type HookInput = {
  subagent_type?: string;
  description?: string;
  task?: string;
  status?: string;
  summary?: string;
  agent_transcript_path?: string;
};
