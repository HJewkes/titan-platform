import type { EventHub, Logger, SseMessage } from "@titan-design/daemon";
import { createSseParser } from "@titan-design/rpc-client";
import { z } from "zod";
import { TOKEN_HEADER, readToken } from "./broker.js";
import type { ConsoleConfig } from "./config.js";

/** The SSE event names the browser sees; each relayed frame is named for the upstream it came from. */
export type RelaySource = "active-work" | "agent-chat" | "factory";

/** A kind the browser gets after an upstream stream reopens, since frames sent while it was down are lost. */
const RECONNECTED_KIND = "reconnected";
/** A kind the console sends itself, once a cache that served a moved value has read the new one. */
const REFRESHED_KIND = "refreshed";

/**
 * The data of one relayed frame. Only the kind and the ids a page needs to decide what to refetch:
 * an upstream frame's body, meta, ref and any path it names never reach the browser.
 */
interface RelayedEvent {
  kind: string;
  /** The broker's event-log row id. */
  id?: number;
  /** Agent names, which `agents.roster` already shows. */
  actor?: string;
  target?: string;
  /** The factory workflow run a frame moved, which the run pages already show. */
  runId?: string;
  /** Which workflow's run a factory frame moved; absent from an older factory's frames. */
  workflow?: "autoresearch" | "shepherd";
}

type RelayedIds = Omit<RelayedEvent, "kind">;

export interface RelayUpstream {
  source: RelaySource;
  url: string;
  /** Read on every dial, so a rotated token needs no restart; a throw counts as a failed dial. */
  headers(): Promise<Record<string, string>>;
  /** The ids kept from one upstream frame's data. */
  pick(data: string): RelayedIds;
}

export interface RelayTiming {
  baseDelayMs: number;
  maxDelayMs: number;
  /** A dial with no response headers by then is abandoned. */
  dialTimeoutMs: number;
  /** Every upstream sends a heartbeat every 25 s, so a stream silent this long is dead. */
  idleTimeoutMs: number;
  /** A stream must stay up this long before the backoff resets, so a flapping upstream keeps backing off. */
  stableMs: number;
}

const DEFAULT_RELAY_TIMING: RelayTiming = { baseDelayMs: 500, maxDelayMs: 30_000, dialTimeoutMs: 3000, idleTimeoutMs: 60_000, stableMs: 10_000 };

/** An unterminated frame past this many characters drops the connection rather than growing the parser's buffer. */
export const MAX_FRAME_CHARS = 1 << 20;

/** The daemon package's reserved frames; active-work sends both, the broker heartbeats with a comment. */
const KEEPALIVES = new Set(["ready", "ping"]);
const KIND = /^[A-Za-z][\w.-]{0,63}$/;
const AGENT_NAME = /^[\w.:@-]{1,128}$/;
const RUN_ID = /^[\w.-]{1,128}$/;

interface RelayOptions {
  hub: Pick<EventHub, "broadcast">;
  upstreams: readonly RelayUpstream[];
  logger: Logger;
  fetch?: typeof fetch;
  timing?: Partial<RelayTiming>;
  /** Called for each relayed frame, so a cache of what the upstream holds can drop its copy. A throw is logged, never fatal. */
  onFrame?: (source: RelaySource) => void;
  /** Called after `onFrame` when an upstream's stream reopens, since the upstream may have restarted. A throw is logged, never fatal. */
  onReconnected?: (source: RelaySource) => void;
  /** The clock that measures how long a stream stayed up. */
  now?: () => number;
}

export interface EventsRelay {
  /** Aborts every dial, read and backoff wait, and resolves once each upstream loop has ended. Idempotent. */
  close(): Promise<void>;
}

interface RelayContext {
  hub: Pick<EventHub, "broadcast">;
  logger: Logger;
  fetch: typeof fetch;
  timing: RelayTiming;
  now: () => number;
  onFrame: (source: RelaySource) => void;
  onReconnected: (source: RelaySource) => void;
}

