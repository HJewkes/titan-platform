import { watch } from 'node:fs';
import os from 'node:os';

type OpenWatch = (dir: string, options: { persistent: false }) => { close(): void };

/**
 * Fail a watcher suite up front when this user has no inotify instance left.
 * Without it the watcher logs EMFILE and degrades to polling, so the suite fails
 * on assertions that never mention the host limit. libuv keeps the instance for
 * the life of the event loop, so later watches in this worker cannot hit it.
 */
export function requireInotifyInstance(open: OpenWatch = watch): void {
  try {
    open(os.tmpdir(), { persistent: false }).close();
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'EMFILE')) throw err;
    throw new Error(
      'Cannot watch files: EMFILE. On Linux this means the per-user limit ' +
        'fs.inotify.max_user_instances is used up by running processes. ' +
        'Stop some of them or raise the limit.',
      { cause: err },
    );
  }
}
