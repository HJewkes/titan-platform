import { PriceRow, RequestTokens } from '@titan-design/agent-protocol/pricing';
export { LongPromptPrice, PRICE_TABLE, PRICE_TABLE_VERSION, PriceRow, PricedRequest, RequestTokens, findPrice, priceRequest } from '@titan-design/agent-protocol/pricing';
import { Db, Migration } from '@titan-design/store-sqlite';
import { z } from 'zod';
import { EpisodeRow, SessionGraph } from '@titan-design/session-graph';
import { S as SessionTimeline } from './timeline-entry.js';
export { C as CompactionMark, M as ModelRequests, a as SESSION_TIMELINE_VERSION, T as TIMELINE_GAP_MIN_MS, b as TIMELINE_TEXT_CAP, c as TimelineAgentSpan, d as TimelineError, e as TimelineErrorBreakdown, f as TimelineFileBreakdown, g as TimelineFileTouch, h as TimelineGap, i as TimelineMessage, j as TimelineMinuteBucket, k as TimelineTokenPoint, l as TimelineTokens, m as TimelineToolBreakdown, n as TimelineToolCall, o as TimelineToolOutcome, p as TimelineTotals, q as TimelineTurn, r as TimelineTurnOrigin, s as TokenTimeline, t as ToolFamilyCount, u as ToolNameCount, v as countAtOrBefore } from './timeline-entry.js';
import { NormalizedSessionObservation, FirstRequest, RequestBlock } from '@titan-design/session-read';
export { ToolFamily } from '@titan-design/session-read';
import { ChangedFile, ReviewClass, PrTouch, ClassRules } from '@titan-design/review-panel';

type SessionClass = "agent_spawned" | "human_interactive" | "headless_sdk" | "other_headless";
/** Human sessions only. A coordinator drives other agents; an adhoc session does not. */
type HumanRole = "coordinator" | "adhoc";
/** The agent-chat spawn record for a session, as the origin resolver returns it. */
interface SessionOrigin {
    depth: number;
    parentName?: string | null;
    /** "adopted" and "inherited" mark a pane the human took over, not a spawned worker. */
    originKind?: string | null;
    profile?: string | null;
}
interface SessionFacts {
    /** The harness entrypoint. Agent-chat workers and `-p` miners both report "sdk-cli"; the other SDK entrypoints ("sdk-ts", "sdk-py", any "sdk-*") are other_headless. */
    startType?: string | null;
    origin?: SessionOrigin | null;
    firstUserText?: string | null;
    humanTurnCount?: number;
    inboundKinds?: readonly string[];
    signalKinds?: readonly string[];
}
interface SessionClassification {
    sessionClass: SessionClass;
    reason: string;
    humanRole: HumanRole | null;
}
/**
 * Rule order matters. The origin row wins over `startType` because agent-chat workers
 * run `claude -p` and so report "sdk-cli" exactly like a headless miner does.
 */
declare function classifySession(facts: SessionFacts): SessionClassification;

/** Half-open [lo, hi) in the band's own unit. */
interface Band {
    lo: number;
    hi: number;
    name: string;
}
/** Context size in tokens. From `cf_analyze.py` BANDS. */
declare const CONTEXT_BANDS: readonly Band[];
/** Idle gap in milliseconds. From `cf_analyze.py` IDLE. */
declare const GAP_BANDS: readonly Band[];
/** Null for a value no band covers, so a caller reports the gap instead of inventing one. */
declare function bandOf(value: number, bands: readonly Band[]): string | null;
declare function contextBand(tokens: number): string | null;
declare function gapBand(millis: number): string | null;

/** Initiatives a session's task edges name, with how many edges name each. */
interface TaskInitiative {
    initiative: string;
    edges: number;
}
/**
 * A task edge names the initiative outright, so it wins over the cwd guess. Among several,
 * the most-named initiative wins and a tie goes to the alphabetically first, for a stable report.
 */
declare function sessionInitiative(tasks: readonly TaskInitiative[], cwd: string | null | undefined): string;
/** The cwd rule from `cf_analyze.py` `initiative()`. A worktree under a repo counts as that repo. */
declare function initiativeFromCwd(cwd: string | null | undefined): string;

/** ISO bounds on request `ts`: `since` inclusive, `until` exclusive, null for open. */
interface ReportWindow {
    since: string | null;
    until: string | null;
}
/** Indexed transcripts, and the readable (status `ok`) ones whose audit facet is missing or older than `facetVersion`; a quarantined or missing file cannot be extracted, so it is no backlog. */
declare function readCoverage(db: Db, facetVersion: number | null): {
    transcriptsIndexed: number;
    facetBacklog: number;
};
/** An arrival that opens a wake episode: a turn-start record or a mid-loop `queued_command` delivery. */
interface WakeEventRow {
    key: string;
    sessionId: string;
    cause: string;
    delivery: string;
    fromName: string | null;
    /** The channel tag's broadcast flag; for rows extracted before it was stored, the same `msg_id` reached more than one session. */
    broadcast: boolean;
}
/** One agent-chat identity: the name a session carries and how it came to carry it. */
interface AgentNameRow {
    sessionId: string;
    agentName: string;
    originKind: string | null;
    profile: string | null;
}
declare function readAgentNames(db: Db): AgentNameRow[];
/** Each agent-chat agent id to the sessions it ran as; the broker log names agents by id. */
declare function readAgentSessions(db: Db): Map<string, string[]>;

declare const ACTION_CLASSES: readonly ["journal-write", "pr-ci-check", "merge", "dispatch", "retire", "task-state", "budget-status", "scorer", "message", "read-investigate", "text-only", "other"];
type ActionClass = (typeof ACTION_CLASSES)[number];
/** One tool call of a request, with the signals session-read extracted for it. */
interface ActionCall {
    tool: string;
    /** Command heads of a Bash call, such as `gh pr checks`. */
    heads?: readonly string[];
    readPaths?: readonly string[];
    writePaths?: readonly string[];
}
/** A rule matches a call when every field it sets matches; list order is the precedence. */
interface ActionRule {
    cls: ActionClass;
    tool?: RegExp;
    head?: RegExp;
    readPath?: RegExp;
    writePath?: RegExp;
}
declare const DEFAULT_ACTION_RULES: readonly ActionRule[];
/** Dispatch is judgment about what to hand out, so it stays out of the mechanical list. */
declare const DEFAULT_MECHANICAL_CLASSES: readonly ActionClass[];
declare function classifyRequest(calls: readonly ActionCall[], rules?: readonly ActionRule[]): ActionClass;