/** One connection per upstream, redialled with capped backoff until closed; never throws. */
export function startEventsRelay(options: RelayOptions): EventsRelay {
  const controller = new AbortController();
  const context: RelayContext = {
    hub: options.hub,
    logger: options.logger,
    fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    timing: { ...DEFAULT_RELAY_TIMING, ...options.timing },
    now: options.now ?? Date.now,
    onFrame: options.onFrame ?? (() => undefined),
    onReconnected: options.onReconnected ?? (() => undefined),
  };
  const runs = options.upstreams.map((upstream) => keepRelaying(upstream, context, controller.signal));
  return {
    close: async () => {
      controller.abort();
      await Promise.allSettled(runs);
    },
  };
}

/** The console's three upstreams, on loopback, with the broker token sent as a header and never relayed. */
export function relayUpstreams(config: ConsoleConfig): RelayUpstream[] {
  const accept = { accept: "text/event-stream" };
  return [
    { source: "active-work", url: `http://127.0.0.1:${config.activeWorkPort}/events`, headers: async () => accept, pick: () => ({}) },
    {
      source: "agent-chat",
      url: `http://127.0.0.1:${config.agentChatPort}/events`,
      headers: async () => ({ ...accept, [TOKEN_HEADER]: await readToken(config.agentChatTokenPath) }),
      pick: brokerIds,
    },
    { source: "factory", url: `http://127.0.0.1:${config.factoryPort}/events`, headers: async () => accept, pick: factoryIds },
  ];
}

/** A broker frame's data is its event-log row; only the row id and the two agent names are kept. */
export function brokerIds(data: string): RelayedIds {
  const row = parseObject(data);
  if (!row) return {};
  const ids: RelayedIds = {};
  if (typeof row.id === "number" && Number.isSafeInteger(row.id)) ids.id = row.id;
  if (typeof row.actor === "string" && AGENT_NAME.test(row.actor)) ids.actor = row.actor;
  if (typeof row.target === "string" && AGENT_NAME.test(row.target)) ids.target = row.target;
  return ids;
}

/** A factory frame names the run it moved and its workflow; only those are kept, never its repo, PR or step. */
export function factoryIds(data: string): RelayedIds {
  return { ...factoryRunId(data), ...factoryWorkflow(data) };
}

function factoryRunId(data: string): RelayedIds {
  const runId = parseObject(data)?.runId;
  return typeof runId === "string" && RUN_ID.test(runId) ? { runId } : {};
}

function factoryWorkflow(data: string): RelayedIds {
  const workflow = parseObject(data)?.workflow;
  return workflow === "autoresearch" || workflow === "shepherd" ? { workflow } : {};
}

function parseObject(data: string): Record<string, unknown> | null {
  try {
    return z.record(z.string(), z.unknown()).safeParse(JSON.parse(data)).data ?? null;
  } catch {
    return null;
  }
}

/** A call, so the loop test does not narrow `signal.aborted` to false for the body, where an await can change it. */
const isAborted = (signal: AbortSignal): boolean => signal.aborted;

async function keepRelaying(upstream: RelayUpstream, context: RelayContext, signal: AbortSignal): Promise<void> {
  const { timing, logger } = context;
  let failures = 0;
  let everOpened = false;
  let down = false;
  while (!isAborted(signal)) {
    const outcome = await relayOnce(upstream, context, signal, everOpened);
    if (signal.aborted) return;
    everOpened ||= outcome.opened;
    failures = outcome.stable ? 0 : failures + 1;
    if (!down) logger.warn({ source: upstream.source, reason: outcome.reason }, "events relay: upstream stream down; redialling with backoff");
    down = !outcome.stable;
    await sleep(Math.min(timing.baseDelayMs * 2 ** failures, timing.maxDelayMs), signal);
  }
}

interface Outcome {
  opened: boolean;
  /** Opened and stayed up for `stableMs`; only this resets the backoff. */
  stable: boolean;
  reason: string;
}

