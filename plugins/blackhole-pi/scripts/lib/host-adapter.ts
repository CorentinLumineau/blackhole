// HostAdapter (ADR-046 extension): encapsulates host detection, surface overrides,
// usage/quota source selection, and spawn pattern capabilities.
// Adding a runtime host is a new entry in HOST_ADAPTERS, not another branch in call sites.
//
// Object map, not an array literal: V-VOCAB-01 treats any `scripts/**` array literal containing
// the token 'cursor' as a restatement of PLATFORM_TARGETS, and runtime hosts are not build targets.
export const CONFIGURED_HOSTS = {
  claude: true,
  cursor: true,
  antigravity: true,
  grokbot: true,
  unharnessed: true,
  pi: true,
  generic: true,
} as const;

export type ConfiguredHost = keyof typeof CONFIGURED_HOSTS;
export type Host = ConfiguredHost | 'unknown';
export type Surface = 'local' | 'cloud' | 'project-thread' | 'headless';

export type HostUsageKind = 'rate-limit-cache' | 'antigravity-cli' | 'none';

export type HostUsageDescriptor = {
  readonly kind: HostUsageKind;
  readonly usesRateLimitCache: boolean;
  readonly unavailableReason?: string;
};

/** Capabilities a host provides outside the agent's tool list (see `HostSpawnCapabilities.builtInTools`). */
export type HostBuiltInTool = 'agent' | 'background-agents';

export type HostSpawnCapabilities = {
  readonly patternWhenNativeFanOut: 'C' | 'C-lite';
  readonly supportsProjectThread: boolean;
  /**
   * Run-context tools the host always provides even though no tool in the agent's list carries
   * them, e.g. Unharnessed fans out by starting headless `unharnessed -p` child sessions from its
   * shell function and delivers a notification when each one exits. Merged into the reported tools.
   */
  readonly builtInTools?: readonly HostBuiltInTool[];
  /**
   * The host's Agent tool can give a spawned worker its own git worktree (Claude Code's
   * `isolation: "worktree"`), created by the host outside any Bash sandbox, so workers keep
   * separate checkouts where the campaign's own `git worktree add` is blocked.
   */
  readonly agentWorktreeIsolation?: boolean;
};

export type HostAdapter = {
  readonly id: ConfiguredHost;
  readonly detectPriority: number;
  readonly detect: (env: Record<string, string | undefined>) => boolean;
  readonly detectSurface?: (env: Record<string, string | undefined>) => Surface | null;
  readonly usage: HostUsageDescriptor;
  readonly spawn: HostSpawnCapabilities;
};

/** Usage descriptor for an unrecognized host: never falls through to Claude's cache. */
export const UNKNOWN_HOST_USAGE: HostUsageDescriptor = {
  kind: 'none',
  usesRateLimitCache: false,
  unavailableReason: 'host unknown: no readable usage source (pass --host <host> or --usage-file <path>); refuses to read Claude cache',
};