/** A dispatch or a send; with any file write, the first such request ends a session's boot. */
declare const BOOT_TOOL: RegExp;
/** The charter's `teleport_k` and `retire_k` at the time of the TP-499 plan; callers pass their own. */
declare const DEFAULT_CONFIGURED_K: readonly number[];
declare const DEFAULT_K_SWEEP: {
    readonly fromK: 20000;
    readonly toK: 1000000;
    readonly stepK: 5000;
};
declare const DEFAULT_REVIEWER_ROLE = "worker:reviewer";
declare const DEFAULT_STANDING_ROLE = "worker:standing_peer";
declare const DEFAULT_REVIEWER_PRS = 10;
/** The broker logs this when a seat starts handing over; `from` is the outgoing agent id. */
declare const TELEPORT_EVENT = "teleport_started";
declare const sweepResultSchema: z.ZodObject<{
    bestK: z.ZodNullable<z.ZodNumber>;
    bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
    atConfigured: z.ZodArray<z.ZodObject<{
        k: z.ZodNumber;
        costPerRequest: z.ZodNullable<z.ZodNumber>;
        deltaPerRequest: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
}, z.core.$strip>;
declare const paramsSchema: z.ZodObject<{
    bootCostUsd: z.ZodNumber;
    bootFill: z.ZodNumber;
    growthPerRequest: z.ZodNumber;
    readPricePerMTok: z.ZodNumber;
}, z.core.$strip>;
declare const sessionSchema: z.ZodObject<{
    bootCostUsd: z.ZodNumber;
    bootFill: z.ZodNumber;
    growthPerRequest: z.ZodNumber;
    readPricePerMTok: z.ZodNumber;
    sessionId: z.ZodString;
    role: z.ZodString;
    model: z.ZodString;
    requests: z.ZodNumber;
    bootRequests: z.ZodNumber;
    exitFill: z.ZodNumber;
    lastTs: z.ZodString;
    bestK: z.ZodNullable<z.ZodNumber>;
}, z.core.$strip>;
declare const cohortSchema: z.ZodObject<{
    bootCostUsd: z.ZodNumber;
    bootFill: z.ZodNumber;
    growthPerRequest: z.ZodNumber;
    readPricePerMTok: z.ZodNumber;
    halfBoot: z.ZodObject<{
        bestK: z.ZodNullable<z.ZodNumber>;
        bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
        atConfigured: z.ZodArray<z.ZodObject<{
            k: z.ZodNumber;
            costPerRequest: z.ZodNullable<z.ZodNumber>;
            deltaPerRequest: z.ZodNullable<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    bestK: z.ZodNullable<z.ZodNumber>;
    bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
    atConfigured: z.ZodArray<z.ZodObject<{
        k: z.ZodNumber;
        costPerRequest: z.ZodNullable<z.ZodNumber>;
        deltaPerRequest: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    role: z.ZodString;
    model: z.ZodString;
    sessions: z.ZodNumber;
}, z.core.$strip>;
declare const teleportSchema: z.ZodObject<{
    ts: z.ZodString;
    name: z.ZodNullable<z.ZodString>;
    sessionId: z.ZodString;
    role: z.ZodString;
    model: z.ZodString;
    exitFill: z.ZodNumber;
    bestK: z.ZodNullable<z.ZodNumber>;
    overConfigured: z.ZodArray<z.ZodObject<{
        k: z.ZodNumber;
        over: z.ZodNumber;
    }, z.core.$strip>>;
}, z.core.$strip>;
/** `requestsFrom` when the report has no reviewer session at all, so requests per PR is 0. */
declare const POOLED_REVIEWERS = "pooled";
declare const reviewerSchema: z.ZodObject<{
    prs: z.ZodNumber;
    fresh: z.ZodArray<z.ZodObject<{
        role: z.ZodString;
        model: z.ZodString;
        sessions: z.ZodNumber;
        requestsPerPr: z.ZodNumber;
        requestsFrom: z.ZodString;
        requestsFromSessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    standing: z.ZodArray<z.ZodObject<{
        role: z.ZodString;
        model: z.ZodString;
        sessions: z.ZodNumber;
        requestsPerPr: z.ZodNumber;
        requestsFrom: z.ZodString;
        requestsFromSessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
}, z.core.$strip>;
declare const handoffThresholdSchema: z.ZodObject<{
    configuredK: z.ZodArray<z.ZodNumber>;
    sweep: z.ZodObject<{
        fromK: z.ZodNumber;
        toK: z.ZodNumber;
        stepK: z.ZodNumber;
    }, z.core.$strip>;
    cohorts: z.ZodArray<z.ZodObject<{
        bootCostUsd: z.ZodNumber;
        bootFill: z.ZodNumber;
        growthPerRequest: z.ZodNumber;
        readPricePerMTok: z.ZodNumber;
        halfBoot: z.ZodObject<{
            bestK: z.ZodNullable<z.ZodNumber>;
            bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
            atConfigured: z.ZodArray<z.ZodObject<{
                k: z.ZodNumber;
                costPerRequest: z.ZodNullable<z.ZodNumber>;
                deltaPerRequest: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strip>>;
        }, z.core.$strip>;
        bestK: z.ZodNullable<z.ZodNumber>;
        bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
        atConfigured: z.ZodArray<z.ZodObject<{
            k: z.ZodNumber;
            costPerRequest: z.ZodNullable<z.ZodNumber>;
            deltaPerRequest: z.ZodNullable<z.ZodNumber>;
        }, z.core.$strip>>;
        role: z.ZodString;
        model: z.ZodString;
        sessions: z.ZodNumber;
    }, z.core.$strip>>;
    sessions: z.ZodArray<z.ZodObject<{
        bootCostUsd: z.ZodNumber;
        bootFill: z.ZodNumber;
        growthPerRequest: z.ZodNumber;
        readPricePerMTok: z.ZodNumber;
        sessionId: z.ZodString;
        role: z.ZodString;
        model: z.ZodString;
        requests: z.ZodNumber;
        bootRequests: z.ZodNumber;
        exitFill: z.ZodNumber;
        lastTs: z.ZodString;
        bestK: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    unbootedSessions: z.ZodNumber;
    teleports: z.ZodArray<z.ZodObject<{
        ts: z.ZodString;
        name: z.ZodNullable<z.ZodString>;
        sessionId: z.ZodString;
        role: z.ZodString;
        model: z.ZodString;
        exitFill: z.ZodNumber;
        bestK: z.ZodNullable<z.ZodNumber>;
        overConfigured: z.ZodArray<z.ZodObject<{
            k: z.ZodNumber;
            over: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
    unmatchedTeleports: z.ZodNumber;
    reviewers: z.ZodObject<{
        prs: z.ZodNumber;
        fresh: z.ZodArray<z.ZodObject<{
            role: z.ZodString;
            model: z.ZodString;
            sessions: z.ZodNumber;
            requestsPerPr: z.ZodNumber;
            requestsFrom: z.ZodString;
            requestsFromSessions: z.ZodNumber;
            costUsd: z.ZodNumber;
        }, z.core.$strip>>;
        standing: z.ZodArray<z.ZodObject<{
            role: z.ZodString;
            model: z.ZodString;
            sessions: z.ZodNumber;
            requestsPerPr: z.ZodNumber;
            requestsFrom: z.ZodString;
            requestsFromSessions: z.ZodNumber;
            costUsd: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>;
}, z.core.$strip>;
type HandoffThreshold = z.infer<typeof handoffThresholdSchema>;
type HandoffCohort = z.infer<typeof cohortSchema>;
type HandoffSession = z.infer<typeof sessionSchema>;
type HandoffTeleport = z.infer<typeof teleportSchema>;
type ReviewerComparison = z.infer<typeof reviewerSchema>;
type CycleParams = z.infer<typeof paramsSchema>;
type KSweep = HandoffThreshold["sweep"];
/** One main-thread request as the handoff model needs it. */
interface HandoffRequestRow {
    sessionId: string;
    role: string;
    model: string;
    ts: string;
    /** Tokens in context: input, cache reads and cache writes. */
    fill: number;
    tokens: RequestTokens;
    bootAction: boolean;
}
interface TeleportEvent {
    ts: string;
    name: string | null;
    fromAgentId: string;
}
interface HandoffOptions {
    configuredK?: readonly number[];
    sweep?: KSweep;
    reviewerRole?: string;
    /** The role whose boot, fill and growth price a reviewer that stays up across PRs. */
    standingRole?: string;
    reviewerPrs?: number;
    /** Prices every request and the read rate; the package table, not the graph's stored one. */
    prices?: readonly PriceRow[];
}
declare function isBootAction(calls: readonly ActionCall[]): boolean;
/** Broker log lines to teleport starts; any other line, or one that is not JSON, is skipped. */
declare function parseTeleportEvents(lines: Iterable<string>): TeleportEvent[];
/** One cycle boots to f0 and grows g per request up to K: boot/n + read price x mean fill, with n = (K - f0) / g. */
declare function costPerRequest(params: CycleParams, k: number): number | null;
/** The cheapest K on the sweep grid, then each configured K against it. */
declare function sweepK(params: CycleParams, sweep: KSweep, configuredK: readonly number[]): z.infer<typeof sweepResultSchema>;
/** Per role and model: boot cost and fill, fill growth and read price from the requests, then the K sweep. */
declare function handoffThreshold(rows: readonly HandoffRequestRow[], teleports: readonly TeleportEvent[], agentSessions: ReadonlyMap<string, readonly string[]>, options?: HandoffOptions): HandoffThreshold;

/**
 * Narrows a report to some sessions. Every field left out matches all, and fields combine with AND.
 * Compactions and coverage stay window-wide: the graph does not key them to a request.
 */
interface ReportScope {
    sessionIds?: readonly string[];
    /** Keeps sessions whose agent-chat agent name starts with it. */
    agentPrefix?: string;
    /** Report roles, as `byRole` names them. */
    roles?: readonly string[];
}
/** A predicate over a request's session and role; with no scope every request passes. */
declare function scopeFilter(db: Db, scope?: ReportScope): (row: {
    sessionId: string;
    role: string;
}) => boolean;

declare const bucketSchema$1: z.ZodObject<{
    key: z.ZodString;
    requests: z.ZodNumber;
    sessions: z.ZodNumber;
    costUsd: z.ZodNumber;
}, z.core.$strip>;
declare const cellSchema: z.ZodObject<{
    wakeCause: z.ZodString;
    gapBand: z.ZodString;
    requests: z.ZodNumber;
    costUsd: z.ZodNumber;
}, z.core.$strip>;
declare const TOKEN_CLASSES: readonly ["input", "cache_read", "cache_write_5m", "cache_write_1h", "output"];
type TokenClass = (typeof TOKEN_CLASSES)[number];
declare const costReportSchema: z.ZodObject<{
    window: z.ZodObject<{
        since: z.ZodNullable<z.ZodString>;
        until: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>;
    priceTableVersion: z.ZodNullable<z.ZodNumber>;
    totals: z.ZodObject<{
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
        unpricedRequests: z.ZodNumber;
    }, z.core.$strip>;
    byTokenClass: z.ZodArray<z.ZodObject<{
        tokenClass: z.ZodEnum<{
            cache_read: "cache_read";
            cache_write_1h: "cache_write_1h";
            cache_write_5m: "cache_write_5m";
            input: "input";
            output: "output";
        }>;
        tokens: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byAccount: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byModel: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byClass: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byRole: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byAction: z.ZodArray<z.ZodObject<{
        role: z.ZodString;
        buckets: z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            requests: z.ZodNumber;
            sessions: z.ZodNumber;
            costUsd: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
    mechanicalShare: z.ZodObject<{
        classes: z.ZodArray<z.ZodEnum<{
            "budget-status": "budget-status";
            dispatch: "dispatch";
            "journal-write": "journal-write";
            merge: "merge";
            message: "message";
            other: "other";
            "pr-ci-check": "pr-ci-check";
            "read-investigate": "read-investigate";
            retire: "retire";
            scorer: "scorer";
            "task-state": "task-state";
            "text-only": "text-only";
        }>>;
        costUsd: z.ZodNumber;
        share: z.ZodNumber;
        byRole: z.ZodArray<z.ZodObject<{
            role: z.ZodString;
            costUsd: z.ZodNumber;
            share: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    byEpisodeCount: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byInitiative: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byContextBand: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    byWakeCause: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        requests: z.ZodNumber;
        sessions: z.ZodNumber;
        costUsd: z.ZodNumber;
        midLoopRequests: z.ZodNumber;
        midLoopCostUsd: z.ZodNumber;
        parts: z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            requests: z.ZodNumber;
            sessions: z.ZodNumber;
            costUsd: z.ZodNumber;
            midLoopRequests: z.ZodNumber;
            midLoopCostUsd: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
    wakeEpisodes: z.ZodObject<{
        unattributed: z.ZodObject<{
            requests: z.ZodNumber;
            costUsd: z.ZodNumber;
        }, z.core.$strip>;
        byCause: z.ZodArray<z.ZodObject<{
            midLoopEpisodes: z.ZodNumber;
            requestsPerEpisode: z.ZodNumber;
            costPerEpisode: z.ZodNumber;
            byFrom: z.ZodArray<z.ZodObject<{
                episodes: z.ZodNumber;
                requests: z.ZodNumber;
                costUsd: z.ZodNumber;
                noActionEpisodes: z.ZodNumber;
                noActionCostUsd: z.ZodNumber;
                key: z.ZodEnum<{
                    agent: "agent";
                    broadcast: "broadcast";
                    broker: "broker";
                    none: "none";
                    seat: "seat";
                }>;
            }, z.core.$strip>>;
            episodes: z.ZodNumber;
            requests: z.ZodNumber;
            costUsd: z.ZodNumber;
            noActionEpisodes: z.ZodNumber;
            noActionCostUsd: z.ZodNumber;
            key: z.ZodString;
        }, z.core.$strip>>;
        pairs: z.ZodArray<z.ZodObject<{
            episodes: z.ZodNumber;
            requests: z.ZodNumber;
            costUsd: z.ZodNumber;
            noActionEpisodes: z.ZodNumber;
            noActionCostUsd: z.ZodNumber;
            from: z.ZodString;
            fromKind: z.ZodEnum<{
                agent: "agent";
                broadcast: "broadcast";
                broker: "broker";
                none: "none";
                seat: "seat";
            }>;
            to: z.ZodString;
        }, z.core.$strip>>;
        episodes: z.ZodNumber;
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
        noActionEpisodes: z.ZodNumber;
        noActionCostUsd: z.ZodNumber;
        roles: z.ZodArray<z.ZodString>;
        noActionClasses: z.ZodArray<z.ZodEnum<{
            "budget-status": "budget-status";
            dispatch: "dispatch";
            "journal-write": "journal-write";
            merge: "merge";
            message: "message";
            other: "other";
            "pr-ci-check": "pr-ci-check";
            "read-investigate": "read-investigate";
            retire: "retire";
            scorer: "scorer";
            "task-state": "task-state";
            "text-only": "text-only";
        }>>;
    }, z.core.$strip>;
    handoffThreshold: z.ZodObject<{
        configuredK: z.ZodArray<z.ZodNumber>;
        sweep: z.ZodObject<{
            fromK: z.ZodNumber;
            toK: z.ZodNumber;
            stepK: z.ZodNumber;
        }, z.core.$strip>;
        cohorts: z.ZodArray<z.ZodObject<{
            bootCostUsd: z.ZodNumber;
            bootFill: z.ZodNumber;
            growthPerRequest: z.ZodNumber;
            readPricePerMTok: z.ZodNumber;
            halfBoot: z.ZodObject<{
                bestK: z.ZodNullable<z.ZodNumber>;
                bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
                atConfigured: z.ZodArray<z.ZodObject<{
                    k: z.ZodNumber;
                    costPerRequest: z.ZodNullable<z.ZodNumber>;
                    deltaPerRequest: z.ZodNullable<z.ZodNumber>;
                }, z.core.$strip>>;
            }, z.core.$strip>;
            bestK: z.ZodNullable<z.ZodNumber>;
            bestCostPerRequest: z.ZodNullable<z.ZodNumber>;
            atConfigured: z.ZodArray<z.ZodObject<{
                k: z.ZodNumber;
                costPerRequest: z.ZodNullable<z.ZodNumber>;
                deltaPerRequest: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strip>>;
            role: z.ZodString;
            model: z.ZodString;
            sessions: z.ZodNumber;
        }, z.core.$strip>>;
        sessions: z.ZodArray<z.ZodObject<{
            bootCostUsd: z.ZodNumber;
            bootFill: z.ZodNumber;
            growthPerRequest: z.ZodNumber;
            readPricePerMTok: z.ZodNumber;
            sessionId: z.ZodString;
            role: z.ZodString;
            model: z.ZodString;
            requests: z.ZodNumber;
            bootRequests: z.ZodNumber;
            exitFill: z.ZodNumber;
            lastTs: z.ZodString;
            bestK: z.ZodNullable<z.ZodNumber>;
        }, z.core.$strip>>;
        unbootedSessions: z.ZodNumber;
        teleports: z.ZodArray<z.ZodObject<{
            ts: z.ZodString;
            name: z.ZodNullable<z.ZodString>;
            sessionId: z.ZodString;
            role: z.ZodString;
            model: z.ZodString;
            exitFill: z.ZodNumber;
            bestK: z.ZodNullable<z.ZodNumber>;
            overConfigured: z.ZodArray<z.ZodObject<{
                k: z.ZodNumber;
                over: z.ZodNumber;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
        unmatchedTeleports: z.ZodNumber;
        reviewers: z.ZodObject<{
            prs: z.ZodNumber;
            fresh: z.ZodArray<z.ZodObject<{
                role: z.ZodString;
                model: z.ZodString;
                sessions: z.ZodNumber;
                requestsPerPr: z.ZodNumber;
                requestsFrom: z.ZodString;
                requestsFromSessions: z.ZodNumber;
                costUsd: z.ZodNumber;
            }, z.core.$strip>>;
            standing: z.ZodArray<z.ZodObject<{
                role: z.ZodString;
                model: z.ZodString;
                sessions: z.ZodNumber;
                requestsPerPr: z.ZodNumber;
                requestsFrom: z.ZodString;
                requestsFromSessions: z.ZodNumber;
                costUsd: z.ZodNumber;
            }, z.core.$strip>>;
        }, z.core.$strip>;
    }, z.core.$strip>;
    wakeCauseByGapBand: z.ZodArray<z.ZodObject<{
        wakeCause: z.ZodString;
        gapBand: z.ZodString;
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    coldRebuild: z.ZodObject<{
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
        byGapBandAndCause: z.ZodArray<z.ZodObject<{
            wakeCause: z.ZodString;
            gapBand: z.ZodString;
            requests: z.ZodNumber;
            costUsd: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    compactions: z.ZodObject<{
        total: z.ZodNumber;
        manual: z.ZodNumber;
        auto: z.ZodNumber;
        midLoop: z.ZodNumber;
        droppedTokens: z.ZodNumber;
    }, z.core.$strip>;
    topSessions: z.ZodArray<z.ZodObject<{
        sessionId: z.ZodString;
        sessionClass: z.ZodString;
        role: z.ZodString;
        initiative: z.ZodString;
        account: z.ZodString;
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    unpricedModels: z.ZodArray<z.ZodObject<{
        model: z.ZodString;
        requests: z.ZodNumber;
        tokens: z.ZodNumber;
    }, z.core.$strip>>;
    coverage: z.ZodObject<{
        transcriptsIndexed: z.ZodNumber;
        transcriptsDiscovered: z.ZodNullable<z.ZodNumber>;
        facetBacklog: z.ZodNumber;
    }, z.core.$strip>;
}, z.core.$strip>;
type CostReport = z.infer<typeof costReportSchema>;
type CostBucket = z.infer<typeof bucketSchema$1>;
type WakeCauseBucket = CostReport["byWakeCause"][number];
type WakeGapCell = z.infer<typeof cellSchema>;
type RoleActions = CostReport["byAction"][number];
type MechanicalShare = CostReport["mechanicalShare"];
interface CostReportOptions {
    /** ISO timestamp or date, inclusive. Overrides `days`. */
    since?: string;
    /** ISO timestamp or date, exclusive. */
    until?: string;
    /** Window length ending at `until`, or at `now` when `until` is absent. */
    days?: number;
    now?: Date;
    /** Sessions listed in `topSessions`. */
    top?: number;
    /** Transcripts the caller discovered on disk; the graph cannot know this. */
    transcriptsDiscovered?: number;
    /** The extraction version an audit facet must reach to count as current. */
    facetVersion?: number;
    /** Action rules in precedence order; seat-specific rules belong in the caller's config. */
    actionRules?: readonly ActionRule[];
    /** Action classes counted as mechanical in `mechanicalShare`. */
    mechanicalClasses?: readonly ActionClass[];
    /** Report roles whose wakes `wakeEpisodes` cuts into episodes. */
    episodeRoles?: readonly string[];
    /** A wake is no-action when every one of its requests falls in these action classes. */
    noActionClasses?: readonly ActionClass[];
    /** The broker log's lines, read by the caller; its teleport starts give each handoff's exit fill. */
    brokerLogLines?: () => Iterable<string>;
    handoff?: HandoffOptions;
    /** Narrows every request-keyed field to some sessions; absent means all. */
    scope?: ReportScope;
}
/** Reads the graph and never writes it, so a read-only connection is enough. */
declare function costReport(db: Db, options?: CostReportOptions): CostReport;

/**
 * A `--since`/`--until` value as UTC ISO text. Request times are stored that way and compared as
 * text, so an offset must be resolved first; no zone means UTC. Throws, naming `flag`, on a bad value.
 */
declare function normalizeTimeBound(value: string, flag: string): string;

/**
 * The tool calls each request in the window issued, keyed by `request_id`; a request with none is absent.
 * `sessionIds` limits the read to those sessions, so a caller that needs only some sessions' calls does not scan the rest.
 */
declare function readRequestToolCalls(db: Db, window: ReportWindow, sessionIds?: readonly string[]): Map<string, ActionCall[]>;

declare const WAKE_FROM_KINDS: readonly ["seat", "agent", "broadcast", "broker", "none"];
type WakeFromKind = (typeof WAKE_FROM_KINDS)[number];
/** Report roles whose wakes are cut into episodes: a human coordinator and a spawned coordinator seat. */
declare const DEFAULT_WAKE_ROLES: readonly string[];
/** @deprecated Use `DEFAULT_WAKE_ROLES`. */
declare const DEFAULT_EPISODE_ROLES: readonly string[];
/** A wake whose requests only read, answer in text, or call tools no rule names changed nothing outside the session. */
declare const DEFAULT_NO_ACTION_CLASSES: readonly ActionClass[];
declare const AGENT_LIFECYCLE = "agent_lifecycle";
declare const causeSchema: z.ZodObject<{
    midLoopEpisodes: z.ZodNumber;
    requestsPerEpisode: z.ZodNumber;
    costPerEpisode: z.ZodNumber;
    byFrom: z.ZodArray<z.ZodObject<{
        episodes: z.ZodNumber;
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
        noActionEpisodes: z.ZodNumber;
        noActionCostUsd: z.ZodNumber;
        key: z.ZodEnum<{
            agent: "agent";
            broadcast: "broadcast";
            broker: "broker";
            none: "none";
            seat: "seat";
        }>;
    }, z.core.$strip>>;
    episodes: z.ZodNumber;
    requests: z.ZodNumber;
    costUsd: z.ZodNumber;
    noActionEpisodes: z.ZodNumber;
    noActionCostUsd: z.ZodNumber;
    key: z.ZodString;
}, z.core.$strip>;
declare const pairSchema: z.ZodObject<{
    episodes: z.ZodNumber;
    requests: z.ZodNumber;
    costUsd: z.ZodNumber;
    noActionEpisodes: z.ZodNumber;
    noActionCostUsd: z.ZodNumber;
    from: z.ZodString;
    fromKind: z.ZodEnum<{
        agent: "agent";
        broadcast: "broadcast";
        broker: "broker";
        none: "none";
        seat: "seat";
    }>;
    to: z.ZodString;
}, z.core.$strip>;
declare const wakeEpisodesSchema: z.ZodObject<{
    unattributed: z.ZodObject<{
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
    }, z.core.$strip>;
    byCause: z.ZodArray<z.ZodObject<{
        midLoopEpisodes: z.ZodNumber;
        requestsPerEpisode: z.ZodNumber;
        costPerEpisode: z.ZodNumber;
        byFrom: z.ZodArray<z.ZodObject<{
            episodes: z.ZodNumber;
            requests: z.ZodNumber;
            costUsd: z.ZodNumber;
            noActionEpisodes: z.ZodNumber;
            noActionCostUsd: z.ZodNumber;
            key: z.ZodEnum<{
                agent: "agent";
                broadcast: "broadcast";
                broker: "broker";
                none: "none";
                seat: "seat";
            }>;
        }, z.core.$strip>>;
        episodes: z.ZodNumber;
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
        noActionEpisodes: z.ZodNumber;
        noActionCostUsd: z.ZodNumber;
        key: z.ZodString;
    }, z.core.$strip>>;
    pairs: z.ZodArray<z.ZodObject<{
        episodes: z.ZodNumber;
        requests: z.ZodNumber;
        costUsd: z.ZodNumber;
        noActionEpisodes: z.ZodNumber;
        noActionCostUsd: z.ZodNumber;
        from: z.ZodString;
        fromKind: z.ZodEnum<{
            agent: "agent";
            broadcast: "broadcast";
            broker: "broker";
            none: "none";
            seat: "seat";
        }>;
        to: z.ZodString;
    }, z.core.$strip>>;
    episodes: z.ZodNumber;
    requests: z.ZodNumber;
    costUsd: z.ZodNumber;
    noActionEpisodes: z.ZodNumber;
    noActionCostUsd: z.ZodNumber;
    roles: z.ZodArray<z.ZodString>;
    noActionClasses: z.ZodArray<z.ZodEnum<{
        "budget-status": "budget-status";
        dispatch: "dispatch";
        "journal-write": "journal-write";
        merge: "merge";
        message: "message";
        other: "other";
        "pr-ci-check": "pr-ci-check";
        "read-investigate": "read-investigate";
        retire: "retire";
        scorer: "scorer";
        "task-state": "task-state";
        "text-only": "text-only";
    }>>;
}, z.core.$strip>;
type WakeEpisodes = z.infer<typeof wakeEpisodesSchema>;
type WakeCauseEpisodes = z.infer<typeof causeSchema>;
type WakePair = z.infer<typeof pairSchema>;
/** One request as the episode view needs it. */
interface WakeRequestRow {
    costUsd: number;
    action: ActionClass;
    eventKey: string | null;
}
interface WakeEpisode {
    key: string;
    cause: string;
    midLoop: boolean;
    fromKind: WakeFromKind;
    from: string;
    to: string;
    requests: number;
    costUsd: number;
    noAction: boolean;
}
/** @deprecated Use `WakeRequestRow`. */
type EpisodeRequestRow = WakeRequestRow;
interface WakeNames {
    seats: ReadonlySet<string>;
    /** Each receiving session's agent-chat name. */
    receivers: ReadonlyMap<string, string>;
}
/** @deprecated Use `WakeNames`. */
type EpisodeNames = WakeNames;
/** A seat is a name some top-level session carries, or one a coordinator profile was spawned under. */
declare function wakeNames(rows: readonly AgentNameRow[]): WakeNames;
/** @deprecated Use `wakeNames`. */
declare const episodeNames: typeof wakeNames;
/** Each event with the requests that followed it, flagged no-action when every request's class is listed. */
declare function buildWakeEpisodes(events: readonly WakeEventRow[], requests: readonly WakeRequestRow[], names: WakeNames, noActionClasses: readonly ActionClass[]): WakeEpisode[];
declare function summarizeWakeEpisodes(episodes: readonly WakeEpisode[], requests: readonly WakeRequestRow[], roles: readonly string[], noActionClasses: readonly ActionClass[]): WakeEpisodes;

/** Two rule sets on purpose (design section 18): workers segment by assignment, coordinators by work phase. */
type Heuristic = "worker-v1" | "coordinator-v1";
declare const HEURISTIC_VERSIONS: Readonly<Record<Heuristic, number>>;
interface EpisodeRequest {
    offset: number;
    ts: string;
    transcriptId: number;
    contextTokens: number;
    wakeCause: string | null;
}
interface EpisodeInbound {
    offset: number;
    ts: string;
    transcriptId: number;
    cause: string;
}
interface EpisodeSignal {
    offset: number;
    ts: string;
    transcriptId: number;
    signal: string;
}
interface EpisodeInput {
    requests: readonly EpisodeRequest[];
    inbounds: readonly EpisodeInbound[];
    signals: readonly EpisodeSignal[];
    /** An agent-chat spawn has a brief; anything else opens at `session_start`. */
    spawned: boolean;
}
declare const IDLE_GAP_MS: number;
declare const CHANNEL_CLUSTER_MS: number;
declare const COORDINATOR_MIN_EPISODE_REQUESTS = 8;
declare const COORDINATOR_MERGE_DEDUPE_REQUESTS = 15;
declare const COORDINATOR_WAVE_QUIET_REQUESTS = 15;
declare const CONTEXT_RESET_TOKENS = 20000;
/** Pure: the same rows always cut the same way. Rows come back in episode order. */
declare function buildEpisodes(input: EpisodeInput, heuristic: Heuristic): EpisodeRow[];
/** Workers are segmented; human sessions get the coordinator rule; headless runs get none. */
declare function heuristicFor(sessionClass: SessionClass): Heuristic | null;
/** The worker report's `n_assignments`: episodes an assignment opened, which is what the standing-peer overlay counts. */
declare function assignmentCount(rows: readonly Pick<EpisodeRow, "openedBy">[]): number;
declare function readEpisodeInput(db: Db, sessionId: string, spawned: boolean): EpisodeInput;
interface WrittenEpisodes {
    sessionId: string;
    heuristic: Heuristic;
    episodes: number;
}
/** Segments each session with its class's heuristic and replaces that heuristic's rows. Headless sessions are skipped. */
declare function writeEpisodes(graph: SessionGraph, sessionIds: readonly string[]): WrittenEpisodes[];
/**
 * Sessions `writeEpisodes` would change, most recently active first: the class has a heuristic and
 * the last main-thread request runs past that heuristic's stored episodes, or none are stored. A
 * session with no main-thread request is never stale, since segmenting it writes nothing. Timestamps
 * compare parsed, because a worker episode can end on an inbound whose ISO form differs from the request's.
 */
declare function staleEpisodeSessions(db: Db, ids?: readonly string[]): string[];

/**
 * `staleEpisodeSessions(db)` read `pageSize` sessions at a time, awaiting `yieldPoint` after each
 * page. The whole-graph call ranks every request in one statement and held a daemon's event loop
 * for most of a second (TP-4175). A scoped check agrees with the whole-graph one for the sessions it
 * names, so the pages, merged back into its order, give the same list.
 */
declare function staleEpisodeSessionsYielding(db: Db, yieldPoint: () => Promise<void>, pageSize?: number): Promise<string[]>;

/** worker-v1's role vocabulary, from worker-forensics-report.md section 2. */
type WorkerRole = "implementer" | "reviewer" | "researcher" | "planner" | "coordinator" | "standing_peer" | "unknown";
/** Spawn profile to role, as the worker report's table (wf_analyze.py:79-91) maps it. */
declare const PROFILE_ROLES: Readonly<Record<string, WorkerRole>>;
declare const STANDING_PEER_MIN_HOURS = 12;
declare const STANDING_PEER_MIN_ASSIGNMENTS = 2;
interface WorkerFacts {
    profile?: string | null;
    /** First request to last request, over the whole session rather than a report window. */
    lifetimeMs: number;
    /** worker-v1 episodes opened by an assignment (the brief or a channel follow-up), not by an idle gap. */
    assignments: number;
}
declare function roleFromProfile(profile: string | null | undefined): WorkerRole;
/** A worker that outlives its first assignment is a standing peer whatever it was spawned as (wf_analyze.py:94-103). */
declare function workerRole(facts: WorkerFacts): WorkerRole;
/** The report's role key: `coordinator` or `adhoc` for humans, `worker:<role>` for spawned agents, else the class. */
declare function sessionRole(classification: SessionClassification, worker: WorkerFacts): string;

declare const LIST_PRICE_CAVEAT = "List prices, not a bill: the accounts behind these sessions may run on subscription plans. Rankings hold; the absolute figure is not what you paid.";
/** The same report as plain-text tables, one section per report field, caveat and footer last. */
declare function renderCostReportText(report: CostReport): string;
/** The report's sections a caller may render alone, keyed by the field each one shows. */
declare const COST_REPORT_SECTIONS: {
    readonly byRole: (report: CostReport) => string;
    readonly byAction: (report: CostReport) => string;
    readonly mechanicalShare: (report: CostReport) => string;
    readonly byWakeCause: (report: CostReport) => string;
    readonly wakeEpisodes: (report: CostReport) => string;
    readonly wakePairs: (report: CostReport) => string;
    readonly handoff: (report: CostReport) => string;
    readonly teleports: (report: CostReport) => string;
    readonly reviewers: (report: CostReport) => string;
};
type CostReportSection = keyof typeof COST_REPORT_SECTIONS;
/** Some sections of the report under its header, with the caveat and footer last as in the full text. */
declare function renderCostReportSections(report: CostReport, sections: readonly CostReportSection[]): string;

/** What the previous request in the same chain did last, before the gap that forced a rebuild. */
declare const GAP_CAUSES: readonly ["ci-wait", "other-bash", "end-of-turn"];
type GapCause = (typeof GAP_CAUSES)[number];

/** Gap bands past a 5-minute TTL: the next request finds the cache gone. */
declare const REBUILD_GAP_BANDS: readonly string[];
/** One request as the TTL what-if needs it. */
interface TtlRequestRow {
    sessionId: string;
    /** Sidechain requests run in their own cache chain, apart from the main one. */
    isSidechain: boolean;
    role: string;
    profile: string;
    model: string;
    ts: string;
    cacheReadTokens: number;
    cacheWrite1hTokens: number;
    cacheWrite5mTokens: number;
    /** Milliseconds since the session's previous request; null for its first. */
    gapMs: number | null;
    /** The previous request's last action in the same chain; absent reads as `end-of-turn`. */
    previousAction?: GapCause;
}
declare const bucketSchema: z.ZodObject<{
    fiveMinuteLoses: z.ZodBoolean;
    noCacheCheaper: z.ZodBoolean;
    sessions: z.ZodNumber;
    requests: z.ZodNumber;
    write1hTokens: z.ZodNumber;
    repriceSavingUsd: z.ZodNumber;
    rebuilds: z.ZodNumber;
    rebuildTokens: z.ZodNumber;
    rebuildCostUsd: z.ZodNumber;
    netSavingUsd: z.ZodNumber;
    netPerSessionUsd: z.ZodNumber;
    noCacheNetUsd: z.ZodNumber;
    reverseReverts: z.ZodNumber;
    reverseTokens: z.ZodNumber;
    reverseSavingUsd: z.ZodNumber;
    reversePremiumUsd: z.ZodNumber;
    reverseNetUsd: z.ZodNumber;
    key: z.ZodString;
}, z.core.$strip>;
declare const cacheTtlWhatIfSchema: z.ZodObject<{
    window: z.ZodOptional<z.ZodObject<{
        since: z.ZodNullable<z.ZodString>;
        until: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>>;
    priceTableVersion: z.ZodNumber;
    rebuildGapBands: z.ZodArray<z.ZodString>;
    totals: z.ZodObject<{
        sessions: z.ZodNumber;
        requests: z.ZodNumber;
        write1hTokens: z.ZodNumber;
        repriceSavingUsd: z.ZodNumber;
        rebuilds: z.ZodNumber;
        rebuildTokens: z.ZodNumber;
        rebuildCostUsd: z.ZodNumber;
        netSavingUsd: z.ZodNumber;
        netPerSessionUsd: z.ZodNumber;
        noCacheNetUsd: z.ZodNumber;
        reverseReverts: z.ZodNumber;
        reverseTokens: z.ZodNumber;
        reverseSavingUsd: z.ZodNumber;
        reversePremiumUsd: z.ZodNumber;
        reverseNetUsd: z.ZodNumber;
    }, z.core.$strip>;
    unpricedRequests: z.ZodNumber;
    byRole: z.ZodArray<z.ZodObject<{
        fiveMinuteLoses: z.ZodBoolean;
        noCacheCheaper: z.ZodBoolean;
        sessions: z.ZodNumber;
        requests: z.ZodNumber;
        write1hTokens: z.ZodNumber;
        repriceSavingUsd: z.ZodNumber;
        rebuilds: z.ZodNumber;
        rebuildTokens: z.ZodNumber;
        rebuildCostUsd: z.ZodNumber;
        netSavingUsd: z.ZodNumber;
        netPerSessionUsd: z.ZodNumber;
        noCacheNetUsd: z.ZodNumber;
        reverseReverts: z.ZodNumber;
        reverseTokens: z.ZodNumber;
        reverseSavingUsd: z.ZodNumber;
        reversePremiumUsd: z.ZodNumber;
        reverseNetUsd: z.ZodNumber;
        key: z.ZodString;
    }, z.core.$strip>>;
    byProfile: z.ZodArray<z.ZodObject<{
        fiveMinuteLoses: z.ZodBoolean;
        noCacheCheaper: z.ZodBoolean;
        sessions: z.ZodNumber;
        requests: z.ZodNumber;
        write1hTokens: z.ZodNumber;
        repriceSavingUsd: z.ZodNumber;
        rebuilds: z.ZodNumber;
        rebuildTokens: z.ZodNumber;
        rebuildCostUsd: z.ZodNumber;
        netSavingUsd: z.ZodNumber;
        netPerSessionUsd: z.ZodNumber;
        noCacheNetUsd: z.ZodNumber;
        reverseReverts: z.ZodNumber;
        reverseTokens: z.ZodNumber;
        reverseSavingUsd: z.ZodNumber;
        reversePremiumUsd: z.ZodNumber;
        reverseNetUsd: z.ZodNumber;
        key: z.ZodString;
    }, z.core.$strip>>;
    lossRoles: z.ZodArray<z.ZodString>;
    byGapCause: z.ZodArray<z.ZodObject<{
        cause: z.ZodEnum<{
            "ci-wait": "ci-wait";
            "end-of-turn": "end-of-turn";
            "other-bash": "other-bash";
        }>;
        rebuilds: z.ZodNumber;
        rebuildTokens: z.ZodNumber;
        rebuildCostUsd: z.ZodNumber;
    }, z.core.$strip>>;
}, z.core.$strip>;
type CacheTtlWhatIf = z.infer<typeof cacheTtlWhatIfSchema>;
type CacheTtlBucket = z.infer<typeof bucketSchema>;
/** Q3: what each role and profile would have paid with `CLAUDE_CODE_PROMPT_CACHE_TTL=5m` instead of 1h. */
declare function cacheTtlWhatIf(rows: readonly TtlRequestRow[], prices?: readonly PriceRow[]): CacheTtlWhatIf;
/** Reads the graph and never writes it; roles are the cost report's. */
declare function cacheTtlReport(db: Db, options?: CostReportOptions, prices?: readonly PriceRow[]): CacheTtlWhatIf;
declare function readTtlRows(db: Db, window: ReportWindow): TtlRequestRow[];
/** One table per dimension; a role or profile 5m would cost money is marked `loss`. */
declare function renderCacheTtlText(whatIf: CacheTtlWhatIf): string;

/** One reviewer verdict message, as agent-chat's events table records it. */
interface VerdictRecord {
    eventId: number;
    at: string;
    /** The seat the verdict was sent to. */
    seat: string;
    reviewer: string;
    verdict: string;
    repo: string;
    pr: number;
    head: string;
}
/** A PR as GitHub REST reports it at the time of the run. */
interface PullState {
    repo: string;
    pr: number;
    state: "open" | "closed";
    mergedAt: string | null;
    headSha: string;
}
type ParsedVerdict = Pick<VerdictRecord, "verdict" | "repo" | "pr" | "head">;
/** Reads a reviewer message with session-read's gate parser; null when the merge gate would refuse it (short head, URL-form PR, a second block). */
declare function parseVerdict(body: string): ParsedVerdict | null;
type MergeStatus = "merged" | "open" | "stale-head" | "closed" | "unknown";
/**
 * A PR holding at least one MERGE verdict, resolved against its GitHub state at `asOf`.
 * `verdict` is the first MERGE verdict at the PR's final head; null when no verdict names that head.
 * `minutes` is verdict to merge for merged PRs and verdict to `asOf` (a censored age) for open ones.
 */
type MergeOutcome = {
    repo: string;
    pr: number;
} & ({
    status: "merged";
    verdict: VerdictRecord;
    minutes: number;
} | {
    status: "open";
    verdict: VerdictRecord;
    minutes: number;
} | {
    status: "closed";
    verdict: VerdictRecord;
    minutes: null;
} | {
    status: Extract<MergeStatus, "closed" | "stale-head" | "unknown">;
    verdict: null;
    minutes: null;
});
declare function mergeOutcomes(verdicts: readonly VerdictRecord[], pulls: readonly PullState[], asOf: string): MergeOutcome[];
declare function prKey(row: {
    repo: string;
    pr: number;
}): string;
declare const latencyStatsSchema: z.ZodObject<{
    merged: z.ZodNumber;
    medianMin: z.ZodNullable<z.ZodNumber>;
    meanMin: z.ZodNullable<z.ZodNumber>;
    p90Min: z.ZodNullable<z.ZodNumber>;
    maxMin: z.ZodNullable<z.ZodNumber>;
    censored: z.ZodNumber;
    oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
    censoredPrMinutes: z.ZodNumber;
    medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
}, z.core.$strip>;
type LatencyStats = z.infer<typeof latencyStatsSchema>;
declare function latencyStats(outcomes: readonly MergeOutcome[]): LatencyStats;

/** One action the auto-mode classifier refused, read from a seat's transcript. */
interface DenialRecord {
    seat: string;
    at: string;
    /** The classifier's bracketed reason, such as "Merge Without Review". */
    reason: string;
    /** What the refused call was doing, from its tool input; the reason label alone is loose. */
    action: string;
    tool: string;
    /** The refused call's id; a forked or resumed transcript repeats it, so it is counted once. */
    toolUseId?: string;
}
/** Classifies a refused call by what it did; MCP tools keep their own short name. */
declare function classifyDeniedAction(tool: string, input: unknown): string;
/** Scans transcript JSONL for classifier refusals and joins each to the tool call it refused. */
declare function parseDenials(lines: Iterable<string>, seat: string): DenialRecord[];
/** One denial per refused call; a record without a tool_use_id cannot be matched and is kept. */
declare function dedupeDenials(denials: readonly DenialRecord[]): DenialRecord[];

/** A seat journal line that states its implementer slot count, and why it did not fill a free slot. */
interface SlotTick {
    seat: string;
    at: string;
    used: number;
    cap: number;
    reason: string;
    /** The journal line number, so a row can be checked against its source. */
    line: number;
}
interface SeatJournal {
    ticks: SlotTick[];
    /** The journal's last timestamped line; the final tick holds until then. */
    lastAt: string | null;
}
declare const UNSTATED_REASON = "unstated";
/** A tick's count holds at most this long, so a dark seat is not read as an hour of idle slots. */
declare const TICK_HOLD_MAX_MIN = 60;
/**
 * Reads `HH:MM[:SS] ...` journal lines for the date the journal covers.
 * `utcOffsetMin` is the journal clock's offset east of UTC, such as -360 for UTC-6.
 */
declare function parseSeatJournal(text: string, seat: string, date: string, utcOffsetMin: number): SeatJournal;
interface IdleSlotRow {
    seat: string;
    reason: string;
    slotMinutes: number;
    ticks: number;
    /** Journal line numbers of the ticks counted here. */
    lines: number[];
}
/** Free implementer slots times the minutes each tick's count held, clipped to the window. */
declare function idleSlotMinutes(journals: readonly SeatJournal[], window: {
    since?: string;
    until?: string;
}): IdleSlotRow[];

/** Where each section's numbers come from: the command that re-reads them and the field it reads. */
declare const BLOCKED_FLOW_SOURCES: {
    readonly verdicts: {
        readonly command: string;
        readonly field: "events.ts, events.target, events.actor (reviewer), events.body lines Verdict:, PR:, Head:";
    };
    readonly pulls: {
        readonly command: "gh api repos/<owner>/<repo>/pulls/<n>";
        readonly field: ".state, .merged_at, .head.sha";
    };
    readonly denials: {
        readonly command: "grep 'auto mode classifier. Reason: \\[' <seat transcript>.jsonl";
        readonly field: "tool_result.content Reason: [<class>], joined to tool_use.input by tool_use_id";
    };
    readonly journals: {
        readonly command: "grep -nE 'impl [0-9]+/[0-9]+' <seat journal>.md";
        readonly field: "impl <used>/<cap>, No dispatch: <reason>";
    };
};
type BlockedFlowSource = keyof typeof BLOCKED_FLOW_SOURCES;
interface BlockedFlowInput {
    verdicts: readonly VerdictRecord[];
    /** Verdict messages the caller could not read with `parseVerdict`, already scoped to the window and seats. */
    unparsedVerdicts?: number;
    pulls: readonly PullState[];
    denials: readonly DenialRecord[];
    journals: readonly SeatJournal[];
    /** Waits are measured to here; a PR merged later counts as open. */
    asOf: string;
    window?: {
        since?: string;
        until?: string;
    };
    /** Splits verdict-to-merge by verdict time, such as the moment a seat was granted merge authority. */
    splitAt?: string;
    /** Keeps only verdicts sent to, and denials and journals of, these seats. */
    seats?: readonly string[];
}
declare const latencyRowSchema: z.ZodObject<{
    repo: z.ZodString;
    prs: z.ZodNumber;
    staleHead: z.ZodNumber;
    closed: z.ZodNumber;
    unknown: z.ZodNumber;
    all: z.ZodObject<{
        merged: z.ZodNumber;
        medianMin: z.ZodNullable<z.ZodNumber>;
        meanMin: z.ZodNullable<z.ZodNumber>;
        p90Min: z.ZodNullable<z.ZodNumber>;
        maxMin: z.ZodNullable<z.ZodNumber>;
        censored: z.ZodNumber;
        oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
        censoredPrMinutes: z.ZodNumber;
        medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>;
    before: z.ZodOptional<z.ZodObject<{
        merged: z.ZodNumber;
        medianMin: z.ZodNullable<z.ZodNumber>;
        meanMin: z.ZodNullable<z.ZodNumber>;
        p90Min: z.ZodNullable<z.ZodNumber>;
        maxMin: z.ZodNullable<z.ZodNumber>;
        censored: z.ZodNumber;
        oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
        censoredPrMinutes: z.ZodNumber;
        medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    after: z.ZodOptional<z.ZodObject<{
        merged: z.ZodNumber;
        medianMin: z.ZodNullable<z.ZodNumber>;
        meanMin: z.ZodNullable<z.ZodNumber>;
        p90Min: z.ZodNullable<z.ZodNumber>;
        maxMin: z.ZodNullable<z.ZodNumber>;
        censored: z.ZodNumber;
        oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
        censoredPrMinutes: z.ZodNumber;
        medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
}, z.core.$strip>;
declare const blockedFlowSchema: z.ZodObject<{
    asOf: z.ZodString;
    window: z.ZodObject<{
        since: z.ZodOptional<z.ZodString>;
        until: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    splitAt: z.ZodOptional<z.ZodString>;
    sources: z.ZodRecord<z.ZodEnum<{
        denials: "denials";
        journals: "journals";
        pulls: "pulls";
        verdicts: "verdicts";
    }>, z.ZodObject<{
        command: z.ZodString;
        field: z.ZodString;
    }, z.core.$strip>>;
    verdictToMerge: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            denials: "denials";
            journals: "journals";
            pulls: "pulls";
            verdicts: "verdicts";
        }>>;
        rows: z.ZodArray<z.ZodObject<{
            repo: z.ZodString;
            prs: z.ZodNumber;
            staleHead: z.ZodNumber;
            closed: z.ZodNumber;
            unknown: z.ZodNumber;
            all: z.ZodObject<{
                merged: z.ZodNumber;
                medianMin: z.ZodNullable<z.ZodNumber>;
                meanMin: z.ZodNullable<z.ZodNumber>;
                p90Min: z.ZodNullable<z.ZodNumber>;
                maxMin: z.ZodNullable<z.ZodNumber>;
                censored: z.ZodNumber;
                oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
                censoredPrMinutes: z.ZodNumber;
                medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strip>;
            before: z.ZodOptional<z.ZodObject<{
                merged: z.ZodNumber;
                medianMin: z.ZodNullable<z.ZodNumber>;
                meanMin: z.ZodNullable<z.ZodNumber>;
                p90Min: z.ZodNullable<z.ZodNumber>;
                maxMin: z.ZodNullable<z.ZodNumber>;
                censored: z.ZodNumber;
                oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
                censoredPrMinutes: z.ZodNumber;
                medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strip>>;
            after: z.ZodOptional<z.ZodObject<{
                merged: z.ZodNumber;
                medianMin: z.ZodNullable<z.ZodNumber>;
                meanMin: z.ZodNullable<z.ZodNumber>;
                p90Min: z.ZodNullable<z.ZodNumber>;
                maxMin: z.ZodNullable<z.ZodNumber>;
                censored: z.ZodNumber;
                oldestCensoredMin: z.ZodNullable<z.ZodNumber>;
                censoredPrMinutes: z.ZodNumber;
                medianWithCensoredMin: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    refusedVerdicts: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            denials: "denials";
            journals: "journals";
            pulls: "pulls";
            verdicts: "verdicts";
        }>>;
        count: z.ZodNumber;
    }, z.core.$strip>;
    openHoldingMerge: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            denials: "denials";
            journals: "journals";
            pulls: "pulls";
            verdicts: "verdicts";
        }>>;
        prMinutes: z.ZodNumber;
        rows: z.ZodArray<z.ZodObject<{
            repo: z.ZodString;
            pr: z.ZodNumber;
            head: z.ZodString;
            seat: z.ZodString;
            verdictAt: z.ZodString;
            ageMin: z.ZodNumber;
            eventId: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    denials: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            denials: "denials";
            journals: "journals";
            pulls: "pulls";
            verdicts: "verdicts";
        }>>;
        total: z.ZodNumber;
        rows: z.ZodArray<z.ZodObject<{
            reason: z.ZodString;
            action: z.ZodString;
            seat: z.ZodString;
            count: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    idleSlots: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            denials: "denials";
            journals: "journals";
            pulls: "pulls";
            verdicts: "verdicts";
        }>>;
        holdMaxMin: z.ZodNumber;
        total: z.ZodNumber;
        rows: z.ZodArray<z.ZodObject<{
            seat: z.ZodString;
            reason: z.ZodString;
            slotMinutes: z.ZodNumber;
            ticks: z.ZodNumber;
            lines: z.ZodArray<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
}, z.core.$strip>;
type BlockedFlowReport = z.infer<typeof blockedFlowSchema>;
type LatencyRow = z.infer<typeof latencyRowSchema>;
declare const ALL_REPOS = "all";
/** Per repo: verdict-to-merge waits, PRs still holding MERGE, classifier denials and idle implementer slots. */
declare function blockedFlowReport(input: BlockedFlowInput): BlockedFlowReport;
/** Each table's title names the JSON field its numbers come from; the sources close the report. */
declare function renderBlockedFlowText(report: BlockedFlowReport): string;

/** One agent-chat broker.log entry and the 1-based line it came from, so each finding can cite it. */
interface BrokerEntry {
    line: number;
    ts: string;
    event: string;
    fields: Record<string, unknown>;
}
/** Broker log lines to entries; a line that is not a JSON object with `ts` and `event` is skipped but still counted. */
declare function parseBrokerLog(lines: Iterable<string>): BrokerEntry[];

/**
 * How a route missed a recipient: `failed` is a `delivered:false` the broker dropped, `partial` reached
 * others but not this name, and `queued` is a `delivered:false` the broker kept for later delivery.
 */
type RouteMissKind = "failed" | "partial" | "queued";
/** One recipient a routed message did not reach when it was sent. */
interface RouteMiss {
    line: number;
    at: string;
    recipient: string;
    from: string;
    kind: string;
    miss: RouteMissKind;
}
interface RouteFailureRow {
    recipient: string;
    failed: number;
    partial: number;
    queued: number;
    first: string;
    last: string;
    lines: number[];
}
/** Each recipient named in `to` that a route did not reach. */
declare function routeMisses(entries: readonly BrokerEntry[]): RouteMiss[];
/** Misses grouped by recipient, most first. */
declare function routeFailureRows(misses: readonly RouteMiss[]): RouteFailureRow[];
declare function countMisses(misses: readonly RouteMiss[]): Record<RouteMissKind, number>;

/** A seat off the broker for longer than this is dark; a teleport hand-off takes seconds. */
declare const DARK_MIN = 5;
/** A name deregistered from the broker until it registered again, or until asOf if it never did, without exiting in between. */
interface DarkGap {
    seat: string;
    from: string;
    to: string | null;
    minutes: number;
    /** A teleport of this name started after its last registration and before the gap closed. */
    teleport: boolean;
    /** Routes to the seat during the gap logged `delivered:false` and dropped. */
    failedRoutes: number;
    /** Routes during the gap that reached other recipients but not the seat. */
    partialRoutes: number;
    /** Routes the broker held or queued in the seat's inbox for delivery when it returned. */
    queuedRoutes: number;
    /** The deregistered and registered lines, then any teleport lines. */
    lines: number[];
    routeLines: number[];
}
/** Gaps longer than DARK_MIN, skipping a clean exit and later resume; one still open at asOf counts only if a route missed the seat in it. */
declare function darkGaps(entries: readonly BrokerEntry[], misses: readonly RouteMiss[], asOf: string): DarkGap[];

/** An `agent_spawned` row of agent-chat's events table: the agent id and the profile it ran under. */
interface SpawnRecord {
    eventId: number;
    agentId: string;
    name: string;
    profile: string | null;
}
/** An agent the broker saw exit without reporting to its spawner. */
interface UnreportedExit {
    at: string;
    line: number;
    agentId: string;
    name: string;
    spawner: string;
    lastAction: string;
    /** The `agent_spawned` row the profile came from, or null when none matched the agent id. */
    spawnEventId: number | null;
}
interface UnreportedExitRow {
    profile: string;
    count: number;
    exits: UnreportedExit[];
}
declare const UNKNOWN_PROFILE = "unknown";
/** Broker `unreported-exit` lines grouped by the profile the agent was spawned with, most first. */
declare function unreportedExitRows(entries: readonly BrokerEntry[], spawns: readonly SpawnRecord[]): UnreportedExitRow[];

/** A prompt this old with nothing after it from the agent is a hang, not a pause for the owner. */
declare const PROMPT_STALE_MIN = 10;
/** The newest events-table row an actor wrote before asOf. */
interface LastEventRecord {
    eventId: number;
    at: string;
    actor: string;
    kind: string;
    /** `meta.tool_name` of an approval request. */
    tool: string | null;
    /** A `resolution` row whose `ref` is this request's msg_id, written before asOf. */
    resolutionEventId: number | null;
    /** An `agent_exited` or `agent_retired` row for this actor after the request and before asOf. */
    endEventId: number | null;
}
interface StalePromptRow {
    agent: string;
    at: string;
    ageMin: number;
    tool: string | null;
    eventId: number;
    resolutionEventId: number | null;
}
/** Live agents whose last event is an approval request older than PROMPT_STALE_MIN, oldest first; resolved ones included. */
declare function stalePromptRows(lastEvents: readonly LastEventRecord[], broker: readonly BrokerEntry[], asOf: string): StalePromptRow[];

/** Where each section's findings come from: the command that re-reads them and the field it reads. */
declare const LIVENESS_SOURCES: {
    readonly registrations: {
        readonly command: "grep -nE '\"event\":\"(broker_started|registered|deregistered|agent_exited|teleport_started|teleport_completed|teleport_failed|teleport_aborted)\"' <broker.log>";
        readonly field: "ts, event, name; cited as broker.log line numbers; a gap with a clean agent_exited (code 0, not inferred) and no teleport is a resume; a prompt before the last broker_started from an agent never registered after it is skipped";
    };
    readonly routes: {
        readonly command: "grep -n '\"event\":\"route\"' <broker.log>";
        readonly field: "to, delivered, recipients";
    };
    readonly exits: {
        readonly command: "grep -n '\"event\":\"unreported-exit\"' <broker.log>";
        readonly field: "agentId, name, spawner, lastAction";
    };
    readonly spawns: {
        readonly command: string;
        readonly field: "events.msg_id (agent id), events.target (name), events.meta.profile";
    };
    readonly prompts: {
        readonly command: string;
        readonly field: "events.ts, events.actor, events.meta.tool_name; a resolution row's events.ref; skipped after the actor's agent_exited or agent_retired (endEventId)";
    };
};
type LivenessSource = keyof typeof LIVENESS_SOURCES;
interface LivenessInput {
    broker: readonly BrokerEntry[];
    spawns: readonly SpawnRecord[];
    lastEvents: readonly LastEventRecord[];
    /** Gaps still open and prompt ages are measured to here; later entries are ignored. */
    asOf: string;
    /** A finding is kept when it starts inside the window; a prompt from a live agent still unanswered at asOf is kept however old. */
    window?: {
        since?: string;
        until?: string;
    };
    /** Keeps only findings about these names: the dark seat, route recipient, exiting agent or its spawner, prompting agent. */
    seats?: readonly string[];
}
declare const livenessSchema: z.ZodObject<{
    asOf: z.ZodString;
    window: z.ZodObject<{
        since: z.ZodOptional<z.ZodString>;
        until: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    thresholds: z.ZodObject<{
        darkMin: z.ZodNumber;
        promptStaleMin: z.ZodNumber;
    }, z.core.$strip>;
    sources: z.ZodRecord<z.ZodEnum<{
        exits: "exits";
        prompts: "prompts";
        registrations: "registrations";
        routes: "routes";
        spawns: "spawns";
    }>, z.ZodObject<{
        command: z.ZodString;
        field: z.ZodString;
    }, z.core.$strip>>;
    darkSeats: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            exits: "exits";
            prompts: "prompts";
            registrations: "registrations";
            routes: "routes";
            spawns: "spawns";
        }>>;
        withTeleport: z.ZodNumber;
        withoutTeleport: z.ZodNumber;
        rows: z.ZodArray<z.ZodObject<{
            seat: z.ZodString;
            from: z.ZodString;
            to: z.ZodNullable<z.ZodString>;
            minutes: z.ZodNumber;
            teleport: z.ZodBoolean;
            failedRoutes: z.ZodNumber;
            partialRoutes: z.ZodNumber;
            queuedRoutes: z.ZodNumber;
            lines: z.ZodArray<z.ZodNumber>;
            routeLines: z.ZodArray<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    routeFailures: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            exits: "exits";
            prompts: "prompts";
            registrations: "registrations";
            routes: "routes";
            spawns: "spawns";
        }>>;
        failed: z.ZodNumber;
        partial: z.ZodNumber;
        queued: z.ZodNumber;
        rows: z.ZodArray<z.ZodObject<{
            recipient: z.ZodString;
            failed: z.ZodNumber;
            partial: z.ZodNumber;
            queued: z.ZodNumber;
            first: z.ZodString;
            last: z.ZodString;
            lines: z.ZodArray<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    unreportedExits: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            exits: "exits";
            prompts: "prompts";
            registrations: "registrations";
            routes: "routes";
            spawns: "spawns";
        }>>;
        total: z.ZodNumber;
        rows: z.ZodArray<z.ZodObject<{
            profile: z.ZodString;
            count: z.ZodNumber;
            exits: z.ZodArray<z.ZodObject<{
                at: z.ZodString;
                line: z.ZodNumber;
                agentId: z.ZodString;
                name: z.ZodString;
                spawner: z.ZodString;
                lastAction: z.ZodString;
                spawnEventId: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    stalePrompts: z.ZodObject<{
        cites: z.ZodArray<z.ZodEnum<{
            exits: "exits";
            prompts: "prompts";
            registrations: "registrations";
            routes: "routes";
            spawns: "spawns";
        }>>;
        rows: z.ZodArray<z.ZodObject<{
            agent: z.ZodString;
            at: z.ZodString;
            ageMin: z.ZodNumber;
            tool: z.ZodNullable<z.ZodString>;
            eventId: z.ZodNumber;
            resolutionEventId: z.ZodNullable<z.ZodNumber>;
        }, z.core.$strip>>;
        resolvedRows: z.ZodArray<z.ZodObject<{
            agent: z.ZodString;
            at: z.ZodString;
            ageMin: z.ZodNumber;
            tool: z.ZodNullable<z.ZodString>;
            eventId: z.ZodNumber;
            resolutionEventId: z.ZodNullable<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
}, z.core.$strip>;
type LivenessReport = z.infer<typeof livenessSchema>;
/** Seats dark past DARK_MIN, routes that missed their recipient, unreported exits and agents stuck on a prompt. */
declare function livenessReport(input: LivenessInput): LivenessReport;
/** Each table's title names the JSON field its rows come from; the sources close the report. */
declare function renderLivenessText(report: LivenessReport): string;

/** agent-chat's events table as these readers expect it, from agent-chat's src/broker/event-log.ts; a fixture creates it with this. */
declare const EVENTS_TABLE_DDL = "CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,\n  target TEXT, msg_id TEXT, ref TEXT, body TEXT, meta TEXT)";
/** A runnable sqlite3 command for `sql`, binding each `@name` parameter to an epoch-millisecond placeholder through `.parameter set`. */
declare function eventsDbCommand(sql: string): string;
declare const VERDICTS_SQL = "SELECT id, ts, actor, target, body FROM events WHERE kind = 'message' AND body LIKE 'Verdict:%' AND ts >= @since AND ts < @until ORDER BY id";
/** Verdict messages, and how many `Verdict:` messages parseVerdict refused; window bounds are ISO and inclusive-exclusive, and `seats` limits the refused count to verdicts sent to those seats. */
declare function readVerdicts(db: Db, window: {
    since?: string;
    until?: string;
}, seats?: readonly string[]): {
    verdicts: VerdictRecord[];
    unparsed: number;
};
declare const SPAWNS_SQL: string;
/** Each `agent_spawned` row's agent id, name and profile. */
declare function readSpawns(db: Db): SpawnRecord[];
declare const LAST_PROMPTS_SQL: string;
/** Each actor's newest event before asOf other than a resolution, kept only where it is an approval request, with any resolution of it and any later exit or retirement. */
declare function readLastPrompts(db: Db, asOf: string): LastEventRecord[];
/** A seat's handoff as agent-chat stores it: `actor` is the name the successor keeps, `ref` the outgoing agent id, `meta.successor` the incoming one. */
interface HandoffRecord {
    eventId: number;
    at: string;
    seat: string;
    predecessorId: string;
    successorId: string | null;
    /** The predecessor stood down afterwards; an uncommitted handoff is a teleport that was aborted. */
    committed: boolean;
}
declare const HANDOFFS_SQL: string;
/**
 * `agent_handoff` rows at or after `since` (ISO), oldest first. To resolve seat generations, omit
 * `since`: the generation live at a window's start began with a handoff written before it.
 */
declare function readHandoffs(db: Db, since?: string): HandoffRecord[];
/** A worker's report to its coordinator, with the worker's last spawn before it, when the log has one. */
interface WorkerReportRecord {
    eventId: number;
    at: string;
    agent: string;
    coordinator: string;
    spawnedAt: string | null;
    body: string;
}
/** Messages that open with the return contract's `Status:` line, inside the inclusive-exclusive ISO window. */
declare function readWorkerReports(db: Db, window: {
    since: string;
    until: string;
}): WorkerReportRecord[];
/** A Claude session agent-chat started or resumed for a named agent; the session id names its transcript file. */
interface WorkerSessionRecord {
    agent: string;
    sessionId: string;
}
/**
 * Every worker session started or resumed before `until` (ISO), whichever window its transcript is
 * read for. A coordinator is left out, by its profile or by having spawned an agent itself: it idles
 * on its inbox by design, which is not friction.
 */
declare function readWorkerSessions(db: Db, until: string): WorkerSessionRecord[];
/** Messages each agent got in the window from the agent that last spawned it, the follow-ups Q6 classes. */
declare function readSpawnerMessages(db: Db, window: {
    since: string;
    until: string;
}): {
    agent: string;
    at: string;
    body: string;
}[];

/** `unreadable` is an error whose transcript line is gone or moved, so its text cannot be classed. */
declare const ERROR_CLASSES: readonly [...("classifier-denial" | "permission-denied" | "user-rejected" | "sleep-block" | "wrong-tool-name" | "hook-block" | "edit-not-read" | "edit-no-match" | "file-missing" | "gh-graphql-ratelimit" | "gh-secondary-ratelimit" | "gh-other" | "git-error" | "timeout" | "mcp-tool-error" | "agent-chat-refused" | "test-fail" | "lint-type" | "exit-code")[], "other", "unreadable"];
type ErrorClass = (typeof ERROR_CLASSES)[number];
/** Insights Q5's classifier for a tool result's text. */
declare function classifyError(text: string): ErrorClass;
interface Denial {
    kind: "classifier" | "permission" | "hook-deadline";
    /** The classifier's bracketed reason, when the text carries one. */
    reason?: string;
}
/** The one reading of Claude Code's refusal text: classifier denial, permission deny-list, or permission-hook deadline; null for any other text. */
declare function denialOf(text: string): Denial | null;

declare const FOLLOW_UP_CLASSES: readonly [...("brief-fix" | "poll" | "correction")[], "other"];
type FollowUpClass = (typeof FOLLOW_UP_CLASSES)[number];
/** Insights Q6's classifier for a spawner's message to its child. */
declare function classifyFollowUp(body: string): FollowUpClass;

/**
 * Friction lines in worker reports. `Friction:` is the return-contract field (CC-1660); until most
 * reports carry it, `Concerns:` and blocked lines stand in, labelled so the two never read as one.
 */
declare const FRICTION_SOURCES: readonly ["friction", "concerns", "blocked"];
type FrictionSource = (typeof FRICTION_SOURCES)[number];
declare const FRICTION_CLUSTERS: readonly ["denials", "ci-wait", "flaky-test", "missing-context", "broker-infra", "review-loop", "other", "scope-note"];
type FrictionCluster = (typeof FRICTION_CLUSTERS)[number];
interface FrictionLine {
    source: FrictionSource;
    text: string;
}
/** The report's `Friction:` lines when it has any, else its concerns and blocked lines; "none" counts as nothing said. */
declare function extractFriction(body: string): FrictionLine[];
/** The report's `Concerns:` items alone, whether or not it also has `Friction:` lines. */
declare const extractConcerns: (body: string) => FrictionLine[];
/** Lines that say something true but cost no time; they are counted, never ranked. */
declare const NON_FRICTION: ReadonlySet<FrictionCluster>;
declare function clusterOf(text: string): FrictionCluster;
/**
 * A `Concerns:` or blocked line is about the work unless it names a friction cause, so one that
 * names none is a scope note; only a line written as `Friction:` can land in `other`.
 */
declare function lineCluster(line: FrictionLine): FrictionCluster;

/**
 * Parses a spawned agent's final message under the return contract: the first line (`Status:` for workers,
 * `Verdict:` for reviewers), the `PR:`, `Head:`, `CI:` and `Plan:` lines, a closing `PARKED <msgId>` line and a
 * `Proposed tasks:` block. Anything the parser cannot read is `unknown`, never a guess at success.
 */
declare const REPORT_STATUSES: readonly ["DONE", "DONE_WITH_CONCERNS", "BLOCKED", "NEEDS_CONTEXT"];
type ReportStatus = (typeof REPORT_STATUSES)[number];
type Verdict = "APPROVE" | "CHANGES";
declare const CI_STATES: readonly ["fail", "pending", "pass", "none", "unknown"];
type CiState = (typeof CI_STATES)[number];
interface ContractReport {
    status: ReportStatus | "unknown";
    verdict?: Verdict;
    /** The message id of the `chat_ask` a parked worker filed. */
    parked?: string;
    pr?: string;
    /** The full or short sha on the report's `Head:` line. */
    head?: string;
    /** The `CI:` line and the `gh pr checks` paste under it, read worst first. */
    ci?: {
        state: CiState;
        text: string;
    };
    /** A planner's plan file, from its `Plan: <absolute path>` line. */
    plan?: string;
    /** The items of a `Proposed tasks:` block, absent when the report has none. */
    proposed?: ProposedItem[];
    /** Why the report is refused (decision 331): the first proposed item with no valid destination. */
    refused?: string;
    firstLine: string;
    text: string;
}
declare function parseReport(text: string): ContractReport;
/** The reasons a proposed task may be dropped without filing it (decision 331). */
declare const DROP_REASONS: readonly ["duplicate", "already-done", "out-of-scope", "superseded"];
type Destination = {
    kind: "filed";
    id: string;
} | {
    kind: "pending";
    reason: string;
} | {
    kind: "dropped";
    reason: string;
};
interface ProposedItem {
    text: string;
    /** Absent when the item has no `->` or an arrow to something that is not filed, pending or dropped. */
    destination?: Destination;
}

declare const LOG_SIGNAL_KINDS: readonly ["denial", "tool-error", "retry", "test-rerun", "wait", "follow-up"];
type LogSignalKind = (typeof LOG_SIGNAL_KINDS)[number];
/** One costly moment in a worker's own log; `hours` is the time it held the worker, not the session's length. */
interface LogSignal {
    cluster: FrictionCluster;
    kind: LogSignalKind;
    at: string;
    hours: number;
    detail: string;
}
/**
 * The window's friction in one worker transcript: denials and tool errors (Q5's classes), waits over
 * five minutes, and a Bash command run again with no edit since its last run (a test re-run is the
 * flaky-test signal; a repeated CI poll is a CI wait).
 */
declare function transcriptSignals(lines: readonly string[], window: {
    since: string;
    until: string;
}): LogSignal[];
/** A spawner's brief fix or correction to its worker (Q6's classes) says the brief lacked something. */
declare function followUpSignals(messages: readonly {
    at: string;
    body: string;
}[]): LogSignal[];

/** One archived row per report in the window, friction or not, so the day's denominator survives too. */
interface FrictionRow {
    eventId: number;
    at: string;
    agent: string;
    coordinator: string;
    spawnedAt: string | null;
    /** Spawn to report; null when the log has no spawn for the agent. */
    agentHours: number | null;
    lines: {
        source: FrictionSource;
        text: string;
        cluster: FrictionCluster;
    }[];
}
interface FrictionClusterRow {
    cluster: FrictionCluster;
    reports: number;
    /** Each agent counted once, at its longest spawn-to-report time in the cluster. */
    agentHours: number;
    agents: string[];
    sources: Partial<Record<FrictionSource, number>>;
    example: string;
}
/** The secondary side: what workers said about themselves. */
interface ReportSide {
    reports: number;
    /** Reports carrying the contract's `Friction:` field, the measure of CC-1660's adoption. */
    withFrictionField: number;
    /** Reports that said something through the fallback lines instead. */
    withFallback: number;
    /** Lines that were scope notes or design caveats: counted here, never ranked. */
    scopeNotes: number;
    clusters: FrictionClusterRow[];
}
/** The primary side: what the workers' own transcripts show. */
interface LogSide {
    agents: number;
    sessions: number;
    clusters: LogClusterRow[];
}
interface FrictionDailyReport {
    window: {
        since: string;
        until: string;
    };
    logs: LogSide;
    reports: ReportSide;
    agreement: Omit<AgreementSummary, "rows">;
    rows: FrictionRow[];
    agreementRows: AgreementSummary["rows"];
    agentLogs: AgentLog[];
}
/** Both sides of the day and how far they agree; the logs lead, since they are measured rather than recalled. */
declare function frictionDailyReport(input: {
    reports: readonly WorkerReportRecord[];
    logs: readonly AgentLog[];
    window: {
        since: string;
        until: string;
    };
}): FrictionDailyReport;

/** One agent's log-derived friction in the window, over every session of it that was read. */
interface AgentLog {
    agent: string;
    sessions: string[];
    signals: LogSignal[];
}
interface LogClusterRow {
    cluster: FrictionCluster;
    agents: number;
    signals: number;
    /** The time the signals held workers, summed. */
    agentHours: number;
    kinds: Partial<Record<LogSignalKind, number>>;
    examples: string[];
}
declare const AGREEMENTS: readonly ["yes", "partial", "no", "n/a"];
type Agreement = (typeof AGREEMENTS)[number];
/** Does the agent's own report name the cluster its log says cost it most? */
interface AgreementRow {
    agent: string;
    logTop: FrictionCluster | null;
    reported: FrictionCluster[];
    agreement: Agreement;
    logOnly: FrictionCluster[];
    reportOnly: FrictionCluster[];
}
interface AgreementSummary {
    yes: number;
    partial: number;
    no: number;
    /** Agents with a report whose log showed no friction, so there is nothing to agree with. */
    notApplicable: number;
    /** Clusters by how many agents had them only in their log, or only in their report. */
    logOnly: {
        cluster: FrictionCluster;
        agents: number;
    }[];
    reportOnly: {
        cluster: FrictionCluster;
        agents: number;
    }[];
    rows: AgreementRow[];
}

declare const FRICTION_ASKER = "friction-audit";
/** The log-derived top clusters, the primary ranking, by agent-hours. */
declare function renderLogTop(report: FrictionDailyReport, top?: number): string[];
/** The report-based top clusters, the secondary ranking, by reports. */
declare function renderReportTop(report: FrictionDailyReport, top?: number): string[];
declare function renderFrictionMarkdown(report: FrictionDailyReport, date: string): string;
/** The day's know-item; it blocks nothing, so it has no `unblocksNow`. */
declare function frictionDeposit(report: FrictionDailyReport, date: string, archive: string): {
    asker: string;
    kind: "know";
    door: "two-way";
    depositId: string;
    summary: string;
    context: string;
    keys: string[];
};
declare const frictionDepositId: (date: string) => string;

/** The broker logs this once a teleport's successor holds the name; a started, failed or aborted teleport ends nothing. */
declare const TELEPORT_COMPLETED_EVENT = "teleport_completed";
type GenerationEnd = "handoff" | "teleport" | "exit" | "open";
/** One agent process that held the seat's name, from its start to the record that ended it. */
interface SeatGeneration {
    /** 1-based position among the generations returned. */
    generation: number;
    agentId: string;
    agentName: string;
    /** Graph sessions the agent ran as, one per resume; empty when the graph has none, so the generation still shows. */
    sessionIds: string[];
    /** Null when no spawn line or predecessor handoff records it, e.g. before the broker log rotated. */
    start: string | null;
    end: string | null;
    endedBy: GenerationEnd;
}
interface SeatGenerationsInput {
    handoffs: readonly HandoffRecord[];
    broker: readonly BrokerEntry[];
    /** Agent id to the graph sessions it ran as, as `readAgentSessions` returns it. */
    agentSessions: ReadonlyMap<string, readonly string[]>;
    seat: string;
    /** Drop generations that ended before this ISO time; the one running at it is kept. */
    since?: string;
}
declare const seatGenerationsSchema: z.ZodArray<z.ZodObject<{
    generation: z.ZodNumber;
    agentId: z.ZodString;
    agentName: z.ZodString;
    sessionIds: z.ZodArray<z.ZodString>;
    start: z.ZodNullable<z.ZodString>;
    end: z.ZodNullable<z.ZodString>;
    endedBy: z.ZodEnum<{
        exit: "exit";
        handoff: "handoff";
        open: "open";
        teleport: "teleport";
    }>;
}, z.core.$strip>>;
/** The seat's generations in start order: committed handoffs, completed teleports and exits end one; spawns and handoffs start one. */
declare function seatGenerations(input: SeatGenerationsInput): SeatGeneration[];

type ChainLinkKind = "generation" | "predecessor";
/** One agent process in a session's chain. `kind` is how the walk back from the session reached it. */
interface ChainLink {
    agentName: string | null;
    agentId: string | null;
    sessionIds: string[];
    start: string | null;
    end: string | null;
    kind: ChainLinkKind;
}
type PredecessorChainInput = Omit<SeatGenerationsInput, "seat" | "since">;
/**
 * The session's agent and every agent before it, oldest first: the seat's earlier generations, then
 * the agent `session_origin.predecessor` names, then that agent's own generations, until no
 * predecessor is left or one names a seat already walked.
 */
declare function predecessorChain(db: Db, sessionId: string, input: PredecessorChainInput): ChainLink[];

interface SessionTimelineOptions {
    /** Idle time that counts as a gap. Defaults to `TIMELINE_GAP_MIN_MS`. */
    gapMinMs?: number;
    /** Cap on each message and compaction summary. Defaults to `TIMELINE_TEXT_CAP`. */
    maxTextChars?: number;
    /** Price rows for the cost series. Defaults to `PRICE_TABLE`. */
    prices?: readonly PriceRow[];
}
/** Storage-free fold for a streamed read: `add` each observation, then `result`, which returns a fresh copy each time. */
declare class SessionTimelineAccumulator {
    private readonly turns;
    private readonly tokens;
    private readonly gapMinMs;
    private conversation;
    private startMs;
    private endMs;
    constructor(options?: SessionTimelineOptions);
    add(observation: NormalizedSessionObservation): void;
    result(): SessionTimeline;
    private claim;
    /** A record with no usable timestamp takes the latest one seen, so it still lands in order. */
    private clock;
}
/** The read model behind every session view: turns, minute buckets, the token and cost series, and tool, file and error breakdowns. */
declare function buildSessionTimeline(observations: Iterable<NormalizedSessionObservation>, options?: SessionTimelineOptions): SessionTimeline;

interface ImplementerCoverage {
    sessions: number;
    withTasks: number;
    /** A live `linked` edge to a PR ref. */
    withPr: number;
    /** Task ids, a linked PR and a known `pr.state` together. */
    withTaskPrState: number;
    taskShare: number;
    prShare: number;
    outcomeShare: number;
}
interface ReviewerCoverage {
    sessions: number;
    /** At least one `pr_review` row whose `pr_ref` is resolved. */
    withResolvedReview: number;
    share: number;
}
interface LinkCoverage {
    window: ReportWindow;
    implementer: ImplementerCoverage;
    reviewer: ReviewerCoverage;
}
/** How many sessions active in the window carry the links retrieval needs: task, PR and outcome for implementers, a resolved review for reviewers. */
declare function linkCoverage(db: Db, window: ReportWindow): LinkCoverage;

declare const reviewFillSchema: z.ZodObject<{
    window: z.ZodObject<{
        since: z.ZodNullable<z.ZodString>;
        until: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>;
    unfilled: z.ZodNumber;
    unresolved: z.ZodNumber;
    rows: z.ZodArray<z.ZodObject<{
        band: z.ZodString;
        model: z.ZodString;
        verdicts: z.ZodNumber;
        changesRequested: z.ZodNumber;
        changesRate: z.ZodNullable<z.ZodNumber>;
        verdictErrors: z.ZodNumber;
        errorRate: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
}, z.core.$strip>;
type ReviewFillReport = z.infer<typeof reviewFillSchema>;
/** Review verdicts in the window by the reviewer's context fill when it issued them, and how often an approve was contradicted. */
declare function reviewFillReport(db: Db, window: ReportWindow): ReviewFillReport;

/** One dispatch of an agent to a task by a seat, in no product's log format; adapters build these. */
declare const assignmentSchema: z.ZodObject<{
    seat: z.ZodString;
    agent: z.ZodString;
    task: z.ZodNullable<z.ZodString>;
    kind: z.ZodNullable<z.ZodString>;
    initiative: z.ZodNullable<z.ZodString>;
    outcome: z.ZodNullable<z.ZodString>;
    value: z.ZodNullable<z.ZodString>;
    pr: z.ZodNullable<z.ZodString>;
    ts: z.ZodNullable<z.ZodString>;
}, z.core.$strip>;
type Assignment = z.infer<typeof assignmentSchema>;
/** The outcome words `costPerOutcome` counts when the caller names none; adapters normalise into these. */
declare const DEFAULT_MERGED_OUTCOMES: readonly string[];
declare const DEFAULT_DONE_OUTCOMES: readonly string[];
interface CostPerOutcomeOptions extends ReportWindow {
    /** Outcomes that count as merged; defaults to `["merged"]`. */
    mergedOutcomes?: readonly string[];
    /** Outcomes that count as done; defaults to `["done"]`. */
    doneOutcomes?: readonly string[];
}
declare const outcomeBucketSchema: z.ZodObject<{
    key: z.ZodString;
    assignments: z.ZodNumber;
    merged: z.ZodNumber;
    done: z.ZodNumber;
    costUsd: z.ZodNumber;
    usdPerMerged: z.ZodNullable<z.ZodNumber>;
    usdPerDone: z.ZodNullable<z.ZodNumber>;
    requests: z.ZodNumber;
    requestsPerFinished: z.ZodNullable<z.ZodNumber>;
}, z.core.$strip>;
declare const costPerOutcomeSchema: z.ZodObject<{
    window: z.ZodObject<{
        since: z.ZodNullable<z.ZodString>;
        until: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>;
    totals: z.ZodObject<{
        key: z.ZodString;
        assignments: z.ZodNumber;
        merged: z.ZodNumber;
        done: z.ZodNumber;
        costUsd: z.ZodNumber;
        usdPerMerged: z.ZodNullable<z.ZodNumber>;
        usdPerDone: z.ZodNullable<z.ZodNumber>;
        requests: z.ZodNumber;
        requestsPerFinished: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>;
    bySeat: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        assignments: z.ZodNumber;
        merged: z.ZodNumber;
        done: z.ZodNumber;
        costUsd: z.ZodNumber;
        usdPerMerged: z.ZodNullable<z.ZodNumber>;
        usdPerDone: z.ZodNullable<z.ZodNumber>;
        requests: z.ZodNumber;
        requestsPerFinished: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    byKind: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        assignments: z.ZodNumber;
        merged: z.ZodNumber;
        done: z.ZodNumber;
        costUsd: z.ZodNumber;
        usdPerMerged: z.ZodNullable<z.ZodNumber>;
        usdPerDone: z.ZodNullable<z.ZodNumber>;
        requests: z.ZodNumber;
        requestsPerFinished: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    byInitiative: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        assignments: z.ZodNumber;
        merged: z.ZodNumber;
        done: z.ZodNumber;
        costUsd: z.ZodNumber;
        usdPerMerged: z.ZodNullable<z.ZodNumber>;
        usdPerDone: z.ZodNullable<z.ZodNumber>;
        requests: z.ZodNumber;
        requestsPerFinished: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    byValue: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        assignments: z.ZodNumber;
        merged: z.ZodNumber;
        done: z.ZodNumber;
        costUsd: z.ZodNumber;
        usdPerMerged: z.ZodNullable<z.ZodNumber>;
        usdPerDone: z.ZodNullable<z.ZodNumber>;
        requests: z.ZodNumber;
        requestsPerFinished: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    seatCostUsd: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        costUsd: z.ZodNumber;
    }, z.core.$strip>>;
    joinSource: z.ZodObject<{
        agentName: z.ZodNumber;
        taskId: z.ZodNumber;
        seat: z.ZodNumber;
        none: z.ZodNumber;
    }, z.core.$strip>;
    unmatchedAgents: z.ZodArray<z.ZodString>;
}, z.core.$strip>;
type CostPerOutcomeReport = z.infer<typeof costPerOutcomeSchema>;
type OutcomeBucket = z.infer<typeof outcomeBucketSchema>;
/**
 * What each merged and done outcome cost, per seat, kind, initiative and value tag. An agent's
 * window spend is split evenly over its assignments, so a fix round does not cost it twice.
 */
declare function costPerOutcome(db: Db, assignments: readonly Assignment[], options: CostPerOutcomeOptions): CostPerOutcomeReport;
/** The report as plain-text tables: totals, the four groupings, seat spend, the join line and the caveat. */
declare function renderCostPerOutcomeText(report: CostPerOutcomeReport): string;

declare const DEFAULT_BOOT_REQUESTS = 30;
interface SuccessorReworkOptions {
    /** How many of the successor's first main-thread requests count as its boot. */
    bootRequests?: number;
}
declare const successorReworkSchema: z.ZodObject<{
    window: z.ZodObject<{
        since: z.ZodNullable<z.ZodString>;
        until: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>;
    bootRequests: z.ZodNumber;
    fileReadData: z.ZodBoolean;
    rows: z.ZodArray<z.ZodObject<{
        role: z.ZodString;
        pairs: z.ZodNumber;
        meanBootReads: z.ZodNumber;
        meanRereads: z.ZodNumber;
        rereadShare: z.ZodNullable<z.ZodNumber>;
        rereadCostUsd: z.ZodNumber;
    }, z.core.$strip>>;
}, z.core.$strip>;
type SuccessorReworkReport = z.infer<typeof successorReworkSchema>;
/**
 * Per role, how much of a successor's boot reading re-reads files its same-named predecessor already
 * read. A guardrail proxy for handoff quality, not a cost to minimise.
 */
declare function successorReworkReport(db: Db, window: ReportWindow, options?: SuccessorReworkOptions): SuccessorReworkReport;

interface RowsReport {
    rows: readonly unknown[];
}
type RowOf<R extends RowsReport> = R["rows"][number];
interface ComparisonSpec<R extends RowsReport> {
    key: (row: RowOf<R>) => string;
    /** False when a window's zeros mean "no data", so every delta is null. Default: the window has rows. */
    hasData?: (report: R) => boolean;
}
interface RowDelta<Row> {
    key: string;
    before: Row | null;
    after: Row | null;
    /** After minus before per numeric field name; null when either side is missing, null, or has no data. */
    delta: Record<string, number | null>;
}
interface WindowComparison<R extends RowsReport> {
    before: R;
    after: R;
    rows: RowDelta<RowOf<R>>[];
}
declare const REVIEW_FILL_COMPARISON: ComparisonSpec<ReviewFillReport>;
declare const SUCCESSOR_REWORK_COMPARISON: ComparisonSpec<SuccessorReworkReport>;
/** Runs one report over a before and an after window and pairs their rows by key, with per-field deltas. */
declare function compareWindows<R extends RowsReport>(run: (window: ReportWindow) => R, before: ReportWindow, after: ReportWindow, spec: ComparisonSpec<R>): WindowComparison<R>;

interface WindowedReport {
    window: ReportWindow;
    rows: readonly unknown[];
}
/** Review fill as one table per band and model; it has no dollars, so no price caveat. */
declare function renderReviewFillText(report: ReviewFillReport): string;
/** Successor rework per role, with the no-data warning when the graph holds no `file_read` signal. */
declare function renderSuccessorReworkText(report: SuccessorReworkReport): string;
/**
 * One row per key, each named column as `before → after (delta)`. A column whose name ends in
 * `Usd` prints in dollars and brings the price caveat; the rule stays report-agnostic.
 */
declare function renderWindowComparisonText<R extends WindowedReport>(comparison: WindowComparison<R>, columns: readonly string[]): string;

/** One merged PR's changed files as the gh backfill cached them; no diff text is kept. */
interface PrDiff {
    /** `pr:<owner/repo>#<n>`, the miner's spelling. */
    prRef: string;
    repo: string;
    pr: number;
    head: string;
    files: ChangedFile[];
    /** GitHub returned fewer files than the PR changed (its 3,000-file cap), so the line count is short. */
    truncated: boolean;
}
/** The review-panel features of every PR a task merged, taken together. Null means unknown, not zero. */
interface PrFeatures {
    prClass: ReviewClass | null;
    touches: PrTouch[] | null;
    changedLines: number | null;
}
/** What `prFeaturesFor` reads from a row. */
interface PrFeatureRow {
    prs: readonly {
        prRef: string;
        mergedAt: string | null;
    }[];
}
/** The inverse of session-read's `prRef`; undefined for any other spelling. */
declare function parsePrRef(ref: string): {
    repo: string;
    pr: number;
} | undefined;
/**
 * Classifies all of a task's merged PRs as one change, so the `large` threshold and touch order stay
 * review-panel's. `missing` is set when a merged PR has no cache entry: a partial diff would read short.
 */
declare function prFeaturesFor(row: PrFeatureRow, kind: string | null | undefined, diffs: ReadonlyMap<string, PrDiff>, rules?: ClassRules): PrFeatures & {
    missing: boolean;
};
/** Every merged PR ref in the miner index, sorted; `since` keeps those merged at or after it. */
declare function listMergedPrRefs(db: Db, since?: string): string[];

declare const STAGES: readonly ["queued", "ci", "review", "re-review", "hold", "land"];
type ShepherdStage = (typeof STAGES)[number];
type StageMinutes = Partial<Record<ShepherdStage, number>>;
type MergePath = "shepherd" | "outside";
/** One Shepherd run as `titan-factory shepherd stats --per-run --json` prints it. */
interface ShepherdRunRecord {
    runId: string;
    /** `<initiative>/<id>`, or null when the run was registered without a task. */
    task: string | null;
    /** `owner/name`, lowercase. */
    repo: string;
    pr: number | null;
    kind: string;
    status: string;
    startedAt: string;
    completedAt: string | null;
    stageMinutes: StageMinutes;
    /** Distinct heads the run awaited a verdict on, already deduped within the run. */
    reviewRounds: number;
    mergedAt: string | null;
    mergePath: MergePath | null;
}
/**
 * The Shepherd facts on a row. Null means unknown, not zero: no joined run, or a merge before
 * Shepherd's ledger began.
 */
interface ShepherdFacts {
    reviewRounds: number | null;
    stageMinutes: StageMinutes | null;
    /** First implementer request to the earliest merge. */
    serviceWallHours: number | null;
    mergePath: MergePath | null;
}

declare const DEFAULT_ACTIVE_CAP_MINUTES = 15;
type TaskActualsFlag = "no-impl-session" | "weak-link" | "multi-task" | "reopened" | "unpriced" | "unmapped-role" | "pr-diff-missing";
/** A done task as the caller read it from its task store. */
interface ActualsTask {
    id: string;
    initiative: string;
    /** An ISO datetime, or a date alone for tasks written before the store kept the time. */
    doneAt: string | null;
    /** The task's `kind:` tag, which `classifyPr` reads; absent or null classifies strict. */
    kind?: string | null;
}
interface TaskActualsOptions {
    /** Engineering initiatives to read. A task outside it never gets a row. */
    initiatives: readonly string[];
    /** The idle cap behind the headline hours; the 5 and 60 minute values always come alongside. */
    capMinutes?: number;
    /** Shepherd's per-run records; when passed, every row carries the Shepherd facts. */
    shepherdRuns?: readonly ShepherdRunRecord[];
    /** Where Shepherd's ledger begins; defaults to the earliest run. A row merged before it gets null Shepherd facts. */
    shepherdSince?: string;
    /** The gh backfill's changed files keyed by PR ref; when passed, every row carries the review-panel PR features. */
    prDiffs?: ReadonlyMap<string, PrDiff>;
    /** Review-panel's path tables for those features; defaults to `DEFAULT_CLASS_RULES`. */
    classRules?: ClassRules;
}
/** Agent-hours at three idle caps. */
interface CappedHours {
    capped: number;
    at5m: number;
    at60m: number;
}
interface TaskPr {
    prRef: string;
    mergedAt: string | null;
}
interface TaskActuals {
    taskId: string;
    initiative: string;
    doneAt: string;
    implAgentHours: CappedHours;
    reviewAgentHours: CappedHours;
    usd: number;
    implSessions: number;
    firstImplAt: string | null;
    lastImplAt: string | null;
    prs: TaskPr[];
    /** Largest main-thread context over the implementer sessions; null when they have no requests. */
    peakContext: number | null;
    /** Context of the first implementer request at or after the first status_report or pr_create; null when there is none. */
    contextAtFirstDeliverable: number | null;
    /** Task-linked sessions that count toward neither total: a profile that is not an implementer or reviewer. */
    unmappedSessions: number;
    flags: TaskActualsFlag[];
    reviewRounds?: ShepherdFacts["reviewRounds"];
    stageMinutes?: ShepherdFacts["stageMinutes"];
    serviceWallHours?: ShepherdFacts["serviceWallHours"];
    mergePath?: ShepherdFacts["mergePath"];
    prClass?: PrFeatures["prClass"];
    touches?: PrFeatures["touches"];
    changedLines?: PrFeatures["changedLines"];
}
/** One row per done task in the allowlist; a task no session links to still gets a row, flagged. */
declare function taskActuals(minerDb: Db, tasks: readonly ActualsTask[], options: TaskActualsOptions): TaskActuals[];

interface LedgerPr {
    prRef: string;
    state: string | null;
    mergedAt: string | null;
}
interface LedgerVerdict {
    prRef: string;
    verdict: string;
    ts: string;
}
/** One session that worked a task, with what it cost and the PRs and review verdicts it left. */
interface LedgerRow {
    sessionId: string;
    agentName: string | null;
    profile: string | null;
    /** First and last request time; null for a session with no request in the graph. */
    startedAt: string | null;
    endedAt: string | null;
    usd: number;
    /** True when any request used a model with no price row, so `usd` undercounts. */
    unpriced: boolean;
    prs: LedgerPr[];
    verdicts: LedgerVerdict[];
}
/** Every session linked to the task, open or done, with cost, PRs and review verdicts. */
declare function taskLedger(db: Db, taskId: string): LedgerRow[];
/** The initiative the graph's task node names; null when the graph has no such task. */
declare function readTaskInitiative(db: Db, taskId: string): string | null;

type EstimateBand = "0-1" | "2" | "3" | "4+" | "none";
/** Whether the profile that ran is the one the table wanted; `none` when the row records no pick. */
type RouteAgreement = "agree" | "differ" | "none";
interface RouteOutcomesOptions {
    /** Shepherd's per-run records, as `titan-factory shepherd stats --per-run --json` prints them. */
    shepherdRuns: readonly ShepherdRunRecord[];
    /** Only spawns at or after this ISO time count. */
    since?: string;
}
/**
 * One group of routed spawns. Lite gets the smaller slices, so groups split by prior and estimate band
 * and are never pooled: a comparison across priors would measure the slice sizes, not the tiers.
 */
interface RouteOutcomeGroup {
    table: string | null;
    mode: string | null;
    prior: string | null;
    estimateBand: EstimateBand;
    profile: string | null;
    source: string | null;
    agreement: RouteAgreement;
    /** The profile that ran against the shadow candidate table's pick. */
    candidateAgreement: RouteAgreement;
    spawns: number;
    prs: number;
    mergedPrs: number;
    /** Merged PRs whose first review passed, over merged PRs with a known review count; null when there are none. */
    cleanFirstPassPct: number | null;
    reviewRoundsPerPr: number | null;
    /** Spawns beyond the first on each PR, per PR. */
    fixSpawnsPerPr: number | null;
    implementerUsdPerMergedPr: number | null;
    /** Implementer spend plus the reviewers linked to the group's PRs. */
    allInUsdPerMergedPr: number | null;
}
declare function routeOutcomes(db: Db, options: RouteOutcomesOptions): RouteOutcomeGroup[];

/** A named seat and the top-level sessions it ran as; the caller identifies them, this module does not. */
interface SeatSessions {
    name: string;
    sessionIds: readonly string[];
}
interface SeatContextOptions {
    window: ReportWindow;
    sessions: readonly SeatSessions[];
}
interface SeatContextRow {
    name: string;
    /** Main-thread requests in the window, each copy of a request counted once. */
    requests: number;
    p50: number;
    p90: number;
    max: number;
    compactions: {
        auto: number;
        manual: number;
    };
}
declare const seatContextSchema: z.ZodArray<z.ZodObject<{
    name: z.ZodString;
    requests: z.ZodNumber;
    p50: z.ZodNumber;
    p90: z.ZodNumber;
    max: z.ZodNumber;
    compactions: z.ZodObject<{
        auto: z.ZodNumber;
        manual: z.ZodNumber;
    }, z.core.$strip>;
}, z.core.$strip>>;
/**
 * Context per call (input + cache read + cache write) for each seat over a window, with the
 * percentile taken as `v[floor(n * q)]` of the sorted values so it matches the ctx.py method.
 */
declare function seatContext(db: Db, options: SeatContextOptions): SeatContextRow[];

/**
 * The seat a transcript belongs to: the first user prompt saying `as seat <seat>`, or the first
 * `chat_register` call naming a seat. A sidechain record ends the scan, since a subagent file is no seat.
 */
declare function seatOf(lines: Iterable<string>, seats: readonly string[]): string | null;

type Trigger = "local-cmd" | "cron-heartbeat" | "boot" | "bg-task-notification" | "agent-chat system msg" | "peer-seat msg" | "operator/ram relay" | "own-agent report" | "one-shot-timer" | "owner/direct";
/** Turn outcomes in priority order: a turn's outcome is the first one any of its tools hits. */
declare const OUTCOMES: readonly ["dispatch", "merge", "retire", "task", "peer-reply", "file-write", "teleport"];
type Outcome = (typeof OUTCOMES)[number] | "NO-OP";

type DutyKind = "det" | "judge" | "half" | "handoff" | "incident" | "other";
/** Matches the full command text; the first matching rule wins, so the order is part of the method. */
interface BashRule {
    id: string;
    pattern: RegExp;
    /** Must also match. */
    also?: RegExp;
    /** Must not match. */
    unless?: RegExp;
    duty: string;
}
/** A tool input field a rule reads. `to` takes the first recipient of a list. */
type ToolField = "name" | "message" | "to" | "file_path";
interface ToolRule {
    id: string;
    /** Exact tool names, or `*suffix` for an MCP tool under any server prefix. */
    tools: readonly string[];
    when?: {
        field: ToolField;
        pattern: RegExp;
        also?: RegExp;
    } | {
        field: "to";
        recipient: "owner";
    };
    /** null stops the scan with the call left unclassified. */
    duty: string | null;
}
interface DutyRuleSet {
    id: string;
    bash: readonly BashRule[];
    tools: readonly ToolRule[];
    /** The duty of an unclassified call in a turn with no classified call; a missing trigger falls to `other`. */
    triggerDefaults: Partial<Record<Trigger, string>>;
}

/**
 * How an unclassified call inherits a duty: `dominant` takes the turn's highest-dollar classified duty
 * (TP-1550); `nearest` takes the nearest earlier classified call in the turn (the deep dive's default,
 * because a basement heartbeat batches about a dozen calls).
 */
type InheritMode = "dominant" | "nearest";

/** One file of a seat session. A session can have several copies: two profiles, or a mirror. */
interface TranscriptCopy {
    seat: string;
    sessionId: string;
    /** Orders the copies of a session, largest first. */
    size: number;
    /** Window start for this copy's pool; the pools moved accounts at different times. */
    lo: string;
    lines: Iterable<string>;
}
type CacheWriteTtl = "5m" | "1h";
/**
 * Owner decision D2: a cache write with no 5m/1h split prices at the 5m rate, as `priceRequest`
 * does. agent_usage.py, which TP-1550 priced with, used 1h; pass `splitlessCacheWrite: "1h"` for its delta.
 */
declare const SPLITLESS_CACHE_WRITE_TTL: CacheWriteTtl;
interface MeterOptions {
    /** Window end, exclusive. */
    hi: string;
    rules: DutyRuleSet;
    inherit: InheritMode;
    /** Operator sessions: their channel messages and pane text are relays. */
    ops: readonly string[];
    /** Recipient prefixes counted as owner communication. */
    owners: readonly string[];
    splitlessCacheWrite?: CacheWriteTtl;
    prices?: readonly PriceRow[];
}
interface DutyCall {
    seat: string;
    /** The 8-char session prefix. */
    sid: string;
    ts: string;
    usd: number;
    duty: string;
    raw: string | null;
    trig: Trigger;
    outcome: Outcome;
    /** The start of the call's turn. */
    turn: string;
    /** The first tool's command, or `<tool> <json input>`. */
    ex: string;
}
interface DutyTurn {
    seat: string;
    ts: string;
    trig: Trigger;
    outcome: Outcome;
    usd: number;
    calls: number;
    head: string;
}
interface MeterInputs {
    transcripts: number;
    sessions: number;
    /** Copies past the first of a session. */
    dupCopies: number;
    /** Calls whose model has no price row, costed at 0 and counted here so the gap is visible. */
    unpriced: number;
    unpricedModels: Record<string, number>;
    /** Calls with a cache write but no 5m/1h split, priced at the splitless rate. */
    splitlessCacheWrites: number;
}
interface MeterResult {
    calls: DutyCall[];
    turns: DutyTurn[];
    inputs: MeterInputs;
}
/**
 * Meters seat transcripts. Copies of a session run largest first, and a message id is priced
 * only the first time it is seen, so a smaller copy adds only what the larger one lacks; it is
 * never taken for a prefix. A turn counts only if it holds a newly priced call.
 */
declare function mergeCopies(copies: readonly TranscriptCopy[], options: MeterOptions): MeterResult;

/** The 2026-10-04 TP-1550 rules, copied from duty2.py in order. Kept as the baseline the v3 rules are compared against. */
declare const TP1550_RULES: DutyRuleSet;

/** The 2026-10-09 deep-dive rules (duty3.py; method doc 3a/3b), B1-B21 then T1-T15 in order. */
declare const V3_RULES: DutyRuleSet;

/** The duty-table subset of the `titan.coord-duty/v1` report (method doc section 4). */
declare const coordDutyTableSchema: z.ZodObject<{
    schema: z.ZodLiteral<"titan.coord-duty/v1">;
    window: z.ZodObject<{
        lo: z.ZodString;
        hi: z.ZodString;
        hours: z.ZodNumber;
    }, z.core.$strip>;
    seats: z.ZodArray<z.ZodString>;
    inputs: z.ZodObject<{
        transcripts: z.ZodNumber;
        sessions: z.ZodNumber;
        dupCopies: z.ZodNumber;
        unpriced: z.ZodNumber;
        unpricedModels: z.ZodRecord<z.ZodString, z.ZodNumber>;
        splitlessCacheWrites: z.ZodNumber;
        priceTableVersion: z.ZodString;
        rules: z.ZodString;
    }, z.core.$strip>;
    totals: z.ZodObject<{
        calls: z.ZodNumber;
        usd: z.ZodNumber;
        turns: z.ZodNumber;
        mergedPrs: z.ZodNullable<z.ZodNumber>;
        usdPerPr: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>;
    duties: z.ZodArray<z.ZodObject<{
        duty: z.ZodString;
        kind: z.ZodEnum<{
            det: "det";
            half: "half";
            handoff: "handoff";
            incident: "incident";
            judge: "judge";
            other: "other";
        }>;
        group: z.ZodString;
        calls: z.ZodNumber;
        usd: z.ZodNumber;
        share: z.ZodNumber;
        usdPerPr: z.ZodNullable<z.ZodNumber>;
        perSeat: z.ZodRecord<z.ZodString, z.ZodNumber>;
    }, z.core.$strip>>;
    triggers: z.ZodArray<z.ZodObject<{
        trigger: z.ZodString;
        turns: z.ZodNumber;
        noop: z.ZodNumber;
        usd: z.ZodNumber;
    }, z.core.$strip>>;
}, z.core.$strip>;
type CoordDutyTable = z.infer<typeof coordDutyTableSchema>;
interface DutyTableOptions {
    /** The overall window; with per-pool starts, `lo` is the earliest. */
    window: {
        lo: string;
        hi: string;
    };
    seats: readonly string[];
    rules: string;
    /** PRs merged in the window and attributed to the seats; null leaves $/PR unset. */
    mergedPrs: number | null;
}
/** The duty table, highest dollars first, with the trigger mix by turn. */
declare function dutyTable(result: MeterResult, options: DutyTableOptions): CoordDutyTable;

/** One line of a seat's `dispatch.jsonl`, with the seat taken from its directory and `at` in epoch ms. */
interface DispatchRecord {
    seat: string;
    at: number;
    ts: string;
    task?: string;
    pr?: string;
    outcome?: string;
    milestone?: string;
    note?: string;
    usd_est?: unknown;
}
type ScorecardJournalRowId = "rework" | "mechanical" | "autonomy" | "cost";
/** A scorecard row; `value` is null, never zero, when its source is absent or empty. */
interface ScorecardRow {
    id: string;
    metric: string;
    value: string | null;
    source: string;
    measured: boolean;
    /** Set on the cost row only: merged tasks with a retired usd_est, out of all merged tasks in the window. */
    coverage?: {
        tasksWithUsdEst: number;
        mergedTasks: number;
    };
}
interface ScorecardJournalInput {
    /** agent-chat's events.db, opened read-only by the caller; null when the file is absent. */
    eventsDb: Db | null;
    /** Every journal record, any window: the cost row sums spend from before the window. */
    dispatchRecords: readonly DispatchRecord[];
    since: string;
    now: string;
}
declare const NOT_MEASURED = "not measured";
/** Below this share of merged tasks carrying a retired usd_est, the cost row stays unmeasured so a sparse sample never prints. */
declare const MIN_COST_COVERAGE = 0.8;
/** Parses an ISO time that may carry a `-0600` offset or none; no offset reads as UTC, as the journals write it. */
declare function journalInstant(text: string): number;
/** Every record of each `<dir>/<seat>/dispatch.jsonl`; an absent dir or journal reads as none, and an unparseable line is skipped. */
declare function readDispatchJournal(dir: string): DispatchRecord[];
/** The scorecard rows read from events.db verdicts and seat dispatch journals, in scripts/seat/scorecard's order and wording. */
declare function scorecardJournalRows(input: ScorecardJournalInput): ScorecardRow[];
/** A row's value as the scorecard prints it: the cost row names its usd_est coverage whether or not it is measured. */
declare function scorecardRowText(r: ScorecardRow): string;

/** A first request plus the account whose cache it hit; caches are per account. */
interface PrefixRow extends FirstRequest {
    account: string;
}
interface PrefixReuseOptions {
    /** A cached prefix counts as read when the same key was last seen strictly less than this many minutes earlier. */
    windowMin?: number;
    /** How many same-corpus pairs to compare for first divergence. */
    pairs?: number;
}
interface Divergence {
    /** Path of the block holding the first differing byte, e.g. `system[2]`. */
    path: string;
    /** UTF-8 bytes from the start of the first block to the first differing byte, blocks concatenated with no separator. */
    absoluteByte: number;
    /** UTF-16 units into that block. */
    inBlockChar: number;
}
interface DivergenceGroup {
    path: string;
    pairs: number;
    medianAbsoluteByte: number;
}
interface PrefixReuse {
    sessions: number;
    /** Sessions whose first response reported usage; the share and dollar fields cover only these. */
    measured: number;
    /** Sum of cache reads over sum of input tokens (fresh + written + read). */
    tokenShare: number;
    medianShare: number;
    medianFirstCallTokens: number;
    atLeast60: number;
    atLeast70: number;
    /** Input-side spend of the first calls at list price: fresh, cache read and cache write; output excluded. */
    inputUsd: number;
    hit: {
        hits: number;
        total: number;
        rate: number;
    };
    divergence: {
        pairs: number;
        identical: number;
        byBlock: DivergenceGroup[];
    };
    cacheControl: {
        signature: string;
        sessions: number;
    }[];
}
/** Where two requests first differ, in block order; null when every block matches. */
declare function firstDivergence(a: readonly RequestBlock[], b: readonly RequestBlock[]): Divergence | null;
/**
 * First-call cache reuse over a set of first requests: how much of each call was read from cache, what the
 * input side cost, whether the `system[2]` prefix would have been warm within the window, and where pairs
 * of requests first stop matching.
 */
declare function prefixReuse(rows: readonly PrefixRow[], options?: PrefixReuseOptions): PrefixReuse;

/**
 * Typed inputs and rows of the ticket scorecard (TP-5446). The caller reads its stores and hands
 * these in already grouped per task; nothing here touches a file, a clock or the network.
 */
/** `recorded` when the value came from a field written at the source, else the heuristic that inferred it. */
type Provenance = "recorded" | `inferred:${string}`;
/** A value with where it came from. */
interface Labelled<T> {
    value: T;
    origin: Provenance;
}
type TaskClass = "product" | "upkeep";
/** The census classifier still says `mixed`; the owner's 2026-11-12 decision maps it to upkeep. */
type ClassLabel = TaskClass | "mixed";
interface ScorecardTask {
    initiative: string;
    taskId: string;
    /** ISO datetime, or a date alone for older task files. */
    createdAt: string;
    doneAt: string | null;
    estimate: number | null;
}
/** An `agent_spawned` row linked to the task. `actor` is the spawner. */
interface ScorecardSpawn {
    ts: string;
    actor: string;
    /** `meta.launched_by`; a Shepherd spawn is outside the dispatched population. */
    launchedBy: string | null;
    /** F12 `dispatch_rule`, once agent-chat records it. */
    dispatchRule: string | null;
    /** How the spawn was linked to the task; absent means its recorded `meta.task`. */
    link?: Provenance;
}
/** A `shepherd_registration` row for the task. */
interface ScorecardRegistration {
    repo: string;
    pr: number;
}
/** A `shepherd-pr` workflow run for the task. */
interface ScorecardRun {
    runId: string;
    /** The `stepId` of every entry in `step_results` (`<family>` or `<family>:<n>`), or just its family; one per iteration. */
    stepIds: readonly string[];
    /** Distinct heads awaited, as `task-actuals-shepherd` counts them. */
    reviewRounds: number;
    /** `shepherd_lineage` rows of this run whose role is `successor`. */
    successors: number;
}
/** A `hitl_gate` on one of the task's runs. */
interface ScorecardGate {
    createdAt: string;
    resolvedAt: string | null;
    /** `resolved_by.class`, an authority actor class. */
    resolvedByClass: string | null;
}
/** A graph `pr` row. */
interface ScorecardPr {
    repo: string;
    pr: number;
    mergedAt: string | null;
    closedAt: string | null;
}
interface ScorecardFollowUp {
    taskId: string;
    estimate: number | null;
}
/** The task's cost from `taskActuals`, and how its sessions were linked to the task. */
interface ScorecardActuals {
    usd: number;
    link: Provenance;
}
/** Where the rule pick placed the task in its dispatch week's pool. */
interface RulePlacement {
    rankPct: number;
    inTopK: boolean;
}
/** Labels the caller supplies: recorded task fields, or the S3 inferred backfill. */
interface ScorecardLabels {
    class?: Labelled<ClassLabel>;
    source?: Labelled<string>;
    serves?: Labelled<string>;
    rank?: Labelled<string>;
    doneReason?: Labelled<string>;
    revertedBy?: Labelled<string>;
    briefHasDoneWhen?: Labelled<boolean>;
    followUps?: Labelled<readonly ScorecardFollowUp[]>;
}
interface TaskRowInput {
    task: ScorecardTask;
    spawns: readonly ScorecardSpawn[];
    registrations: readonly ScorecardRegistration[];
    runs: readonly ScorecardRun[];
    gates: readonly ScorecardGate[];
    prs: readonly ScorecardPr[];
    labels: ScorecardLabels;
    actuals?: ScorecardActuals;
    rule?: RulePlacement;
}
/** One dispatched task; keyed on (initiative, taskId). Null means not measured, never zero. */
interface TaskRow {
    initiative: string;
    taskId: string;
    firstDispatchTs: string;
    dispatcher: string;
    dispatchRule: string | null;
    classAtDispatch: TaskClass | null;
    sourceAtDispatch: string | null;
    servesAtDispatch: string | null;
    rankAtDispatch: string | null;
    ageAtDispatchH: number | null;
    ruleRankPct: number | null;
    inRuleTopk: boolean | null;
    mergedAt: string | null;
    prs: number;
    fixRounds: number;
    reviewRounds: number;
    revertedBy: string | null;
    doneReason: string | null;
    followupsN: number | null;
    followupsEst: number | null;
    briefHasDoneWhen: boolean | null;
    leadCreatedDoneH: number | null;
    leadDispatchMergeH: number | null;
    usd: number | null;
    usdLink: Provenance | null;
    ownerGates: number;
    ownerGateHours: number;
    dupPrs: number;
    /** Per labelled column: `recorded`, or the heuristic that inferred it. */
    provenance: Readonly<Record<string, Provenance>>;
    inputsHash: string;
}

/**
 * The scorecard row for one task, or null when no worker spawn outside Shepherd dispatched it.
 * A pure function of its input: the same input always gives the same row and `inputsHash`.
 */
declare function taskRow(input: TaskRowInput): TaskRow | null;

/** A task in the rule-ready pool at a week's start (the `pool_snapshot` row). */
interface PoolTask {
    taskId: string;
    class: TaskClass | null;
    /**
     * Lower is picked first. Today the caller passes the task's `priority`, as E1 did; once the owner's `rank`
     * (F6) exists it passes that. Null sorts after every ranked task.
     */
    rank: number | null;
    createdAt: string;
}
interface RulePick {
    /** The whole pool in rule order. */
    ranked: readonly string[];
    /** The first K of `ranked`. */
    topK: readonly string[];
}
/**
 * E1's simple rule: product before upkeep, then rank ascending, then oldest first, and take K. K is the number
 * of distinct tasks first dispatched that week. Ties fall to the task id, so the pick never depends on input order.
 */
declare function rulePick(pool: readonly PoolTask[], k: number): RulePick;
/** Where the rule put one task: its position as a share of the pool, and whether it made the top K. Null when outside the pool. */
declare function rulePlacement(pick: RulePick, taskId: string): RulePlacement | null;

/** One week's figures over a set of task rows. A null share means nothing in the set was measured. */
declare const weekMetricsSchema: z.ZodObject<{
    dispatched: z.ZodNumber;
    productShare: z.ZodNullable<z.ZodNumber>;
    upkeepShare: z.ZodNullable<z.ZodNumber>;
    ownerSourcedShare: z.ZodNullable<z.ZodNumber>;
    sameDayShare: z.ZodNullable<z.ZodNumber>;
    ageMedianH: z.ZodNullable<z.ZodNumber>;
    ruleAgreement: z.ZodNullable<z.ZodNumber>;
    ruleRankPctMedian: z.ZodNullable<z.ZodNumber>;
    merged: z.ZodNumber;
    leadDispatchMergeMedianH: z.ZodNullable<z.ZodNumber>;
    leadDispatchMergeP90H: z.ZodNullable<z.ZodNumber>;
    fixRounds3PlusShare: z.ZodNullable<z.ZodNumber>;
    reviewRoundsMedian: z.ZodNullable<z.ZodNumber>;
    reverts: z.ZodNumber;
    followupsPerMerged: z.ZodNullable<z.ZodNumber>;
    usd: z.ZodNumber;
    costPerMerged: z.ZodNullable<z.ZodNumber>;
    unmergedUsd: z.ZodNumber;
    ownerGatedShare: z.ZodNullable<z.ZodNumber>;
    ownerGateHours: z.ZodNumber;
    inferredShare: z.ZodNullable<z.ZodNumber>;
}, z.core.$strip>;
type WeekMetrics = z.infer<typeof weekMetricsSchema>;

/** The red-week bounds. S17 loads them from `scorecard.yml`; these are the owner-accepted defaults (plan section 7). */
interface ScorecardThresholds {
    /** Red when the upkeep share of dispatch is above it. */
    upkeepShareMax: number;
    /** Red when the owner-sourced share of dispatch is below it. */
    ownerSourcedShareMin: number;
    /** Red when the rule top-K agreement is below it. */
    ruleAgreementMin: number;
    /** Red when the cost per merged task, in USD, is above it. */
    costPerMergedMax: number;
}
declare const RED_FLAGS: readonly ["upkeep-cap", "owner-floor", "rule-agreement", "cost"];
type RedFlag = (typeof RED_FLAGS)[number];
declare const DEFAULT_THRESHOLDS: ScorecardThresholds;
/** The flags a week trips. A figure that was not measured trips nothing; red pages nobody. */
declare function redFlags(metrics: WeekMetrics, thresholds: ScorecardThresholds): RedFlag[];

/** The breakdowns a week is cut by. `seat` waits for F12 `dispatch_rule`; until then the dispatcher is the spawner. */
declare const WEEK_DIMENSIONS: readonly ["all", "initiative", "dispatcher"];
type WeekDimension = (typeof WEEK_DIMENSIONS)[number];
/** One weekly series cell, keyed on (isoWeek, dimension, key). */
interface WeekRow {
    isoWeek: string;
    dimension: WeekDimension;
    key: string;
    metrics: WeekMetrics;
    redFlags: RedFlag[];
}
/**
 * Every weekly cell over the task rows, each task in the ISO (UTC) week of its first dispatch. The rows are
 * sorted first, so the cells and their figures do not depend on the order the rows arrive in.
 */
declare function weekRows(rows: readonly TaskRow[], thresholds: ScorecardThresholds): WeekRow[];

/** The ISO 8601 week of an instant, in UTC: `2026-W45`. */
declare function isoWeek(ts: string): string;

/** The scorecard store's own database: the derived tables plus the kit's per-source watermark table. */
declare const SCORECARD_MIGRATIONS: readonly Migration[];
/**
 * Empty the tables a rebuild recomputes from raw. The pool snapshot stays: it records readiness at a week's start,
 * which no later read can recover. The run log and the watermarks stay too; the rebuild advances the watermarks.
 */
declare function clearDerivedRows(db: Db): void;
/**
 * Upsert task rows; a row whose `inputsHash` is already stored is skipped. Returns how many rows changed.
 * `computedAt` comes from the caller, so the store reads no clock.
 */
declare function upsertTaskRows(db: Db, rows: readonly TaskRow[], computedAt: string): number;
/** Every stored task row, in key order. */
declare function readTaskRows(db: Db): TaskRow[];
/** Upsert weekly cells; a rerun over the same task rows rewrites the same contents. */
declare function upsertWeekRows(db: Db, rows: readonly WeekRow[], computedAt: string): void;
/** Every stored weekly cell, in key order. */
declare function readWeekRows(db: Db): WeekRow[];
/** Write a week's rule-ready pool once: a later call for the same week keeps the first snapshot and writes nothing. */
declare function writePoolSnapshot(db: Db, isoWeek: string, pool: readonly PoolTask[]): number;
declare function readPoolSnapshot(db: Db, isoWeek: string): PoolTask[];

/** One finished Shepherd run's minutes per stage, as `titan-factory shepherd stats --per-run --json` prints them. */
interface PhaseRun {
    runId: string;
    /** `owner/name`, lowercase. */
    repo: string;
    /** Null while the run is still going: an open run's stages are not final, so it counts in no week yet. */
    completedAt: string | null;
    stageMinutes: Readonly<Record<string, number>>;
}
/** Median and p90 minutes a finished run spent in one stage, per ISO week of completion (TP-467). */
interface PhaseWeek {
    isoWeek: string;
    /** A repo, or `all`. */
    repo: string;
    stage: string;
    runs: number;
    medianMinutes: number;
    p90Minutes: number;
}
/** Per ISO week, repo and stage over finished runs; the same runs in any order give the same cells. */
declare function phaseWeeks(runs: readonly PhaseRun[]): PhaseWeek[];

/** Upsert phase cells; a cell whose figures are already stored is left alone. Returns how many cells changed. */
declare function upsertPhaseWeeks(db: Db, rows: readonly PhaseWeek[], computedAt: string): number;
/** One pass of the scorecard job, as the `run` table logs it. */
interface ScorecardRunLog {
    startedAt: string;
    ms: number;
    rowsChanged: number;
    mode: "incremental" | "rebuild";
    ok: boolean;
}
declare function recordRun(db: Db, run: ScorecardRunLog): void;
/** Every stored phase cell, in key order. */
declare function readPhaseWeeks(db: Db): PhaseWeek[];

/** Who filed a task: the owner, or an agent. */
type Filer = "owner" | "agent";
/** A task file as filed: who filed it (recorded, or the inferred source label), and when it closed. */
interface FiledTask {
    createdAt: string;
    doneAt: string | null;
    /** Null when the task records neither `source` nor `filed_by` and no inferred label names its source. */
    filer: Labelled<Filer> | null;
}
/** The recorded `source` wins, then the recorded `filed_by`, then the backfill's inferred source label. */
declare function filerOf(recorded: {
    source: string | null;
    filedBy: string | null;
}, inferredSource: Labelled<string> | undefined): Labelled<Filer> | null;
/** Turns of one seat on one UTC day with one wake cause, as the session graph's `turn.wake_cause` records it. */
interface WakeCount {
    seat: string;
    day: string;
    cause: string;
    turns: number;
}
interface FactoryHealthInput {
    /** Every stored task row; the group covers the weeks they were dispatched in. */
    rows: readonly TaskRow[];
    /** The model of each task's first dispatch, keyed `initiative/ID`; null when the spawn recorded none. */
    dispatchModels: ReadonlyMap<string, string | null>;
    filed: readonly FiledTask[];
    /** `merged_at` of every merged PR the graph knows. */
    mergedPrAts: readonly string[];
    /** `ts` of every `agent_spawn_refused` event. */
    spawnRefusalAts: readonly string[];
    /** `created_at` of every Shepherd `hitl_gate`: each one holds a run for a decision. */
    gateHoldAts: readonly string[];
    /** Null when the graph's turns carry no wake cause. */
    wakes: readonly WakeCount[] | null;
}
declare const factoryHealthSchema: z.ZodObject<{
    isoWeek: z.ZodString;
    covered: z.ZodObject<{
        upkeepShare: z.ZodNullable<z.ZodNumber>;
        reviewRoundsMedian: z.ZodNullable<z.ZodNumber>;
        merged: z.ZodNumber;
        usd: z.ZodNumber;
    }, z.core.$strip>;
    selfGenerated: z.ZodObject<{
        agentFiled: z.ZodNumber;
        agentFiledInferred: z.ZodNumber;
        unlabelled: z.ZodNumber;
        closed: z.ZodNumber;
        mergedPrs: z.ZodNumber;
        perClosed: z.ZodNullable<z.ZodNumber>;
        perMergedPr: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>;
    fenceStops: z.ZodObject<{
        dispatched: z.ZodNumber;
        spawnRefusals: z.ZodNumber;
        gateHolds: z.ZodNumber;
        refusalsPer100: z.ZodNullable<z.ZodNumber>;
        holdsPer100: z.ZodNullable<z.ZodNumber>;
        guardDenials: z.ZodNull;
    }, z.core.$strip>;
    codeSize: z.ZodNull;
    modelTiers: z.ZodArray<z.ZodObject<{
        model: z.ZodString;
        dispatched: z.ZodNumber;
        merged: z.ZodNumber;
        mergeRate: z.ZodNullable<z.ZodNumber>;
        fixRoundsMean: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strip>>;
    wakes: z.ZodNullable<z.ZodArray<z.ZodObject<{
        seat: z.ZodString;
        timer: z.ZodNumber;
        event: z.ZodNumber;
        typed: z.ZodNumber;
        timerNoActionShare: z.ZodNull;
    }, z.core.$strip>>>;
}, z.core.$strip>;
type FactoryHealth = z.infer<typeof factoryHealthSchema>;
/** The group for every week a task was first dispatched in, oldest first; a pure function of its input. */
declare function factoryHealthWeeks(input: FactoryHealthInput): FactoryHealth[];

/** Every stored week of the group, oldest first. */
declare function readFactoryHealth(db: Db): FactoryHealth[];
/** Upsert the weeks whose figures moved; returns how many were written, so a rerun over unchanged rows writes none. */
declare function upsertFactoryHealth(db: Db, weeks: readonly FactoryHealth[], computedAt: string): number;

/** The earliest spawn that dispatched the task, ties broken by spawner so the pick is stable. */
declare function firstDispatch<S extends ScorecardSpawn>(spawns: readonly S[]): S | null;

export { ACTION_CLASSES, AGENT_LIFECYCLE, ALL_REPOS, type ActionCall, type ActionClass, type ActionRule, type ActualsTask, type AgentLog, type AgentNameRow, type Agreement, type AgreementRow, type AgreementSummary, type Assignment, BLOCKED_FLOW_SOURCES, BOOT_TOOL, type Band, type BashRule, type BlockedFlowInput, type BlockedFlowReport, type BlockedFlowSource, type BrokerEntry, CHANNEL_CLUSTER_MS, CI_STATES, CONTEXT_BANDS, CONTEXT_RESET_TOKENS, COORDINATOR_MERGE_DEDUPE_REQUESTS, COORDINATOR_MIN_EPISODE_REQUESTS, COORDINATOR_WAVE_QUIET_REQUESTS, COST_REPORT_SECTIONS, type CacheTtlBucket, type CacheTtlWhatIf, type CacheWriteTtl, type CappedHours, type ChainLink, type ChainLinkKind, type CiState, type ClassLabel, type ComparisonSpec, type ContractReport, type CoordDutyTable, type CostBucket, type CostPerOutcomeOptions, type CostPerOutcomeReport, type CostReport, type CostReportOptions, type CostReportSection, type CycleParams, DARK_MIN, DEFAULT_ACTION_RULES, DEFAULT_ACTIVE_CAP_MINUTES, DEFAULT_BOOT_REQUESTS, DEFAULT_CONFIGURED_K, DEFAULT_DONE_OUTCOMES, DEFAULT_EPISODE_ROLES, DEFAULT_K_SWEEP, DEFAULT_MECHANICAL_CLASSES, DEFAULT_MERGED_OUTCOMES, DEFAULT_NO_ACTION_CLASSES, DEFAULT_REVIEWER_PRS, DEFAULT_REVIEWER_ROLE, DEFAULT_STANDING_ROLE, DEFAULT_THRESHOLDS, DEFAULT_WAKE_ROLES, DROP_REASONS, type DarkGap, type Denial, type DenialRecord, type DispatchRecord, type Divergence, type DivergenceGroup, type DutyCall, type DutyKind, type DutyRuleSet, type DutyTableOptions, type DutyTurn, ERROR_CLASSES, EVENTS_TABLE_DDL, type EpisodeInbound, type EpisodeInput, type EpisodeNames, type EpisodeRequest, type EpisodeRequestRow, type EpisodeSignal, type ErrorClass, type EstimateBand, FOLLOW_UP_CLASSES, FRICTION_ASKER, FRICTION_CLUSTERS, type FactoryHealth, type FactoryHealthInput, type FiledTask, type FollowUpClass, type FrictionCluster, type FrictionClusterRow, type FrictionDailyReport, type FrictionLine, type FrictionRow, type FrictionSource, GAP_BANDS, type GenerationEnd, HANDOFFS_SQL, HEURISTIC_VERSIONS, type HandoffCohort, type HandoffOptions, type HandoffRecord, type HandoffRequestRow, type HandoffSession, type HandoffTeleport, type HandoffThreshold, type Heuristic, type HumanRole, IDLE_GAP_MS, type IdleSlotRow, type ImplementerCoverage, type InheritMode, type KSweep, LAST_PROMPTS_SQL, LIST_PRICE_CAVEAT, LIVENESS_SOURCES, type Labelled, type LastEventRecord, type LatencyRow, type LatencyStats, type LedgerPr, type LedgerRow, type LedgerVerdict, type LinkCoverage, type LivenessInput, type LivenessReport, type LivenessSource, type LogClusterRow, type LogSide, type LogSignal, type LogSignalKind, MIN_COST_COVERAGE, type MechanicalShare, type MergeOutcome, type MergeStatus, type MeterInputs, type MeterOptions, type MeterResult, NON_FRICTION, NOT_MEASURED, type Outcome, type OutcomeBucket, POOLED_REVIEWERS, PROFILE_ROLES, PROMPT_STALE_MIN, type ParsedVerdict, type PhaseRun, type PhaseWeek, type PoolTask, type PrDiff, type PrFeatures, type PredecessorChainInput, type PrefixReuse, type PrefixReuseOptions, type PrefixRow, type ProposedItem, type Provenance, type PullState, REBUILD_GAP_BANDS, REPORT_STATUSES, REVIEW_FILL_COMPARISON, type RedFlag, type ReportScope, type ReportSide, type ReportStatus, type ReportWindow, type ReviewFillReport, type ReviewerComparison, type ReviewerCoverage, type RoleActions, type RouteAgreement, type RouteFailureRow, type RouteMiss, type RouteMissKind, type RouteOutcomeGroup, type RouteOutcomesOptions, type RowDelta, type RulePick, type RulePlacement, SCORECARD_MIGRATIONS, SPAWNS_SQL, SPLITLESS_CACHE_WRITE_TTL, STANDING_PEER_MIN_ASSIGNMENTS, STANDING_PEER_MIN_HOURS, SUCCESSOR_REWORK_COMPARISON, type ScorecardActuals, type ScorecardFollowUp, type ScorecardGate, type ScorecardJournalInput, type ScorecardJournalRowId, type ScorecardLabels, type ScorecardPr, type ScorecardRegistration, type ScorecardRow, type ScorecardRun, type ScorecardRunLog, type ScorecardSpawn, type ScorecardTask, type ScorecardThresholds, type SeatContextOptions, type SeatContextRow, type SeatGeneration, type SeatGenerationsInput, type SeatJournal, type SeatSessions, type SessionClass, type SessionClassification, type SessionFacts, type SessionOrigin, SessionTimeline, SessionTimelineAccumulator, type SessionTimelineOptions, type SlotTick, type SpawnRecord, type StalePromptRow, type SuccessorReworkOptions, type SuccessorReworkReport, TELEPORT_COMPLETED_EVENT, TELEPORT_EVENT, TICK_HOLD_MAX_MIN, TOKEN_CLASSES, TP1550_RULES, type TaskActuals, type TaskActualsFlag, type TaskActualsOptions, type TaskClass, type TaskInitiative, type TaskPr, type TaskRow, type TaskRowInput, type TeleportEvent, type TokenClass, type ToolField, type ToolRule, type TranscriptCopy, type Trigger, type TtlRequestRow, UNKNOWN_PROFILE, UNSTATED_REASON, type UnreportedExit, type UnreportedExitRow, V3_RULES, VERDICTS_SQL, type VerdictRecord, WAKE_FROM_KINDS, type WakeCauseBucket, type WakeCauseEpisodes, type WakeCount, type WakeEpisode, type WakeEpisodes, type WakeEventRow, type WakeFromKind, type WakeGapCell, type WakeNames, type WakePair, type WakeRequestRow, type WeekDimension, type WeekMetrics, type WeekRow, type WindowComparison, type WorkerFacts, type WorkerReportRecord, type WorkerRole, type WorkerSessionRecord, type WrittenEpisodes, assignmentCount, assignmentSchema, bandOf, blockedFlowReport, blockedFlowSchema, buildEpisodes, buildSessionTimeline, buildWakeEpisodes, cacheTtlReport, cacheTtlWhatIf, cacheTtlWhatIfSchema, classifyDeniedAction, classifyError, classifyFollowUp, classifyRequest, classifySession, clearDerivedRows, clusterOf, compareWindows, contextBand, coordDutyTableSchema, costPerOutcome, costPerOutcomeSchema, costPerRequest, costReport, costReportSchema, countMisses, darkGaps, dedupeDenials, denialOf, dutyTable, episodeNames, eventsDbCommand, extractConcerns, extractFriction, factoryHealthSchema, factoryHealthWeeks, filerOf, firstDispatch, firstDivergence, followUpSignals, frictionDailyReport, frictionDeposit, frictionDepositId, gapBand, handoffThreshold, handoffThresholdSchema, heuristicFor, idleSlotMinutes, initiativeFromCwd, isBootAction, isoWeek, journalInstant, latencyStats, latencyStatsSchema, lineCluster, linkCoverage, listMergedPrRefs, livenessReport, livenessSchema, mergeCopies, mergeOutcomes, normalizeTimeBound, parseBrokerLog, parseDenials, parsePrRef, parseReport, parseSeatJournal, parseTeleportEvents, parseVerdict, phaseWeeks, prFeaturesFor, prKey, predecessorChain, prefixReuse, readAgentNames, readAgentSessions, readCoverage, readDispatchJournal, readEpisodeInput, readFactoryHealth, readHandoffs, readLastPrompts, readPhaseWeeks, readPoolSnapshot, readRequestToolCalls, readSpawnerMessages, readSpawns, readTaskInitiative, readTaskRows, readTtlRows, readVerdicts, readWeekRows, readWorkerReports, readWorkerSessions, recordRun, redFlags, renderBlockedFlowText, renderCacheTtlText, renderCostPerOutcomeText, renderCostReportSections, renderCostReportText, renderFrictionMarkdown, renderLivenessText, renderLogTop, renderReportTop, renderReviewFillText, renderSuccessorReworkText, renderWindowComparisonText, reviewFillReport, reviewFillSchema, roleFromProfile, routeFailureRows, routeMisses, routeOutcomes, rulePick, rulePlacement, scopeFilter, scorecardJournalRows, scorecardRowText, seatContext, seatContextSchema, seatGenerations, seatGenerationsSchema, seatOf, sessionInitiative, sessionRole, staleEpisodeSessions, staleEpisodeSessionsYielding, stalePromptRows, successorReworkReport, successorReworkSchema, summarizeWakeEpisodes, sweepK, taskActuals, taskLedger, taskRow, transcriptSignals, unreportedExitRows, upsertFactoryHealth, upsertPhaseWeeks, upsertTaskRows, upsertWeekRows, wakeEpisodesSchema, wakeNames, weekRows, workerRole, writeEpisodes, writePoolSnapshot };

// ./dist/timeline-entry.d.ts
import { ToolFamily } from '@titan-design/session-read';

/** Bump when a field is removed or changes meaning. Adding a field keeps the version. */
declare const SESSION_TIMELINE_VERSION = 1;
/** Idle time between two events that counts as a gap. */
declare const TIMELINE_GAP_MIN_MS: number;
/** Default cap on each message text. The byte offset still points at the full record. */
declare const TIMELINE_TEXT_CAP = 4000;
/** `prompt` is typed or sent text, `injected` is a harness block, `compaction` is a continuation summary, `none` is activity before any user message. */
type TimelineTurnOrigin = "prompt" | "injected" | "compaction" | "none";
/** `unknown` is a result whose source did not report an error state; `pending` has no result yet. */
type TimelineToolOutcome = "success" | "error" | "unknown" | "pending";
interface TimelineMessage {
    role: "user" | "assistant";
    /** Source order across the whole session; sort a turn's messages and tool calls by it to interleave them. */
    seq: number;
    atMs: number | null;
    text: string;
    /** True when `text` was cut at the cap. */
    truncated: boolean;
    /** Offset of the transcript line, for reading the full record. */
    byteOffset: number;
}
interface TimelineToolCall {
    /** The harness's own call id, unique within the session. */
    id: string;
    seq: number;
    turnIndex: number;
    name: string;
    family: ToolFamily;
    atMs: number | null;
    /** When the result arrived; null while pending. */
    endMs: number | null;
    /** Observed call-to-result span, not harness execution time. */
    durationMs: number | null;
    outcome: TimelineToolOutcome;
    errorMessage: string | null;
    /** One line naming what the call acted on: a path, a command, a pattern or a description. */
    inputSummary: string;
    filePath: string | null;
    sidechain: boolean;
    byteOffset: number;
}
/** Prompt-side counts are disjoint: `input` excludes cache reads and cache writes. */
interface TimelineTokens {
    input: number;
    cacheRead: number;
    /** All cache writes, `cacheWrite5m + cacheWrite1h`. */
    cacheWrite: number;
    /** Writes at the 5m rate, including a total the source reported without a split. */
    cacheWrite5m: number;
    /** Writes at the 1h rate. */
    cacheWrite1h: number;
    output: number;
}
interface TimelineTurn {
    index: number;
    origin: TimelineTurnOrigin;
    /** The session-read injected-marker name when `origin` is `injected` or `compaction`. */
    injectedMarker: string | null;
    startMs: number | null;
    endMs: number | null;
    /** Idle time before this turn when it is `TIMELINE_GAP_MIN_MS` or more, else null. */
    gapBeforeMs: number | null;
    /** The message that opened the turn; null when `origin` is `none`. */
    user: TimelineMessage | null;
    assistant: TimelineMessage[];
    toolCalls: TimelineToolCall[];
    errorCount: number;
    tokens: TimelineTokens;
    costUsd: number;
}
/** One UTC clock minute that held activity. Minutes with none are omitted. */
interface TimelineMinuteBucket {
    /** Start of the minute. */
    minuteMs: number;
    /** Messages, tool calls and tool results. */
    events: number;
    messages: number;
    toolCalls: number;
    errors: number;
    outputTokens: number;
    costUsd: number;
    /** Set on the first bucket after a gap. */
    gapBeforeMs: number | null;
}
/** An idle stretch. Time spent waiting on a tool call that later returned is not idle, so it is never a gap. */
interface TimelineGap {
    startMs: number;
    endMs: number;
    durationMs: number;
}
/** One API request. Points are in source order and cumulative fields run over that order. */
interface TimelineTokenPoint {
    atMs: number;
    turnIndex: number | null;
    model: string | null;
    /** The prompt size of this request: input plus cache read plus cache write. Null when the source omitted a count. */
    contextTokens: number | null;
    outputTokens: number;
    cumulativeOutputTokens: number;
    costUsd: number;
    cumulativeCostUsd: number;
    /** False when no price row covers the model; `costUsd` is then 0. */
    priced: boolean;
    /** True on the first request after a compaction. */
    afterCompaction: boolean;
}
interface CompactionMark {
    atMs: number | null;
    turnIndex: number | null;
    byteOffset: number;
    summary: string | null;
    summaryTruncated: boolean;
}
interface ModelRequests {
    model: string;
    requests: number;
}
interface TokenTimeline {
    /** `delta` has per-request points. A `snapshot` source reports running totals only: `points` is empty and nothing is priced, so every `costUsd` is 0. */
    basis: "delta" | "snapshot" | "unreported";
    points: TimelineTokenPoint[];
    compactions: CompactionMark[];
    /** Most requests first. */
    models: ModelRequests[];
}
interface ToolNameCount {
    name: string;
    family: ToolFamily;
    calls: number;
    errors: number;
    durationMs: number;
}
interface ToolFamilyCount {
    family: ToolFamily;
    calls: number;
    errors: number;
    /** Call start times, ascending, for `countAtOrBefore`. */
    atMs: number[];
}
interface TimelineToolBreakdown {
    /** Most calls first. */
    byName: ToolNameCount[];
    byFamily: ToolFamilyCount[];
    /** Every call start time, ascending. */
    atMs: number[];
}
interface TimelineFileTouch {
    path: string;
    access: "read" | "write";
    /** First touch of this path with this access. */
    atMs: number | null;
    calls: number;
}
interface TimelineFileBreakdown {
    /** One row per path and access, ordered by first touch. */
    touches: TimelineFileTouch[];
    readCount: number;
    writeCount: number;
}
interface TimelineError {
    callId: string;
    toolName: string;
    turnIndex: number;
    /** When the failing result arrived. */
    atMs: number | null;
    message: string;
    sidechain: boolean;
}
interface TimelineErrorBreakdown {
    /** Failed calls over all calls; 0 with no calls. */
    rate: number;
    items: TimelineError[];
    atMs: number[];
}
/** A subagent dispatch, from its tool call to that call's result. */
interface TimelineAgentSpan {
    callId: string;
    label: string;
    startMs: number | null;
    endMs: number | null;
    outcome: TimelineToolOutcome;
}
interface TimelineTotals {
    turns: number;
    userMessages: number;
    assistantMessages: number;
    toolCalls: number;
    errors: number;
    compactions: number;
    /** API requests with usage. Null on a `snapshot` basis, which cannot count them. */
    requests: number | null;
    unpricedRequests: number;
    tokens: TimelineTokens;
    /** 0 on a `snapshot` basis, which has no per-request usage to price. */
    costUsd: number;
}
/**
 * Everything a session view reads, as plain JSON. Every `*Ms` field is epoch milliseconds,
 * so the model holds no time zone and a renderer picks one.
 */
interface SessionTimeline {
    version: typeof SESSION_TIMELINE_VERSION;
    sessionId: string | null;
    harness: string | null;
    startMs: number | null;
    endMs: number | null;
    durationMs: number;
    totals: TimelineTotals;
    turns: TimelineTurn[];
    buckets: TimelineMinuteBucket[];
    gaps: TimelineGap[];
    tokens: TokenTimeline;
    tools: TimelineToolBreakdown;
    files: TimelineFileBreakdown;
    errors: TimelineErrorBreakdown;
    agents: TimelineAgentSpan[];
}

/** How many of the ascending `sortedMs` are at or before `targetMs`, by binary search. */
declare function countAtOrBefore(sortedMs: readonly number[], targetMs: number): number;

export { type CompactionMark as C, type ModelRequests as M, type SessionTimeline as S, TIMELINE_GAP_MIN_MS as T, SESSION_TIMELINE_VERSION as a, TIMELINE_TEXT_CAP as b, type TimelineAgentSpan as c, type TimelineError as d, type TimelineErrorBreakdown as e, type TimelineFileBreakdown as f, type TimelineFileTouch as g, type TimelineGap as h, type TimelineMessage as i, type TimelineMinuteBucket as j, type TimelineTokenPoint as k, type TimelineTokens as l, type TimelineToolBreakdown as m, type TimelineToolCall as n, type TimelineToolOutcome as o, type TimelineTotals as p, type TimelineTurn as q, type TimelineTurnOrigin as r, type TokenTimeline as s, type ToolFamilyCount as t, type ToolNameCount as u, countAtOrBefore as v };