/** Reads one connection to its end; `opened` once the upstream answered 200 with a body. */
async function relayOnce(upstream: RelayUpstream, context: RelayContext, signal: AbortSignal, reopening: boolean): Promise<Outcome> {
  const connection = new AbortController();
  const stop = (): void => connection.abort();
  signal.addEventListener("abort", stop, { once: true });
  const watchdog = createWatchdog(stop);
  let openedAt: number | null = null;
  const outcome = (reason: string): Outcome => {
    const stable = openedAt !== null && context.now() - openedAt >= context.timing.stableMs;
    return { opened: openedAt !== null, stable, reason };
  };
  try {
    const headers = await upstream.headers();
    watchdog.arm(context.timing.dialTimeoutMs);
    // A followed redirect would carry the broker token to wherever the Location points.
    const response = await context.fetch(upstream.url, { headers, redirect: "error", signal: connection.signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return outcome(`HTTP ${response.status}`);
    }
    openedAt = context.now();
    if (reopening) announceReopen(upstream.source, context);
    await pump(response.body, upstream, context, watchdog);
    return outcome("stream ended");
  } catch (err) {
    return outcome(err instanceof Error ? err.message : String(err));
  } finally {
    watchdog.clear();
    signal.removeEventListener("abort", stop);
  }
}

async function pump(body: ReadableStream<Uint8Array>, upstream: RelayUpstream, context: RelayContext, watchdog: Watchdog): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parse = createSseParser();
  let unterminated = 0;
  watchdog.arm(context.timing.idleTimeoutMs);
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      watchdog.arm(context.timing.idleTimeoutMs);
      const text = decoder.decode(chunk.value, { stream: true });
      const frames = parse(text);
      unterminated = frames.length > 0 || text.includes("\n\n") ? 0 : unterminated + text.length;
      if (unterminated > MAX_FRAME_CHARS) throw new Error(`a frame passed ${MAX_FRAME_CHARS} characters`);
      for (const frame of frames) relayFrame(frame, upstream, context);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Exactly one relayed frame per upstream frame, keep-alives aside. */
function relayFrame(frame: SseMessage, upstream: RelayUpstream, context: RelayContext): void {
  if (KEEPALIVES.has(frame.event)) return;
  notifyFrame(upstream.source, context);
  broadcast(context.hub, upstream.source, { kind: KIND.test(frame.event) ? frame.event : "unknown", ...upstream.pick(frame.data) });
}

function announceReopen(source: RelaySource, context: RelayContext): void {
  notifyFrame(source, context);
  notify("onReconnected", source, context);
  broadcast(context.hub, source, { kind: RECONNECTED_KIND });
}

function notifyFrame(source: RelaySource, context: RelayContext): void {
  notify("onFrame", source, context);
}

function notify(hook: "onFrame" | "onReconnected", source: RelaySource, context: RelayContext): void {
  try {
    context[hook](source);
  } catch (err) {
    context.logger.warn({ source, err: err instanceof Error ? err.message : String(err) }, `events relay: ${hook} threw`);
  }
}

/** Tells the browser a cache has caught up with a source, so the reads it served before that can be read again. */
export function announceRefreshed(hub: Pick<EventHub, "broadcast">, source: RelaySource): void {
  broadcast(hub, source, { kind: REFRESHED_KIND });
}

function broadcast(hub: Pick<EventHub, "broadcast">, source: RelaySource, event: RelayedEvent): void {
  hub.broadcast({ event: source, data: JSON.stringify(event) });
}

interface Watchdog {
  /** (Re)starts the one timer; it fires `onExpire` unless re-armed or cleared first. */
  arm(ms: number): void;
  clear(): void;
}

function createWatchdog(onExpire: () => void): Watchdog {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = (): void => clearTimeout(timer);
  return {
    arm: (ms) => {
      clear();
      timer = setTimeout(onExpire, ms);
      timer.unref();
    },
    clear,
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
