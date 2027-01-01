/**
 * The one way to stop the daemon, shared by `mcp stop` and `mcp restart`: the
 * pid file goes only once the process is gone.
 */
import { DaemonError } from '../errors.js';
import { isProcessAlive, removePidFile } from './lifecycle.js';

/** Shutdown awaits an in-flight index refresh, which runs for seconds on a large corpus. */
export const SHUTDOWN_TIMEOUT_MS = 15_000;
/** SIGKILL is immediate; this covers scheduler lag only. */
export const KILL_TIMEOUT_MS = 3_000;
export const POLL_INTERVAL_MS = 100;

export async function waitFor(
  ready: () => boolean | Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ready()) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  return ready();
}

/** False when the process had already gone. */
function signal(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(pid, sig);
    return true;
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ESRCH') return false;
    throw err;
  }
}

async function terminate(pid: number): Promise<boolean> {
  if (!signal(pid, 'SIGTERM')) return false;
  if (await waitFor(() => !isProcessAlive(pid), SHUTDOWN_TIMEOUT_MS)) return true;
  signal(pid, 'SIGKILL');
  if (await waitFor(() => !isProcessAlive(pid), KILL_TIMEOUT_MS)) return true;
  throw new DaemonError(`Daemon pid ${pid} survived SIGTERM and SIGKILL and is still running`);
}

/** Resolves false when there was no running process to stop. */
export async function stopExisting(pid: number): Promise<boolean> {
  const stopped = isProcessAlive(pid) && (await terminate(pid));
  // Scoped to the pid we killed: a supervisor may have already replaced it.
  await removePidFile(pid);
  return stopped;
}
