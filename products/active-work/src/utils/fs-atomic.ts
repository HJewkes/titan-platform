import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { LockCompromisedError, LockTimeoutError } from '../errors.js';

/**
 * Write `content` to `targetPath` atomically.
 *
 * Strategy: write to a sibling temp file, `fsync` the file, then `rename` to
 * the destination. The temp file lives in the same directory so the rename
 * stays within one filesystem (a requirement for atomic rename on POSIX).
 */
export async function atomicWrite(targetPath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const suffix = `${process.pid}.${randomBytes(6).toString('hex')}`;
  const tempPath = path.join(dir, `${base}.tmp.${suffix}`);

  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(tempPath, 'wx');
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    if (handle) await handle.close();
  }

  try {
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.rm(tempPath, { force: true });
    throw err;
  }
}

/** A holder refreshes its lock every `LOCK_STALE_MS / 2`; one older than this crashed. */
export const LOCK_STALE_MS = 10_000;
/** Longer than `LOCK_STALE_MS`, so a waiter outlasts and reclaims a crashed holder's lock. */
const LOCK_TIMEOUT_MS = 20_000;
const RETRY_MIN_MS = 10;

interface FileLockOptions {
  timeoutMs?: number;
}

/**
 * proper-lockfile's default for a compromised lock is to throw from its refresh
 * timer, which kills the process. Instead the compromise rejects `guard`'s race,
 * so the holder's operation fails with an error it can report. The race cannot
 * stop the work itself, so `signal` also tells it to quit.
 */
interface CompromiseWatch {
  onCompromised: (err: Error) => void;
  /** Aborts with the `LockCompromisedError` when the lock is lost. */
  readonly signal: AbortSignal;
  /** Settles like `run`, or rejects with `LockCompromisedError` if the lock is lost first. */
  guard: <T>(run: Promise<T>) => Promise<T>;
  readonly compromised: boolean;
}

export function watchCompromise(lockTarget: string): CompromiseWatch {
  const lost = new AbortController();
  let fail!: (err: LockCompromisedError) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  failed.catch(() => {});
  return {
    onCompromised: (err) => {
      const error = new LockCompromisedError(
        `Lost the lock on ${lockTarget} while holding it: ${err.message}. The operation was abandoned; retry it.`,
        { cause: err },
      );
      // Before the abort, so that work which rejects on abort cannot win the race with its own error.
      fail(error);
      lost.abort(error);
    },
    signal: lost.signal,
    guard: (run) => Promise.race([run, failed]),
    get compromised() {
      return lost.signal.aborted;
    },
  };
}

/** A compromised lock is already gone, so releasing it fails; the compromise error is the one to surface. */
export async function releaseUnlessCompromised(
  release: () => Promise<void>,
  watch: CompromiseWatch,
): Promise<void> {
  try {
    await release();
  } catch (err) {
    if (!watch.compromised) throw err;
  }
}

async function acquireLock(
  lockTarget: string,
  timeoutMs: number,
  onCompromised: (err: Error) => void,
): Promise<() => Promise<void>> {
  try {
    return await lockfile.lock(lockTarget, {
      realpath: false,
      stale: LOCK_STALE_MS,
      onCompromised,
      retries: {
        retries: Math.ceil(timeoutMs / RETRY_MIN_MS),
        factor: 1.2,
        minTimeout: RETRY_MIN_MS,
        maxTimeout: 100,
        randomize: true,
        maxRetryTime: timeoutMs,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
    throw new LockTimeoutError(
      `Gave up after ${timeoutMs}ms waiting for the lock on ${lockTarget}; another active-work process holds it. Retry later.`,
      { cause: err },
    );
  }
}

/**
 * Run `fn` while holding an advisory lock on `lockTarget`.
 *
 * Uses `proper-lockfile` with `realpath: false` so the target need not exist.
 * Waits up to `timeoutMs` for a busy lock, then throws `LockTimeoutError`.
 * The lock is always released, even when `fn` rejects. `fn`'s signal aborts if
 * the lock is compromised: the call has already failed, so `fn` should stop writing.
 */
export async function withFileLock<T>(
  lockTarget: string,
  fn: (signal: AbortSignal) => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  await fs.mkdir(path.dirname(lockTarget), { recursive: true });
  const watch = watchCompromise(lockTarget);
  const release = await acquireLock(
    lockTarget,
    options.timeoutMs ?? LOCK_TIMEOUT_MS,
    watch.onCompromised,
  );
  try {
    return await watch.guard(fn(watch.signal));
  } finally {
    await releaseUnlessCompromised(release, watch);
  }
}
