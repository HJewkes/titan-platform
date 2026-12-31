import { Harness, IsolationName, SurfaceName, SurfaceLifetime, AgentRole, EffortLevel, CacheTtl, PushPolicy, SettingSource } from '@titan-design/agent-protocol/wire';
export { AGENT_ROLES, AgentRole, CACHE_TTLS, CacheTtl, EFFORT_LEVELS, EffortLevel, HARNESSES, Harness, ISOLATION_NAMES, IsolationName, PUSH_POLICIES, PushPolicy, RETURN_CONTRACTS, ReturnContract, SETTING_SOURCES, SURFACE_LIFETIMES, SURFACE_NAMES, SettingSource, SurfaceLifetime, SurfaceName } from '@titan-design/agent-protocol/wire';

/**
 * The agent profile shape, ported from agent-chat's `agents/types.ts`.
 *
 * Runtime arrays rather than bare type unions: profile files are user-authored JSON, so every
 * value has to be checkable at the point a string arrives from disk, not only at compile time.
 * The closed value lists are agent-protocol's wire lists, so the parser and the wire cannot differ.
 */

/** `keep` for a profile that does not say: the behaviour files written before the field were authored against. */
declare const DEFAULT_SURFACE_LIFETIME: SurfaceLifetime;
declare const CONTRACT_CHOICES: readonly ["implementer", "reviewer", "none"];
type ContractChoice = (typeof CONTRACT_CHOICES)[number];
declare const isIsolationName: (value: unknown) => value is "none" | "worktree" | "file-ownership" | "toolset-limited";
declare const isSurfaceName: (value: unknown) => value is "headless" | "iterm-pane" | "iterm-tab" | "iterm-window" | "tmux-window";
declare const isSurfaceLifetime: (value: unknown) => value is "close-on-exit" | "keep";
declare const isEffortLevel: (value: unknown) => value is "low" | "medium" | "high" | "xhigh" | "max";
declare const isCacheTtl: (value: unknown) => value is "5m" | "1h";
declare const isPushPolicy: (value: unknown) => value is "no-rewrite" | "scan-only";
declare const isRole: (value: unknown) => value is "coordinator" | "worker";
declare const isHarness: (value: unknown) => value is "claude-code" | "codex";
declare const isContractChoice: (value: unknown) => value is "implementer" | "reviewer" | "none";
/**
 * A profile bundles the things that always travel together, so a spawn is one noun rather than
 * six flags.
 *
 * There is deliberately no `permissionMode` field. A profile widens a posture by naming tools,
 * which is reviewable in a diff; a mode flag widens it by category, which is not.
 */
interface AgentProfile {
    name: string;
    description: string;
    /** Absent means `claude-code`. A `codex` profile loads but refuses every launch until its launch plan exists (CC-1517). */
    harness?: Harness;
    model: string;
    /**
     * Passed to --allowed-tools, and THE permission lever. Too wide leaks authority; too narrow
     * yields an agent that silently produces degraded output.
     */
    allowedTools: string[];
    /** The only list that takes a tool away: `allowedTools` grants, it never removes. */
    disallowedTools?: string[];
    isolation: IsolationName;
    surface: SurfaceName;
    /** Whether this kind of agent's pane goes with it when it ends. Inert for a headless profile. */
    surfaceLifetime?: SurfaceLifetime;
    /** Absent means `worker`: spawning and Remote Control are opted into, never granted by omission. */
    role?: AgentRole;
    /** CC-924: spawn and teleport with Remote Control unless the request says otherwise. Coordinator profiles only. */
    remoteControl?: boolean;
    /** Absent means the contract is inferred from the name and grants; `none` opts out. */
    returnContract?: ContractChoice;
    /** Passed as --effort when set; unset leaves the harness default. */
    effort?: EffortLevel;
    /** Sets `CLAUDE_CODE_PROMPT_CACHE_TTL`, over any value in `env`; unset leaves the harness default. */
    cacheTtl?: CacheTtl;
    /** Absent or `no-rewrite` selects the no-rewrite pre-push hook; only `scan-only` leaves pushes to the leak scan alone (CC-1650). */
    pushPolicy?: PushPolicy;
    /** Appended via --append-system-prompt, after the standard peer preamble. */
    promptPrelude: string;
    /** Extra MCP servers merged into the generated --mcp-config. */
    mcpServers?: Record<string, unknown>;
    /** Load only the generated --mcp-config. Absent means on for a headless worker. */
    strictMcpConfig?: boolean;
    /** Passed to --setting-sources. Absent means project and local for a worker, and no flag for a coordinator. */
    settingSources?: SettingSource[];
    /** Drop every skill and slash command, which otherwise load into each turn. */
    disableSlashCommands?: boolean;
    /** Extra environment for the launched process. Never overrides AGENT_CHAT_* or CLAUDE_CONFIG_DIR. */
    env?: Record<string, string>;
    /** Set by the parser, never read from a file: unknown keys and the denies it derived. */
    warnings?: string[];
}

declare const HARNESS_UNSUPPORTED = "harness_unsupported";
/** The refusal for launching this profile, before any process, worktree or slot exists; undefined when it can launch. */
declare function harnessRefusal(profile: AgentProfile): string | undefined;

/**
 * Validate a parsed profile file, ported from agent-chat's `parseProfile` and split by field
 * family so each check reads on its own. The checks run in agent-chat's order, so a file with
 * several faults is refused with the same first message.
 */

type ProfileParseResult = AgentProfile | {
    error: string;
};
/**
 * Returns the profile or an explanatory error, never a partially-trusted object: a profile that
 * half-loaded would grant whatever its defaults happened to be.
 */
declare function parseProfile(name: string, raw: unknown, file?: string): ProfileParseResult;

export { type AgentProfile, CONTRACT_CHOICES, type ContractChoice, DEFAULT_SURFACE_LIFETIME, HARNESS_UNSUPPORTED, type ProfileParseResult, harnessRefusal, isCacheTtl, isContractChoice, isEffortLevel, isHarness, isIsolationName, isPushPolicy, isRole, isSurfaceLifetime, isSurfaceName, parseProfile };
