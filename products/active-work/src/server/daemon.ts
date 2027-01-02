/**
 * Daemon entrypoint, composed over `@titan-design/daemon` (AW-a).
 *
 * The package owns binding the socket, splicing `/mcp`, watching the active
 * root, the pid file, and signal shutdown. What stays here is the one thing it
 * has no business knowing: the session-index watcher, which must start only
 * after `/health` is answerable and be closed — awaited — before the socket
 * does, because a refresh may be mid-transaction. The precedent watcher closes
 * alongside it.
 */
import {
  DaemonAlreadyRunningError,
  mountStaticApp,
  startDaemon,
  type DaemonHandle,
  type Logger,
} from '@titan-design/daemon';
import type { Hono } from 'hono';
import { DaemonError } from '../errors.js';
import { getActiveRoot, getStateRoot } from '../utils/paths.js';
import { dashboardRoot } from './dashboard-root.js';
import { hostLeaseRefusal } from './host-lease.js';
import { type HealthIndexState } from './health.js';
import { BUILD_VERSION } from '../version.js';
import { resolveDaemonPort } from './lifecycle.js';
import { getLogger } from './logger.js';
import { mcpOptions } from './mcp.js';
import { startPrecedentWatch } from './precedent-watch.js';
import {
  startSessionIndexWatch,
  type SessionIndexWatchOptions,
  type SessionIndexWatcher,
  type WatcherStatus,
} from './session-index-watch.js';

interface DaemonDeps {
  getLogger: () => Logger;
  start: typeof startActiveWorkDaemon;
  /** Forwarded to the session index watcher. */
  watch: SessionIndexWatchOptions;
  /** Forwarded to the precedent watcher. */
  precedent: Parameters<typeof startPrecedentWatch>[1];
}

interface RunDaemonOptions {
  port?: number;
  deps?: Partial<DaemonDeps>;
}

function resolvePort(options: RunDaemonOptions): number {
  if (typeof options.port === 'number' && Number.isFinite(options.port)) return options.port;
  return resolveDaemonPort();
}

/** Project the watcher's snapshot onto the shape `/health` publishes. */
export function toHealthIndexState(status: WatcherStatus | undefined): HealthIndexState | null {
  if (!status) return null;
  return {
    indexing: status.running,
    pending: status.pending,
    lastRunAt: status.last?.startedAt ?? null,
    lastDurationMs: status.last?.durationMs ?? null,
    consecutiveErrors: status.consecutiveErrors,
    lastMaxLoopStallMs: status.lastMaxLoopStallMs,
    held: status.held,
    holdReason: status.holdReason,
    heldSince: status.heldSince,
  };
}

interface ActiveWorkDaemonSetup {
  port: number;
  stateDir: string;
  logger: Logger;
  health?: () => Record<string, unknown>;
}

/**
 * Bind active-work's registry, MCP identity and dashboard onto the package
 * daemon. The request guards stay on the package default: loopback Host and
 * Origin in all three spellings, with and without the bound port.
 */
export async function startActiveWorkDaemon(setup: ActiveWorkDaemonSetup): Promise<DaemonHandle> {
  const options = mcpOptions();
  return startDaemon({
    ...options,
    // Every daemon request runs in the daemon's process, whose environment says nothing about the caller. Stdio MCP
    // shares mcpOptions() but runs as the caller's child, so only the daemon marks its context remote.
    createContext: (surface, auth) => ({ ...options.createContext(surface, auth), remote: true as const }),
    stateDir: setup.stateDir,
    port: setup.port,
    watchRoot: getActiveRoot(),
    version: BUILD_VERSION,
    logger: setup.logger,
    health: setup.health,
    mountRoutes: (app: Hono) => {
      mountStaticApp(app, { root: dashboardRoot(), base: '/ui' });
    },
  }).catch((err: unknown) => {
    // The package's error carries the pid and port; active-work's callers
    // catch DaemonError, so translate rather than leak a second error type.
    if (err instanceof DaemonAlreadyRunningError) throw new DaemonError(err.message);
    throw err;
  });
}

/** How long shutdown waits on each watcher; `AW_SHUTDOWN_INDEX_MS` overrides. */
const DEFAULT_SHUTDOWN_INDEX_MS = 10_000;

function shutdownIndexMs(): number {
  const value = Number(process.env.AW_SHUTDOWN_INDEX_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SHUTDOWN_INDEX_MS;
}

/**
 * Awaited before the socket closes: a pass may be mid-write and should finish
 * first. Capped, so a pass that never reaches a yield point or never settles
 * cannot hold shutdown (and the refresh lock) for minutes (TP-791).
 */
async function closeWatcher(
  watcher: { close(): Promise<void> } | null,
  name: string,
  log: Logger,
): Promise<void> {
  if (!watcher) return;
  const capMs = shutdownIndexMs();
  let timer: NodeJS.Timeout | undefined;
  const capped = new Promise<'capped'>((resolve) => {
    timer = setTimeout(() => resolve('capped'), capMs);
  });
  try {
    const outcome = await Promise.race([watcher.close().then(() => 'closed' as const), capped]);
    if (outcome === 'capped') {
      log.warn({ capMs }, `${name} still closing; stopping anyway`);
    }
  } catch (err) {
    log.error({ err }, `error closing ${name}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Together, so two stuck watchers cost one cap rather than two. */
async function closeWatchers(
  precedentWatch: ReturnType<typeof startPrecedentWatch>,
  indexWatch: SessionIndexWatcher | null,
  log: Logger,
): Promise<void> {
  await Promise.all([
    closeWatcher(precedentWatch, 'precedent watcher', log),
    closeWatcher(indexWatch, 'session index watcher', log),
  ]);
}

export async function runDaemon(options: RunDaemonOptions = {}): Promise<void> {
  // Before the logger, the socket or any watcher: a refused host touches nothing (TP-1777).
  const refusal = hostLeaseRefusal();
  if (refusal) throw new DaemonError(refusal);
  const deps: DaemonDeps = {
    getLogger,
    start: startActiveWorkDaemon,
    watch: {},
    precedent: {},
    ...options.deps,
  };
  const log = deps.getLogger();
  // Read through a closure: the watcher only starts once the port is bound.
  let indexWatch: SessionIndexWatcher | null = null;

  const handle = await deps.start({
    stateDir: getStateRoot(),
    port: resolvePort(options),
    logger: log,
    health: () => ({ index: toHealthIndexState(indexWatch?.status()) }),
  });

  indexWatch = startSessionIndexWatch(log, deps.watch);
  const precedentWatch = startPrecedentWatch(log, deps.precedent);

  await untilSignalled(log, async () => {
    await closeWatchers(precedentWatch, indexWatch, log);
    await closeHandle(handle, log);
  });
}

async function closeHandle(handle: DaemonHandle, log: Logger): Promise<void> {
  try {
    await handle.close();
  } catch (err) {
    log.error({ err }, 'error closing daemon');
  }
}

/** Resolves once SIGTERM or SIGINT has run `close` to completion. */
function untilSignalled(log: Logger, close: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (signal: NodeJS.Signals): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      log.info({ signal }, 'shutting down');
      void close().then(() => {
        log.info({}, 'stopped');
        resolve();
      });
    };

    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  });
}
