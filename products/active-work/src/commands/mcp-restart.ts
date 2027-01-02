import { spawn } from 'node:child_process';
import { z } from 'zod';
import { DaemonError } from '../errors.js';
import { defineCommand } from '../registry/index.js';
import {
  isProcessAlive,
  probeHealth,
  readPidFile,
  resolveDaemonPort,
} from '../server/lifecycle.js';
import {
  KILL_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  SHUTDOWN_TIMEOUT_MS,
  stopExisting,
  waitFor,
} from '../server/stop-daemon.js';

/**
 * `active-work mcp restart` — stop the running daemon (if any) then spawn a new
 * detached daemon (spawned first, see `spawnSuccessor`). Honors the previously-bound port when not overridden.
 *
 * Both waits below are load-bearing (TP-36). A predecessor that has not exited
 * still owns the port, so a successor spawned too early fails to bind and dies
 * silently; the caller was then handed a pid that no longer existed and `mcp
 * status` reported nothing running at all.
 */

const ArgsSchema = z.object({
  port: z.number().int().positive().optional(),
});
type Args = z.infer<typeof ArgsSchema>;

const ResultSchema = z.object({
  pid: z.number(),
  port: z.number(),
});
type Result = z.infer<typeof ResultSchema>;

/** Cold start rebuilds the registry and binds the socket before `/health` answers. */
const STARTUP_TIMEOUT_MS = 15_000;

type DaemonHealth = NonNullable<Awaited<ReturnType<typeof probeHealth>>>;

/**
 * Run through MCP, this command lives inside the daemon it stops, so the
 * successor must already exist when the stop lands (TP-83). It waits for the
 * predecessor to release the port, then serves in the foreground of its own
 * detached process; it gives up rather than race a predecessor that never exits.
 */
export const SUCCESSOR_SCRIPT = `
const { spawnSync } = require('node:child_process');
const [oldPid, entry, port] = process.argv.slice(1);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const deadline = Date.now() + ${SHUTDOWN_TIMEOUT_MS + KILL_TIMEOUT_MS + 5_000};
while (oldPid && alive(Number(oldPid)) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${POLL_INTERVAL_MS});
if (oldPid && alive(Number(oldPid))) process.exit(1);
process.exit(spawnSync(process.execPath, [entry, 'mcp', 'serve', '--port', port], { stdio: 'ignore' }).status ?? 1);
`;

function spawnSuccessor(oldPid: number | undefined, port: number): { pid: number; port: number } {
  const entry = process.argv[1];
  if (!entry) {
    throw new Error('Cannot determine CLI entrypoint for restart');
  }
  const args = ['-e', SUCCESSOR_SCRIPT, String(oldPid ?? ''), entry, String(port)];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
  return { pid: child.pid ?? -1, port };
}

const MANUAL_START_HINT = 'Start the daemon manually with `active-work mcp serve --detach`.';

/**
 * A daemon that cannot bind exits within milliseconds and logs nothing, so the
 * death of the child is the fast signal; the timeout only covers a child that
 * lives but never becomes answerable.
 */
async function confirmStarted(pid: number, port: number): Promise<DaemonHealth> {
  const seen: { health: DaemonHealth | null } = { health: null };
  const up = await waitFor(async () => {
    if (!isProcessAlive(pid)) {
      throw new DaemonError(
        `Spawned pid ${pid} exited immediately — port ${port} is likely still held. See \`active-work mcp logs\`. ${MANUAL_START_HINT}`,
      );
    }
    seen.health = await probeHealth(port);
    return seen.health !== null;
  }, STARTUP_TIMEOUT_MS);
  if (up && seen.health) return seen.health;
  throw new DaemonError(
    `Spawned pid ${pid} is running but nothing answered http://127.0.0.1:${port}/health within ${STARTUP_TIMEOUT_MS}ms. ${MANUAL_START_HINT}`,
  );
}

export default defineCommand<Args, Result>({
  name: 'mcp.restart',
  description: 'Restart the MCP HTTP daemon (stop, then spawn a fresh detached instance).',
  args: ArgsSchema,
  result: ResultSchema,
  cli: {
    options: {
      port: {
        long: '--port',
        description: 'Port for the restarted daemon (default: previous port, else AW_PORT or 7400).',
      },
    },
  },
  async run(args) {
    const previous = await readPidFile();
    const port = args.port ?? (previous?.meta.port || resolveDaemonPort());
    const spawned = spawnSuccessor(previous?.pid, port);
    if (previous) await stopExisting(previous.pid);
    // The spawned pid is the wrapper; `/health` names the daemon that status and the pid file show.
    const served = await confirmStarted(spawned.pid, port);
    return { pid: served.pid, port };
  },
});