export const HOST_ADAPTERS: Readonly<Record<ConfiguredHost, HostAdapter>> = {
  claude: {
    id: 'claude',
    detectPriority: 10,
    detect: (env) => env.CLAUDECODE === '1' || Boolean(env.CLAUDE_CODE_ENTRYPOINT),
    detectSurface: (env) => {
      if (env.CLAUDE_CODE_PROJECTS_SESSION === '1') return 'project-thread';
      if (env.CLAUDE_CODE_REMOTE === 'true') return 'cloud';
      if (env.CLAUDE_CODE_ENTRYPOINT?.startsWith('sdk')) return 'headless';
      return null;
    },
    usage: {
      kind: 'rate-limit-cache',
      usesRateLimitCache: true,
    },
    spawn: {
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: true,
      agentWorktreeIsolation: true,
    },
  },
  cursor: {
    id: 'cursor',
    detectPriority: 20,
    detect: (env) => Boolean(env.CURSOR_AGENT || env.CURSOR_TRACE_ID),
    usage: {
      kind: 'none',
      usesRateLimitCache: false,
      unavailableReason: 'cursor: no readable usage source, usage-aware pacing not applied',
    },
    spawn: {
      patternWhenNativeFanOut: 'C-lite',
      supportsProjectThread: false,
    },
  },
  antigravity: {
    id: 'antigravity',
    detectPriority: 30,
    // Dispatcher / LaunchAgent sets ANTIGRAVITY=1; ANTIGRAVITY_CLI covers the CLI marker;
    // Antigravity ACP / T3 Code sessions set ANTIGRAVITY_AGENT / CONVERSATION_ID / LS_VERSION.
    detect: (env) =>
      env.ANTIGRAVITY === '1' ||
      Boolean(env.ANTIGRAVITY_CLI || env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CONVERSATION_ID || env.ANTIGRAVITY_LS_VERSION),
    usage: {
      kind: 'antigravity-cli',
      usesRateLimitCache: false,
    },
    spawn: {
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: false,
    },
  },
  grokbot: {
    id: 'grokbot',
    detectPriority: 40,
    detect: (env) => env.GROKBOT === '1' || Boolean(env.GROKBOT_AGENT),
    usage: {
      kind: 'none',
      usesRateLimitCache: false,
      unavailableReason: 'grokbot: no readable usage source (pass --usage-file <path> if available), usage-aware pacing not applied',
    },
    spawn: {
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: false,
    },
  },
  unharnessed: {
    id: 'unharnessed',
    // Checked first: these markers are set only inside an Unharnessed kernel and the processes its
    // `bash()` starts, so they name the harness actually running the agent even when the
    // Unharnessed session itself was launched from another host's terminal (which leaks
    // CLAUDECODE / CURSOR_* into its environment). A Claude Code or Cursor session started *from*
    // an Unharnessed shell passes --host explicitly.
    detectPriority: 5,
    detect: (env) => Boolean(env.UNHARNESSED_KERNEL_OWNER_PID || env.UNHARNESSED_CODING_AGENT_DIR),
    usage: {
      kind: 'none',
      usesRateLimitCache: false,
      unavailableReason: 'unharnessed: no readable usage source (pass --usage-file <path> if available), usage-aware pacing not applied',
    },
    spawn: {
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: false,
      // Fan-out: `bash("unharnessed -p … ", timeout=None)` child sessions (claude-code-native.md
      // § Unharnessed); completion: the harness notification when a background command ends.
      builtInTools: ['agent', 'background-agents'],
    },
  },
  pi: {
    id: 'pi',
    detectPriority: 45,
    // Explicit --host pi only. Pi publishes no marker that says "running inside Pi": its
    // PI_CODING_AGENT_DIR is a user-set agent-directory override, so reading it would mislabel any
    // shell that exports it. Auto-detection returns once Pi sets such a marker for child processes.
    detect: () => false,
    usage: {
      kind: 'none',
      usesRateLimitCache: false,
      unavailableReason: 'pi: no readable usage source (pass --usage-file <path> if available), usage-aware pacing not applied',
    },
    spawn: {
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: false,
    },
  },
  generic: {
    id: 'generic',
    detectPriority: 50,
    // Explicit --host generic only (covers Codex and generic CLI sessions until a dedicated probe exists).
    detect: () => false,
    usage: {
      kind: 'none',
      usesRateLimitCache: false,
      unavailableReason: 'generic: no readable usage source (pass --usage-file <path> if available), usage-aware pacing not applied',
    },
    spawn: {
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: false,
    },
  },
};

const SORTED_ADAPTERS = Object.values(HOST_ADAPTERS).sort((a, b) => a.detectPriority - b.detectPriority);
const HOST_IDS = Object.keys(CONFIGURED_HOSTS);

/** Pipe-separated list of supported `--host` values, derived from `CONFIGURED_HOSTS`. */
export const HOST_CHOICES_PIPE = HOST_IDS.join('|');

/** Human-readable Oxford-comma list of supported `--host` values, derived from `CONFIGURED_HOSTS`. */
export const HOST_CHOICES_LIST =
  HOST_IDS.length > 1 ? `${HOST_IDS.slice(0, -1).join(', ')}, or ${HOST_IDS[HOST_IDS.length - 1]}` : HOST_IDS.join('');

/** True for an explicit `--host` value an agent may pass (not `'unknown'`). */
export const isConfiguredHost = (value: unknown): value is ConfiguredHost =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(CONFIGURED_HOSTS, value);

/** True for any valid `Host` value (a configured host or `'unknown'`). */
export const isHost = (value: unknown): value is Host => value === 'unknown' || isConfiguredHost(value);

/** Returns the `HostAdapter` for a configured host, or `null` when `host` is `'unknown'`. */
export const getHostAdapter = (host: Host): HostAdapter | null => (isConfiguredHost(host) ? HOST_ADAPTERS[host] : null);

/** Detects the matching `HostAdapter` from environment markers in priority order, or `null`. */
export const detectHostAdapter = (env: Record<string, string | undefined>): HostAdapter | null =>
  SORTED_ADAPTERS.find((adapter) => adapter.detect(env)) ?? null;

/** Detects the host identifier from environment markers, returning `'unknown'` when none matches. */
export const detectHostFromAdapters = (env: Record<string, string | undefined>): Host => detectHostAdapter(env)?.id ?? 'unknown';

/**
 * Detects the session surface for `host` from `env` via `HostAdapter.detectSurface`. When `host`
 * is `'unknown'`, falls back across registered adapters so surface-only markers (e.g.
 * `CLAUDE_CODE_REMOTE`) still identify ephemeral cloud/CI containers.
 */
export const detectSurfaceFromAdapters = (env: Record<string, string | undefined>, host: Host): Surface => {
  if (host !== 'unknown') return getHostAdapter(host)?.detectSurface?.(env) ?? 'local';
  for (const adapter of SORTED_ADAPTERS) {
    const surface = adapter.detectSurface?.(env);
    if (surface) return surface;
  }
  return 'local';
};
