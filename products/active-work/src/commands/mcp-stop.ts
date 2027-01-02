import { z } from 'zod';
import { defineCommand } from '../registry/index.js';
import { readPidFile } from '../server/lifecycle.js';
import { stopExisting } from '../server/stop-daemon.js';

/**
 * `active-work mcp stop` — stop the daemon and wait for it to exit.
 *
 * Returns `{ stopped: false, reason: 'not running' }` when no PID file
 * exists or the recorded process has already died.
 */

const ArgsSchema = z.object({});
type Args = z.infer<typeof ArgsSchema>;

const ResultSchema = z.union([
  z.object({ stopped: z.literal(true), pid: z.number() }),
  z.object({ stopped: z.literal(false), reason: z.string() }),
]);
type Result = z.infer<typeof ResultSchema>;

export default defineCommand<Args, Result>({
  name: 'mcp.stop',
  description: 'Stop the running MCP HTTP daemon (SIGTERM, then SIGKILL if it does not exit).',
  args: ArgsSchema,
  result: ResultSchema,
  async run() {
    const pidEntry = await readPidFile();
    if (!pidEntry) {
      return { stopped: false, reason: 'not running' };
    }
    const { pid } = pidEntry;
    if (!(await stopExisting(pid))) {
      return { stopped: false, reason: 'not running' };
    }
    return { stopped: true, pid };
  },
});
