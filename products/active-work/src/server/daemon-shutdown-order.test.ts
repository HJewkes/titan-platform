/**
 * CC-299: the daemon's close() is the shutdown-completion signal, so it must
 * resolve only after the PID file is gone. Runs in-process on an ephemeral port.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { daemonPaths, silentLogger } from '@titan-design/daemon';
import { runDaemon, startActiveWorkDaemon } from './daemon.js';
import type { RefreshOptions } from '../session-index/refresh.js';
import { refreshLockHolderPath } from '../session-index/refresh-lock.js';
import { assertSafeToRemove, withEmptyActiveRoot } from '../test-support/test-helpers.js';

const pass = vi.hoisted(() => {
  let reached!: () => void;
  return {
    atYield: new Promise<void>((resolve) => (reached = resolve)),
    reached: () => reached(),
  };
});

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

// The real probe would run sysctl, and a loaded machine would hold the pass before its first yield.
const calm = async () => ({ swapUsedPct: 0, pressureLevel: 1 });

// A related request that never finishes: the pass's yield point would wait out the gate.
const gate = { idle: (_maxWaitMs: number) => new Promise<void>((resolve) => setTimeout(resolve, 60_000)) };

// A pass that reaches its first yield point and keeps yielding, like a chunked episode sweep.
async function yieldForever(options: RefreshOptions): Promise<never> {
  for (;;) {
    const yielded = options.yieldPoint!();
    pass.reached();
    await yielded;
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const within = <T>(work: Promise<T>, ms: number): Promise<T | 'timed out'> =>
  Promise.race([work, new Promise<'timed out'>((resolve) => setTimeout(resolve, ms, 'timed out').unref())]);

/** The message of each logged record, whether pino got `(fields, msg)` or `(msg)`. */
function messages(fn: typeof log.info): string[] {
  return fn.mock.calls.map((args) => args.find((arg): arg is string => typeof arg === 'string')!);
}

describe('daemon shutdown ordering', () => {
  it('resolves close() only after the PID file is removed', async () => {
    await withEmptyActiveRoot(async () => {
      const stateDir = mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
      try {
        const handle = await startActiveWorkDaemon({ port: 0, stateDir, logger: silentLogger });
        const { pidFile } = daemonPaths(stateDir);
        expect(existsSync(pidFile)).toBe(true);

        await handle.close();

        expect(existsSync(pidFile)).toBe(false);
      } finally {
        assertSafeToRemove(stateDir);
        rmSync(stateDir, { recursive: true, force: true });
      }
    });
  });

  it('a SIGTERM during a pass blocked at its yield point stops well under the cap', async () => {
    const capMs = 5_000;
    vi.stubEnv('AW_SHUTDOWN_INDEX_MS', String(capMs));
    vi.stubEnv('CLAUDE_CONFIG_DIRS', path.join(os.tmpdir(), 'aw-no-transcripts'));
    await withEmptyActiveRoot(async () => {
      const running = runDaemon({
        port: 0,
        deps: {
          getLogger: () => log,
          watch: { deps: { readPressure: calm, gate, refresh: yieldForever } },
        },
      });
      await pass.atYield;

      process.emit('SIGTERM', 'SIGTERM');
      await running;

      // A stop that reached the cap logs the watcher warning below, so its absence carries the bound.
      expect(messages(log.info)).toContain('stopped');
      expect(messages(log.warn)).not.toContain(
        'session index watcher still closing; stopping anyway',
      );
      expect(messages(log.warn)).not.toContain('session index refresh failed');
      expect(existsSync(refreshLockHolderPath())).toBe(false);
    });
  });

  it('a SIGTERM during a precedent pass that never finishes stops at the cap', async () => {
    vi.stubEnv('AW_SHUTDOWN_INDEX_MS', '100');
    vi.stubEnv('CLAUDE_CONFIG_DIRS', path.join(os.tmpdir(), 'aw-no-transcripts'));
    log.warn.mockClear();
    let started!: () => void;
    const passStarted = new Promise<'started'>((resolve) => (started = () => resolve('started')));
    let release = (): void => undefined;
    const extract = () =>
      new Promise<{ sources: [] }>((resolve) => {
        release = () => resolve({ sources: [] });
        started();
      });
    await withEmptyActiveRoot(async () => {
      const running = runDaemon({
        port: 0,
        deps: {
          getLogger: () => log,
          watch: { deps: { readPressure: calm, gate, refresh: yieldForever } },
          precedent: { extract, startDelayMs: 0 },
        },
      });
      const pass = await within(passStarted, 2_000);

      process.emit('SIGTERM', 'SIGTERM');
      const stop = await within(running.then(() => 'stopped' as const), 2_000);
      release();
      await running;

      expect({ pass, stop }).toEqual({ pass: 'started', stop: 'stopped' });
      expect(messages(log.warn)).toContain('precedent watcher still closing; stopping anyway');
    });
  }, 10_000);
});
