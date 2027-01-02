import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type * as timers from 'node:timers/promises';
import { isObjectLike } from '@titan-design/rpc-protocol/narrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandContext } from '../registry/types.js';
import { withRefreshLock } from '../session-index/refresh-lock.js';
import minerRefresh from './miner-refresh.js';

const MINUTE = 60_000;

/** The lock's backoff sleeps on this clock, so a wait of many minutes takes none. */
const clock = vi.hoisted(() => ({ ms: 0, onSleep: async (): Promise<void> => {} }));

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof timers>()),
  setTimeout: async (ms: number) => {
    clock.ms += ms;
    await clock.onSleep();
  },
}));

let root: string;
let releaseServer: () => Promise<void>;

/** Stands in for `active-work mcp serve` part way through a long index pass. */
async function holdRefreshLock(): Promise<() => Promise<void>> {
  let finish = (): void => {};
  let held = (): void => {};
  const acquired = new Promise<void>((resolve) => (held = resolve));
  const pass = withRefreshLock(() => {
    held();
    return new Promise<void>((resolve) => (finish = resolve));
  });
  await acquired;
  return async () => {
    finish();
    await pass;
  };
}

function context(extra: Partial<CommandContext> = {}): CommandContext {
  return { activeRoot: root, warnings: [], format: 'json', ...extra };
}

/** `'refreshed'`, or the error code the command gave up with. */
function refresh(ctx: CommandContext): Promise<string> {
  return minerRefresh.run({}, ctx).then(
    () => 'refreshed',
    (err: unknown) => String(isObjectLike(err) ? err.code : err),
  );
}

function serverFinishesAfter(ms: number): void {
  clock.onSleep = async () => {
    if (clock.ms < ms) return;
    clock.onSleep = async () => {};
    await releaseServer();
  };
}

beforeEach(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'aw-miner-refresh-'));
  vi.stubEnv('ACTIVE_ROOT', root);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  clock.ms = 0;
  clock.onSleep = async () => {};
  releaseServer = await holdRefreshLock();
});

afterEach(async () => {
  await releaseServer();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('miner refresh while the server holds the refresh lock', () => {
  it('waits out a 30 minute index pass and then refreshes', async () => {
    serverFinishesAfter(30 * MINUTE);

    const outcome = await refresh(context());

    expect(outcome).toBe('refreshed');
  });

  it('gives up on a pass that never ends before the refresh unit times out', async () => {
    const outcome = await refresh(context());

    expect(outcome).toBe('ELOCKED');
    expect(clock.ms).toBeGreaterThan(35 * MINUTE);
    expect(clock.ms).toBeLessThan(45 * MINUTE);
  });

  it('keeps the short wait for a request served by the daemon', async () => {
    const outcome = await refresh(context({ remote: true }));

    expect(outcome).toBe('ELOCKED');
    expect(clock.ms).toBeLessThan(5 * MINUTE);
  });
});
